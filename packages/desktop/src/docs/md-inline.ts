/**
 * 行内节点类型与**地址白名单**（纯函数，无 IO、无 React 依赖）。
 *
 * 语法识别已交给 `marked` 的词法器（见 `md-blocks.ts`），本文件只保留两件事：
 *   1. 行内节点的闭合类型定义；
 *   2. `sanitizeHref` —— 链接协议白名单。
 *
 * 为什么这层必须留在我们手里：`marked` 的词法器会把 `[x](javascript:alert(1))`
 * 解析成一个 `link` token 且 `href` 原样保留（实测），它不做协议过滤。
 * 一旦渲染层照着 href 生成 `<a>`，Electron 里一次点击就等于在带 preload 的
 * 页面上下文执行任意脚本。所以地址判据只能由产品自己定义。
 */

/** 行内节点：只产出这几种，任何输入都映射不到「原始 HTML」 */
export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'del'; children: InlineNode[] }
  | { type: 'link'; href: string; children: InlineNode[] };

/** 允许生成的链接协议（其余一律退化为纯文本，不生成可点击元素） */
const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

/**
 * 链接地址白名单校验。
 *
 * 放行：`http` / `https` / `mailto`、页内锚点（`#x`）、不含协议分隔符的相对路径。
 * 拒绝：`javascript:`、`data:`、`vbscript:`、`file:` 以及任何解析失败的值。
 *
 * 返回 `null` 表示"不可作为链接地址"，调用方据此退化为纯文本。
 */
export function sanitizeHref(raw: string): string | null {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') return null;

  // 页内锚点：本页没有锚点体系，但保留语义（渲染层会退化为不可点击的样式）
  if (trimmed.startsWith('#')) return trimmed;

  // 无协议分隔符 → 项目内相对链接，不做导航、仅保留语义
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  return ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? trimmed : null;
}

/** 行内节点 → 纯文本（用于列宽估算与「复制纯文本」场景） */
export function inlineToPlainText(nodes: readonly InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
        case 'code':
          return n.value;
        default:
          return inlineToPlainText(n.children);
      }
    })
    .join('');
}
