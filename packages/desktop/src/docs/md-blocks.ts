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

/**
 * 块在**原文件**里的行号区间（1-based，闭区间）。
 *
 * ## 为什么需要它
 *
 * 「只讨论某一段」要求把界面上选中的那几段文字换算成 `path + 行号区间`
 * 交给 Agent —— 前提是知道每个块对应原文哪几行。没有这个信息，选中什么都只能
 * 退化成「整篇」，也就是本功能要做的事本身。
 *
 * ## 是原文件行号，不是剥离 front matter 之后的行号
 *
 * `parseMarkdown` 会先剥掉 front matter（否则第一屏是一堆 yaml），但 Agent 用
 * Read 工具打开的是**磁盘上那个文件**，yaml 还在。若这里给的是剥离后的行号，
 * 带 front matter 的文档会整体偏移 3–5 行，Agent 读到的就是从段落中间开始的
 * 一截 —— 而且它不会报错，只是答非所问。
 */
export interface SourceLines {
  start: number;
  end: number;
}

/** 列表项：可带任务勾选状态，可含子块（嵌套列表 / 代码块） */
export interface ListItem {
  nodes: InlineNode[];
  checked: boolean | null;
  children: BlockNode[];
  /** 本项占原文哪几行（见 `SourceLines`）；选中单项时用它，而不是整个列表 */
  source?: SourceLines;
}

/**
 * 块级节点：闭合集合，任何输入都只能映射到这几种。
 *
 * `source` 可选：`parseMarkdown` 产出的块一定带行号，手工构造的块（测试、
 * 将来可能的预览态）没有原文对应。缺席只会让「发送选中行」这个入口不出现，
 * 而填一个假行号会被真的发给 Agent —— 它不会报错，只是读错地方。
 */
export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; nodes: InlineNode[]; source?: SourceLines }
  | { type: 'paragraph'; nodes: InlineNode[]; source?: SourceLines }
  | { type: 'code'; lang: string; value: string; source?: SourceLines }
  | { type: 'quote'; children: BlockNode[]; source?: SourceLines }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[]; source?: SourceLines }
  | { type: 'table'; header: TableCell[]; rows: TableCell[][]; source?: SourceLines }
  | { type: 'hr'; source?: SourceLines };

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
const BLOCK_MAPPERS: Record<string, (token: AnyToken) => BlockNode[]> = {  heading: (t) => {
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

/** 单个 token → BlockNode（0 个或多个；space / html 等产出 0 个） */
function mapOne(token: AnyToken): BlockNode[] {
  const mapper = BLOCK_MAPPERS[token.type];
  if (mapper) return mapper(token);
  const raw = (token as { text?: string }).text;
  if (typeof raw === 'string' && raw.trim()) {
    return [{ type: 'paragraph', nodes: [{ type: 'text', value: raw }] }];
  }
  return [];
}

/** 块级 token → BlockNode（不带行号；行号由 `parseMarkdown` 统一追加） */
export function mapBlock(tokens: readonly AnyToken[]): BlockNode[] {
  const out: BlockNode[] = [];
  for (const token of tokens) out.push(...mapOne(token));
  return out;
}

/** 剥离后的正文 + 被剥掉的行数 */
interface Stripped {
  source: string;
  /** 被剥掉的行数；加回行号即得原文件行号 */
  removedLines: number;
}

function stripFrontMatterWithOffset(source: string): Stripped {
  if (!source.startsWith('---')) return { source, removedLines: 0 };
  const lines = source.split('\n');
  if (lines[0]?.trim() !== '---') return { source, removedLines: 0 };
  const close = lines.findIndex((l, idx) => idx > 0 && l.trim() === '---');
  return close > 0
    ? { source: lines.slice(close + 1).join('\n'), removedLines: close + 1 }
    : { source, removedLines: 0 };
}

/** 剥离首部 YAML front matter（`---` 包裹的元数据段） */
export function stripFrontMatter(source: string): string {
  return stripFrontMatterWithOffset(source).source;
}

/** 文本里的换行个数 */
function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') n++;
  return n;
}

/**
 * 一个 token 的 `raw` 占原文哪几行。
 *
 * `raw` 是 token 在原文里的确切切片（实测 10 篇真实文档，全部 token 的 `raw`
 * 首尾相接 == 原文），所以按**字符长度**推进游标即可，不存在累加误差；
 * 而按「每块都以换行结尾」去数行会漏掉块之间夹着的空行。
 *
 * `start` 是该 token 第一行在原文件里的行号（已含 front matter 偏移）。
 */
function occupiedLines(raw: string, start: number): SourceLines {
  const breaks = countNewlines(raw);
  // 以换行结尾：那个换行属于本块，它没有占用下一行
  const end = raw.endsWith('\n') ? start + Math.max(breaks, 1) - 1 : start + breaks;
  return { start, end };
}

/**
 * 给顶层列表的每一项算出行号。
 *
 * 只对**顶层**列表做：`item.raw` 在嵌套时是被去掉缩进的（原文 `  - 子` 在 token
 * 里变成 `- 子`），行数对不上原文，硬算会算出一段并不存在原文的区间。
 * 嵌套项因此没有行号，选中它会向上归到父项 —— 多带一两行，但落在真实区域里。
 */
function assignListItemLines(
  list: Extract<BlockNode, { type: 'list' }>,
  itemTokens: readonly Tokens.ListItem[] | undefined,
  startLine: number,
): void {
  let line = startLine;
  for (const [idx, item] of list.items.entries()) {
    const raw = itemTokens?.[idx]?.raw;
    if (typeof raw !== 'string') continue;
    item.source = occupiedLines(raw, line);
    line += countNewlines(raw);
  }
}

/**
 * 把一个 token 转成块并写上行号；没有产出块时返回空数组。
 *
 * 从 `parseMarkdown` 的循环体里拆出来：那个循环里套着「产出多个块 → 逐个写行号
 * → 列表项再单独算行号」三层，合在一起既过深，也让「游标怎么推进」这件关键事
 * 沉在缩进里看不清。
 */
function blocksOfToken(token: AnyToken, startLine: number): BlockNode[] {
  const raw = typeof token.raw === 'string' ? token.raw : '';
  const blocks = mapOne(token);
  if (blocks.length === 0) return blocks;

  const span = occupiedLines(raw, startLine);
  // 一个 token 产出的多个块共享同一段行号：它们来自同一处原文，
  // 拆开反而会让「选中其中一块」算出一段并不存在原文的区间
  for (const block of blocks) {
    block.source = { ...span };
    if (block.type === 'list') {
      assignListItemLines(block, (token as Tokens.List).items, span.start);
    }
  }
  return blocks;
}

/**
 * 解析整篇 Markdown。
 *
 * front matter 先剥离：项目文档的第一屏不该是一堆 yaml。
 *
 * 行号按**原文件**口径写进每个块（见 `SourceLines`）：Agent 用 Read 打开的是
 * 磁盘上那个文件，front matter 还在里面。
 */
export function parseMarkdown(source: string): BlockNode[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const { source: stripped, removedLines } = stripFrontMatterWithOffset(normalized);
  // marked 的 `Token` 联合每个成员都带 `type`，收窄成 `AnyToken` 是按 type 分派的前提
  const tokens = marked.lexer(stripped) as AnyToken[];

  const out: BlockNode[] = [];
  let line = 1 + removedLines;
  for (const token of tokens) {
    out.push(...blocksOfToken(token, line));
    line += countNewlines(typeof token.raw === 'string' ? token.raw : '');
  }
  return out;
}
