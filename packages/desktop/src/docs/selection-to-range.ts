/**
 * 「正文里选了一段」→「原文第几行」的换算（纯函数，无 React）。
 *
 * ## 为什么不能按字符算，只能按块算
 *
 * 渲染出的文本与原文并不逐字相同：`**粗体**` 在 DOM 里是 `粗体`，
 * `[文字](url)` 只剩 `文字`，代码块还带着语法高亮的结构。要把「渲染文本里的
 * 第 37 个字符」映射回「原文第几行」，得为每种行内节点维护一张偏移表 ——
 * 那张表本身的出错概率，比它带来的精度收益更高。
 *
 * 所以粒度是**块**：`MarkdownView` 给每个块挂上原文行号区间，选区落在哪个块里，
 * 就发那个块的行号。代价是「选中段落中间一句」会带上整段；收益是**永远不会算错**
 * —— 而算错的行号会被真的发给 Agent，它不会报错，只是读错地方，答非所问。
 *
 * 这个代价是可控的：界面在发送前会把行号显示出来（「第 5–9 行」），
 * 用户看到的与实际发出的完全一致，没有意外。
 *
 * ## 为什么向上找而不是向下查
 *
 * 选区端点可能落在很深的行内元素里（`<li><p><strong><em>` 里的文字节点）。
 * 从端点向上找到**最近**的带行号祖先，正好是「包含这段文字的最小块」——
 * 列表项优先于整个列表，代码块优先于外层容器。向下查会拿到外层那个大块。
 */

/** 原文行号区间（1-based，闭区间；与 `md-blocks.ts` 的 `SourceLines` 同口径） */
export interface LineSpan {
  start: number;
  end: number;
}

/** 渲染层挂在块上的标记属性名 */
export const LINE_START_ATTR = 'data-line-start';
export const LINE_END_ATTR = 'data-line-end';

/** 只依赖最小契约，便于在 node 环境（无 DOM）里用假对象单测 */
interface NodeLike {
  nodeType?: number;
  parentElement?: NodeLike | null;
  getAttribute?: (name: string) => string | null;
}

/** 读一个节点上的行号区间；没有或读不出数字时返回 null */
function spanOf(el: NodeLike): LineSpan | null {
  const get = el.getAttribute;
  if (typeof get !== 'function') return null;
  const s = Number(get.call(el, LINE_START_ATTR));
  const e = Number(get.call(el, LINE_END_ATTR));
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 1 || e < s) return null;
  return { start: s, end: e };
}

/**
 * 从任意节点（通常是选区端点，可能是文字节点）向上找最近的带行号的块。
 *
 * 找不到返回 null —— 调用方据此不显示「发送选中行」入口。宁可没有入口，
 * 也不要凭当前滚动位置猜一个行号发出去。
 */
export function nearestLineSpan(node: NodeLike | null | undefined): LineSpan | null {
  let cur: NodeLike | null | undefined = node;
  // 有环保护：DOM 正常不会有环，但这段代码接收的是外部传入的节点
  for (let steps = 0; cur && steps < 1000; steps++) {
    const span = spanOf(cur);
    if (span) return span;
    cur = cur.parentElement;
  }
  return null;
}

/**
 * 选区 → 行号区间。
 *
 * ## 取两端的 min / max，而不是只取起点
 *
 * 跨块选中时（从第 3 段的中间拖到第 5 段），起点在第 3 段的块、终点在第 5 段的块。
 * 只取起点会漏掉一半内容，而「块在文档里是有序的」这一点保证 `min..max`
 * 恰好覆盖中间所有块。
 *
 * ## 反向选择（从下往上拖）
 *
 * 浏览器的 `anchorNode` / `focusNode` 保留方向，但 `getRangeAt(0)` 的
 * `startContainer` / `endContainer` 总是文档序靠前/靠后那个，所以这里用 Range
 * 而不是 anchor/focus，天然不受拖动方向影响。
 *
 * @param selection 真实 `Selection` 或测试用的同形对象
 */
export function selectionLineSpan(selection: SelectionLike | null | undefined): LineSpan | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!range) return null;
  const a = nearestLineSpan(range.startContainer as NodeLike | null);
  const b = nearestLineSpan(range.endContainer as NodeLike | null);
  if (!a || !b) return null;
  return { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) };
}

/** 与 DOM `Range` 同形的只读契约（测试里可以不造 DOM 就传假对象） */
export interface RangeLike {
  startContainer: unknown;
  endContainer: unknown;
}

/** 与 DOM `Selection` 同形的只读契约 */
export interface SelectionLike {
  isCollapsed: boolean;
  rangeCount: number;
  getRangeAt: (index: number) => RangeLike | null | undefined;
}

/**
 * 选区是否「太碎」不值得发 —— 纯空白、或只有一个字。
 *
 * 一个字的选择多半是双击选词时的手滑；把它变成一个「发送第 N 行」的按钮，
 * 反而会让用户以为功能在乱弹。判断用 `toString()`，没有就当作有内容。
 */
export function isUsefulSelection(selection: SelectionLike | null | undefined): boolean {
  if (!selection || selection.isCollapsed) return false;
  const text = (selection as { toString?: () => string }).toString;
  if (typeof text !== 'function') return true;
  return text.call(selection).trim().length >= 2;
}
