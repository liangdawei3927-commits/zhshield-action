/**
 * Markdown → 受控 AST。
 *
 * 分工：**语法识别交给 `marked` 的词法器，渲染与安全边界由我们自己做。**
 * 为什么不用 `marked` 的 HTML 输出，也不直接用 `react-markdown`：
 *
 * - `marked.parse()` 默认把原始 HTML 原样透传（实测 `<script>` 与
 *   `onerror=` 都会照抄进输出），我们要的是「零原始 HTML 通路」，
 *   所以只取 `marked.lexer()` 的 token，绝不取它的字符串输出。
 * - `react-markdown` 能提供同样的安全性，但它带 95 个传递依赖 / 9.2MB；
 *   `marked` 只有 1 个包 / 628KB。本仓 `desktop` 打的是 Electron 客户端，
 *   依赖体积直接进安装包，所以选轻的那个。
 *
 * 安全性由此处的映射保证，而不是靠"信任库"：
 *   1. `html` token 一律**丢弃**（用户写的 HTML 标签不会成为 DOM）；
 *   2. 链接与图片地址过 `sanitizeHref` 白名单，危险协议不生成可点击元素；
 *   3. 输出节点是闭合联合类型，渲染层只认这几种，没有"任意标签"入口。
 */
import { marked, type Token, type Tokens } from 'marked';
import { sanitizeHref, type InlineNode } from './md-inline';

/** 表格单元格（带对齐方式） */
export interface TableCell {
  nodes: InlineNode[];
  align: 'left' | 'center' | 'right' | null;
}

/** 列表项：可带任务勾选状态，可含子块（嵌套列表 / 代码块） */
export interface ListItem {
  nodes: InlineNode[];
  checked: boolean | null;
  children: BlockNode[];
}

/** 块级节点：闭合集合，任何输入都只能映射到这几种 */
export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; nodes: InlineNode[] }
  | { type: 'paragraph'; nodes: InlineNode[] }
  | { type: 'code'; lang: string; value: string }
  | { type: 'quote'; children: BlockNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'table'; header: TableCell[]; rows: TableCell[][] }
  | { type: 'hr' };

/** marked 的 token 类型名在此收窄，便于按 `type` 分派 */
type AnyToken = Token & { type: string };

/** 行内对齐方式归一化 */
function normalizeAlign(align: string | null | undefined): TableCell['align'] {
  return align === 'left' || align === 'center' || align === 'right' ? align : null;
}

/** 标题层级收窄到 1-6（不信任外部输入，越界一律夹到边界） */
function clampHeading(depth: number): 1 | 2 | 3 | 4 | 5 | 6 {
  const d = Math.min(Math.max(Math.trunc(depth), 1), 6);
  return d as 1 | 2 | 3 | 4 | 5 | 6;
}

/** `text` token 可能自带嵌套 tokens（marked 把行内标记放在 text.tokens 里） */
function mapTextToken(token: Tokens.Text): InlineNode[] {
  const nested = token.tokens as AnyToken[] | undefined;
  if (nested && nested.length > 0) return mapInline(nested);
  const value = token.text ?? '';
  return value ? [{ type: 'text', value }] : [];
}

/**
 * 链接类 token 映射（link / image 共用）。
 *
 * 危险协议返回 `children` 而非链接：信息不丢，只是不可点击。
 */
function mapLinkToken(href: string | null | undefined, children: InlineNode[]): InlineNode[] {
  const safe = sanitizeHref(href ?? '');
  return safe === null ? children : [{ type: 'link', href: safe, children }];
}

/**
 * 行内分派表：每个 `type` 对应一个映射函数。
 *
 * 用表而不是长 switch，是为了让每种 token 的处理单独可读 —— 合并写会让
 * 圈复杂度直接越 15 的阈值（实测 22）。
 */
const INLINE_MAPPERS: Record<string, (token: AnyToken) => InlineNode[]> = {
  text: (t) => mapTextToken(t as Tokens.Text),
  escape: (t) => {
    const value = (t as Tokens.Escape).text ?? '';
    return value ? [{ type: 'text', value }] : [];
  },
  codespan: (t) => [{ type: 'code', value: (t as Tokens.Codespan).text ?? '' }],
  strong: (t) => [{ type: 'strong', children: mapInline((t as Tokens.Strong).tokens as AnyToken[]) }],
  em: (t) => [{ type: 'em', children: mapInline((t as Tokens.Em).tokens as AnyToken[]) }],
  del: (t) => [{ type: 'del', children: mapInline((t as Tokens.Del).tokens as AnyToken[]) }],
  // 段落内换行用一个空格代替：中文文档里软换行多数无意义，
  // 硬换行保留可读的分隔感即可，不引入 <br> 打断行盒
  br: () => [{ type: 'text', value: ' ' }],
  link: (t) => {
    const link = t as Tokens.Link;
    return mapLinkToken(link.href, mapInline(link.tokens as AnyToken[]));
  },
  image: (t) => {
    // 图片降级为链接文字：远程图受 CSP 阻断，渲染 <img> 只会是空框
    const image = t as Tokens.Image;
    return mapLinkToken(image.href, [{ type: 'text', value: `🖼 ${image.text || '图片'}` }]);
  },
  // 原始 HTML 一律丢弃：这是"不在客户端渲染不可信内容"的落点
  html: () => [],
};

/** 行内 token → 受控 InlineNode */
export function mapInline(tokens: readonly AnyToken[] | undefined): InlineNode[] {
  if (!tokens) return [];
  const out: InlineNode[] = [];

  for (const token of tokens) {
    const mapper = INLINE_MAPPERS[token.type];
    if (mapper) {
      out.push(...mapper(token));
      continue;
    }
    // 未识别类型按纯文本降级，绝不透传为标签
    const raw = (token as { text?: string }).text;
    if (typeof raw === 'string' && raw) out.push({ type: 'text', value: raw });
  }

  return out;
}

/** 表格单元格映射 */
function mapCells(
  cells: ReadonlyArray<{ text?: string; tokens?: AnyToken[]; align?: string | null }>,
): TableCell[] {
  return cells.map((cell) => ({
    nodes: mapInline(cell.tokens),
    align: normalizeAlign(cell.align),
  }));
}

/**
 * 列表项 token 的归类：把「本项正文」与「子块」分开。
 *
 * 单独抽出来的原因是循环体里再嵌 if 分支会越过 3 层嵌套阈值，
 * 而且这个归类规则本身值得一个名字（读者不必从循环里推断）。
 */
function splitItemTokens(tokens: readonly AnyToken[]): {
  label: InlineNode[];
  children: BlockNode[];
} {
  const label: InlineNode[] = [];
  const children: BlockNode[] = [];

  for (const token of tokens) {
    // marked 在本项正文上用两种 token 表达：紧凑列表是 `text`，松散列表是
    // `paragraph` —— 两者都要并入标签，否则松散列表的第一行会变成缩进独立段落
    const isLabelToken = token.type === 'text' || token.type === 'paragraph';
    if (isLabelToken && label.length === 0) {
      label.push(...mapInline((token as Tokens.Text).tokens as AnyToken[]));
    } else if (token.type === 'text') {
      label.push(...mapTextToken(token as Tokens.Text));
    } else {
      children.push(...mapBlock([token]));
    }
  }

  return { label, children };
}

/** 列表项映射：分离「本项正文」与「本项内的子块」 */
function mapListItem(item: Tokens.ListItem): ListItem {
  const { label, children } = splitItemTokens(item.tokens as AnyToken[]);

  return {
    nodes: label,
    // 目录要求同时满足「marked 标了 task」与「checked 是布尔」：普通列表项
    // 的 task 为 undefined、checked 也为 undefined，只判 checked 会让每一项
    // 都渲染出复选框（实测踩到）
    checked: item.task === true && typeof item.checked === 'boolean' ? item.checked : null,
    children,
  };
}

/** 块级分派表：与行内同理，每种 token 单独可读 */
const BLOCK_MAPPERS: Record<string, (token: AnyToken) => BlockNode[]> = {
  heading: (t) => {
    const h = t as Tokens.Heading;
    return [{ type: 'heading', level: clampHeading(h.depth), nodes: mapInline(h.tokens as AnyToken[]) }];
  },
  paragraph: (t) => {
    const nodes = mapInline((t as Tokens.Paragraph).tokens as AnyToken[]);
    return nodes.length > 0 ? [{ type: 'paragraph', nodes }] : [];
  },
  code: (t) => {
    const code = t as Tokens.Code;
    return [{ type: 'code', lang: (code.lang ?? '').trim(), value: code.text ?? '' }];
  },
  blockquote: (t) => [
    { type: 'quote', children: mapBlock((t as Tokens.Blockquote).tokens as AnyToken[]) },
  ],
  list: (t) => {
    const list = t as Tokens.List;
    const start = Number(list.start);
    return [
      {
        type: 'list',
        ordered: Boolean(list.ordered),
        start: Number.isFinite(start) && start > 0 ? start : 1,
        items: list.items.map(mapListItem),
      },
    ];
  },
  table: (t) => {
    const table = t as Tokens.Table;
    return [{ type: 'table', header: mapCells(table.header), rows: table.rows.map(mapCells) }];
  },
  hr: () => [{ type: 'hr' }],
  // 块间距不是内容
  space: () => [],
  // 原始 HTML 块一律丢弃（含注释、<details>、<div> 等）
  html: () => [],
  // 顶层散落文本按段落处理
  text: (t) => {
    const nodes = mapInline((t as Tokens.Text).tokens as AnyToken[]);
    return nodes.length > 0 ? [{ type: 'paragraph', nodes }] : [];
  },
};

/** 块级 token → BlockNode */
export function mapBlock(tokens: readonly AnyToken[]): BlockNode[] {
  const out: BlockNode[] = [];

  for (const token of tokens) {
    const mapper = BLOCK_MAPPERS[token.type];
    if (mapper) {
      out.push(...mapper(token));
      continue;
    }
    const raw = (token as { text?: string }).text;
    if (typeof raw === 'string' && raw.trim()) {
      out.push({ type: 'paragraph', nodes: [{ type: 'text', value: raw }] });
    }
  }

  return out;
}

/** 剥离首部 YAML front matter（`---` 包裹的元数据段） */
export function stripFrontMatter(source: string): string {
  if (!source.startsWith('---')) return source;
  const lines = source.split('\n');
  if (lines[0]?.trim() !== '---') return source;
  const close = lines.findIndex((l, idx) => idx > 0 && l.trim() === '---');
  return close > 0 ? lines.slice(close + 1).join('\n') : source;
}

/**
 * 解析整篇 Markdown。
 *
 * front matter 先剥离：项目文档的第一屏不该是一堆 yaml。
 */
export function parseMarkdown(source: string): BlockNode[] {
  const stripped = stripFrontMatter(source.replace(/\r\n?/g, '\n'));
  // marked 的 `Token` 联合每个成员都带 `type`，收窄成 `AnyToken` 是按 type 分派的前提
  const tokens = marked.lexer(stripped) as AnyToken[];
  return mapBlock(tokens);
}
