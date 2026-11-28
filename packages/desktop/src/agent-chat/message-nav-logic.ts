/**
 * 发言导航的纯逻辑（右侧圆点导航栏）。
 *
 * ## 为什么需要它
 *
 * 群聊里一轮讨论会产出十几条气泡，而用户真正想回看的是**自己问过的那几句**。
 * 滚动条只能表达「我在哪儿」，不能表达「我问过几次、都在哪」。导航栏把
 * 「我发过 N 条」变成一眼可见的刻度，点到即跳转。
 *
 * ## 为什么只取用户消息
 *
 * 用户要的是「我每次发送的内容」。若把 AI 发言也算进去，20 条的讨论会变成
 * 60 个点，刻度失去分辨率，而 AI 的回答本来就能顺着上下文扫到。
 *
 * ## 位置：竖中线上的一小簇，而不是铺满整屏（2026-11-25 深夜改）
 *
 * 最初按百分比布点（第一条 4%、最后一条 96%），结果 3 条发言就把点撒到整栏
 * 上下两端 —— 用户拿 WorkBuddy 的截图指出：那边是**右侧中间紧凑的一簇**，
 * 上下都不挨边。于是改成「以竖直中线为轴、按固定像素间距往上往下排」：
 *
 * - 间距 12px（紧凑到一眼看成「一排刻度」），条数多时压到最低 3px；
 * - 整簇高度上限 480px，超了就继续压间距，**绝不铺满整栏**；
 * - 用 `calc(50% + Npx)` 定位，不需要测量容器高度，SSR 也能算出稳定结果。
 */
import type { ChatMessage } from './chat-core';

/** 预览正文上限：tooltip 三行大约这么多字，再多也被 CSS 的 line-clamp 截掉 */
const PREVIEW_MAX = 90;

/** 圆点默认间距（px）：这一簇要紧凑到「像一排刻度」 */
const NAV_STEP_MAX = 12;

/** 间距下限：再挤就分不清有几个点了 */
const NAV_STEP_MIN = 3;

/** 整簇高度上限（px）：超过就压间距，不让它铺满整栏 */
const NAV_CLUSTER_MAX = 480;

export interface NavAnchor {
  /** 消息 id（渲染时拼成 `msg-<id>` 作为滚动锚点） */
  id: string;
  /** 第几条用户发言，1 起 */
  ordinal: number;
  /** `HH:mm` —— 与气泡上的时间同格式 */
  stamp: string;
  /** 折成一行并截断的正文 */
  preview: string;
  /** 距竖直中线的像素偏移（负 = 在中线之上）。渲染成 `calc(50% + Npx)` */
  offset: number;
  /**
   * 是不是最后一条（最近那次发言）。
   *
   * 渲染成「常亮」的那一个点：其余点平时是 40% 透明，只有它恒为实心 ——
   * 一竖排点里立刻能认出「我现在聊到哪儿了」，不用去数点或看时间戳。
   */
  isLatest: boolean;
}

/** 只到分钟：群聊不需要秒，而秒会让同一个 tooltip 里出现两列数字 */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 折掉所有空白（含换行）并截断 —— tooltip 要的是「一眼认出是哪句」 */
export function previewOf(text: string, max: number = PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return '（空消息）';
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * 圆点间距：条数越多越挤，但有下限。
 *
 * 13 条以内一律 12px（一眼是「一排刻度」）；再往上按 480px 的簇高上限摊，
 * 摊到 3px 还放不下就认了 —— 那种对话长度下，导航的意义已经变成「量级」
 * 而不是「精确跳转」。
 */
export function navStep(count: number): number {
  if (count <= 1) return NAV_STEP_MAX;
  const fit = Math.floor(NAV_CLUSTER_MAX / (count - 1));
  return Math.max(NAV_STEP_MIN, Math.min(NAV_STEP_MAX, fit));
}

/** 第 index 个点距竖直中线的像素偏移（整簇居中，不铺满整栏） */
export function dotOffset(index: number, count: number): number {
  if (count <= 1) return 0;
  return Math.round((index - (count - 1) / 2) * navStep(count));
}

/**
 * 偏移 → CSS 定位表达式。
 *
 * 不写 `calc(50% + -12px)`：那虽然合法，但老解析器和部分压缩器会把它当错误。
 * 这里按符号拼 `+` / `-`，零偏移直接 `calc(50%)`。
 */
export function topExpr(offset: number): string {
  if (offset === 0) return 'calc(50%)';
  return `calc(50% ${offset > 0 ? '+' : '-'} ${Math.abs(offset)}px)`;
}

/** 消息流 → 导航锚点（只收用户消息，顺序即时间顺序） */
export function navAnchors(messages: readonly ChatMessage[]): NavAnchor[] {
  const mine = messages.filter((m) => m.kind === 'user');
  return mine.map((m, i) => {
    const offset = dotOffset(i, mine.length);
    return {
      id: m.id,
      ordinal: i + 1,
      stamp: formatClock(m.createdAt),
      preview: previewOf(m.content),
      offset,
      // 最后一条 = 最近那次发言，它的点常亮
      isLatest: i === mine.length - 1,
    };
  });
}

/**
 * 导航栏到底渲不渲染。
 *
 * 消息区右侧要不要留出那 16px 空白，必须和「导航在不在」同一个判断 ——
 * 否则没有导航时消息还缩进一块，看着像漏了东西。
 */
export function hasNavigator(messages: readonly ChatMessage[]): boolean {
  return navAnchors(messages).length >= NAV_MIN_DOTS;
}

/** 少于这个条数不画导航：一个点的「导航」没有导航价值，只是多了一个可疑的圆 */
export const NAV_MIN_DOTS = 2;

/**
 * 悬停「风琴」的宽度阶梯 —— 照抄 Cursor 的 conversation-minimap。
 *
 * ## 出处（不是猜的）
 *
 * 从本机 `/Applications/Cursor.app` 的产物里逆出来的。Cursor 用 CSS-in-JS，
 * 哈希类名对应的规则是：
 *
 * ```css
 * .glass-1es2f65{--minimap-distance:abs(var(--minimap-index) - var(--minimap-hover-index,-1000))}
 * .glass-1vnnqqr{width:calc(6px
 *   + 6px*clamp(0, 1 - var(--minimap-distance), 1)
 *   + 4px*clamp(0, 2 - var(--minimap-distance), 1)
 *   + 2px*clamp(0, 3 - var(--minimap-distance), 1)
 *   + 2px*clamp(0, 4 - var(--minimap-distance), 1))}
 * .glass--default-marker:hover .glass-1yuyxj6{background-color:var(--cursor-icon-primary)}
 * ```
 *
 * 展开成阶梯就是：距离 0 → 20px、1 → 14px、2 → 10px、3 → 8px、≥4 → 6px。
 *
 * ## 为什么是这条阶梯，而不是「整列全展开」
 *
 * 这是用户两次纠正之后才对齐的规格：不是一次只开一条（那样仍要逐条试），
 * 也不是整列摊成一叠卡片（那样遮住正文），而是**鼠标所在那条最长，
 * 上下邻居按距离递减** —— 视觉上是从鼠标处向两侧张开的扇形/风琴。
 *
 * 这条算的是「光标停在第 hoverIndex 条时，第 index 条该多宽」。
 * `hoverIndex` 为 undefined（没悬停）时全部回到 6px 基线，
 * 也就是一竖排整齐等宽的短横 —— 也就是「圆点」的静止态。
 */
export function accordionWidth(index: number, hoverIndex: number | undefined): number {
  if (hoverIndex === undefined) return BAR_MIN_W;
  const d = Math.abs(index - hoverIndex);
  return (
    BAR_MIN_W +
    6 * clamp01(1 - d) +
    4 * clamp01(2 - d) +
    2 * clamp01(3 - d) +
    2 * clamp01(4 - d)
  );
}

/** `clamp(0, n, 1)`：与 Cursor 规则里的 clamp 同义 */
function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** 静止态的条宽（px）—— 对齐 Cursor 的 6px 基线，视觉上就是一个小圆点 */
export const BAR_MIN_W = 6;

/** 条的固定高度（px）：Cursor 用 2px 细线，这里用圆点直径 6px 的胶囊 */
export const BAR_H = 6;

/** 悬停命中带的额外余量（px）：鼠标可以略微超出整簇范围一点，手感更宽容 */
export const HIT_SLACK = 10;

/**
 * 纵坐标 → 索引：整列「上下滑动」的核心判定。
 *
 * 为什么需要它（而不是让每个点自己 hover）：点的可点区 16px 高、间距只有
 * `navStep`（默认 12px），相邻可点区**重叠 4px**。鼠标落进重叠带时，
 * 最终触发哪个由 DOM 顺序决定 —— 表现为「指着第 3 条却亮了第 4 条」。
 * 改成在整列上听 pointermove、用纵坐标反算索引，判定永远唯一。
 *
 * 整簇以中线居中摆放（点用 `calc(50% ± offset)`），所以
 * `(clientY - 中线) / step + (count-1)/2` 四舍五入就是第几条。
 * 超出整簇范围超过 `hitSlack` 时返回 undefined（视为离开，收回风琴）。
 */
export interface HitTestInput {
  /** 指针的视口纵坐标 */
  clientY: number;
  /** 整列的视口上边 */
  rectTop: number;
  /** 整列高度 */
  rectH: number;
  /** 总条数 */
  count: number;
  /** 命中带余量，缺省 `${HIT_SLACK}` */
  hitSlack?: number;
}

export function indexAtY({
  clientY,
  rectTop,
  rectH,
  count,
  hitSlack = HIT_SLACK,
}: HitTestInput): number | undefined {
  if (count <= 0) return undefined;
  const center = rectTop + rectH / 2;
  const step = navStep(count);
  const span = ((count - 1) / 2) * step;
  const rel = clientY - center;
  if (Math.abs(rel) > span + hitSlack) return undefined;
  /**
   * 必须先加上 `(count-1)/2` 这个「半簇偏移」再取整，不能先取整再相加。
   *
   * 偶数条时 `(count-1)/2` 是 .5（10 条 → 4.5）。先取整再相加会吐出 5.5 这种
   * 非整数索引：`hoverIndex === idx` 永远不成立，宽度按 d=0.5 算成 17px 而不是
   * 20px —— 表现为「偶数条消息时风琴失灵」。奇数条时 (count-1)/2 是整数，
   * 恰好掩盖了这个缺陷，所以单测必须同时覆盖奇偶两种条数。
   */
  const raw = Math.round((count - 1) / 2 + rel / step);
  return Math.min(count - 1, Math.max(0, raw));
}

/** 滚动到某条消息。`block: 'center'` 让它在可视区正中，而不是贴着顶边 */
export function jumpToMessage(id: string): void {
  const el = document.getElementById(`msg-${id}`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
