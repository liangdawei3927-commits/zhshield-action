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

/** 估算可视高度，只用于「悬浮卡贴顶/贴底」判定，不参与布点 */
const NAV_VIEWPORT_EST = 560;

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
  /** 悬浮卡对齐方式：贴近可视边的那两点改用贴边，卡片才不会被裁 */
  align: 'top' | 'center' | 'bottom';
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

/** 偏移换算成「假设可视高 560px」时的百分比 —— 只给悬浮卡贴边判定用 */
function offsetToPercent(offset: number): number {
  return 50 + (offset / NAV_VIEWPORT_EST) * 100;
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
      align: tooltipAlign(offsetToPercent(offset)),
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

/**
 * 悬浮卡的对齐方式：贴顶 / 居中 / 贴底。
 *
 * 卡片高约 70px。整簇居中后大多数点都在中间，但条数极多时首尾会接近可视边，
 * 一律垂直居中就会有一半伸到消息区外面 —— 外层若有 `overflow` 就被切掉。
 * 所以靠近上下边的那几个点改成「卡片边贴点边」，卡片永远整块在消息区内。
 *
 * 入参是「假设可视高 560px」换算出的百分比（见 `offsetToPercent`）——
 * 不测量真实高度，换窗口大小时最多是贴边判早了/晚了一点，不会错位。
 */
export function tooltipAlign(top: number): 'top' | 'center' | 'bottom' {
  if (top < 18) return 'top';
  if (top > 82) return 'bottom';
  return 'center';
}

/** 少于这个条数不画导航：一个点的「导航」没有导航价值，只是多了一个可疑的圆 */
export const NAV_MIN_DOTS = 2;

/** 滚动到某条消息。`block: 'center'` 让它在可视区正中，而不是贴着顶边 */
export function jumpToMessage(id: string): void {
  const el = document.getElementById(`msg-${id}`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
