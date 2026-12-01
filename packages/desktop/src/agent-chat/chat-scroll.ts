/**
 * 消息区滚到底的策略（2026-12 报障的落地点）。
 *
 * ## 用户原话
 *
 * 「点进来，不管是哪个聊天页面，只要有聊天记录，都会从上往下滚动一下，
 *  像是人在查看聊天记录一样。点进来不该正常显示最后一段聊天记录吗？」
 *
 * ## 根因
 *
 * 旧实现只有一句，放在一个不区分「装载」与「追加」的 effect 里：
 *
 * ```ts
 * useEffect(() => {
 *   bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
 * }, [chat.messages, chat.streaming, chat.thinking]);
 * ```
 *
 * 打开一个群 = `loadSessionData` 把整段历史一次性塞进 `messages`。于是同一个
 * effect 在**换会话**时也跑了一遍，而且用的是 `smooth` —— 新内容把滚动高度
 * 一下撑到几千像素，浏览器从当下的滚动位置（顶部）一路动画到底部。用户看到的
 * 就是「有人在替他往下翻聊天记录」。
 *
 * ## 三件事被一行代码混成了一件
 *
 * - **装载**（换会话 / 整段替换）：内容整体换了 → 立刻落到底部，不能有动画
 *   （那一帧就该是最终状态，否则就是可见的「自动翻阅」）；
 * - **追加**（同一段对话多了一句）：平滑滚过去，让用户看见新长出来的字；
 * - **跟随**（流式增量、思考态、撤回）：内容在动但条数没加新的 → 直接落位，
 *   不要每帧重启一次平滑动效（那会让滚动一直追不上光标，反而更像「卡着往下蹭」）。
 *
 * 再加一条横向规则：用户**往上翻着读历史**时不要把他拽回底部 —— 他不是每次
 * 都想看最新那句，未读红点会告诉他后面还有。
 *
 * ## 为什么直接改 `scrollTop` 而不是 `scrollIntoView`
 *
 * `scrollIntoView` 会连带滚动**所有**可滚祖先（含外层布局与窗口），消息区
 * 一多滚一次就可能把整个页面带偏。只有本容器该动，就直接算它的高度。
 */
import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** 离底部多近算「还在看最新」。一行气泡约 40~70px，取 80px ≈ 「最多往上挪了一句半」 */
export const STICK_THRESHOLD_PX = 80;

/**
 * 消息区的「形状签名」：用来判断这次变化是装载、追加还是跟随。
 *
 * 只取三样便宜且稳定的东西：
 * - `sessionId`：会话本身换了 → 一定是装载；
 * - `count`：条数，用来区分「追加一条」与「最后一条在长」；
 * - `firstId`：**第一条**的 id。追加时它不变，整段替换时它变。
 *
 * 为什么不比较最后一条：最后一条在流式期间每帧都是新的（内容增长），
 * 那正是要「跟随」的场景；拿它当判据会把流式也判成装载。
 */
export interface ScrollSignature {
  sessionId: string | null;
  count: number;
  firstId: string | null;
}

/** 这次变化该怎么滚 */
export interface ScrollPlan {
  /** 是否要滚到底（false = 用户正在回看历史，别动他） */
  follow: boolean;
  /** 滚的时候是否用平滑动画（只有「多了一句新消息」才值得动画） */
  animate: boolean;
}

/** 从当前状态取签名（纯函数，测试与 hook 共用一份口径） */
export function signatureOf(
  sessionId: string | null,
  messages: readonly { id: string }[],
): ScrollSignature {
  return {
    sessionId,
    count: messages.length,
    firstId: messages[0]?.id ?? null,
  };
}

/** 内容整体换了：首次渲染、换会话，或同一会话被整段重载（重试、回到某个群） */
function isWholeReplace(prev: ScrollSignature | null, next: ScrollSignature): boolean {
  if (!prev) return true;
  if (prev.sessionId !== next.sessionId) return true;
  return prev.firstId !== next.firstId;
}

/**
 * 算出这次该怎么滚。
 *
 * `distanceFromBottom` 只在「已经装载完、用户可能正看着」的分支里才有意义；
 * 装载时不看它 —— 用户点进一个群，第一眼就该是最新那段对话。
 */
export function planScroll(opts: {
  prev: ScrollSignature | null;
  next: ScrollSignature;
  distanceFromBottom: number;
}): ScrollPlan {
  const { prev, next, distanceFromBottom } = opts;

  if (isWholeReplace(prev, next)) return { follow: true, animate: false };

  const nearBottom = distanceFromBottom <= STICK_THRESHOLD_PX;
  const appended = next.count > (prev as ScrollSignature).count;
  return { follow: nearBottom, animate: appended && nearBottom };
}

/** `useChatScroll` 的入参：判据要读的字段 + 两个「变化时也要跟上」的瞬时态 */
export interface ScrollSource {
  sessionId: string | null;
  messages: readonly { id: string }[];
  /** 流式增量：不改变判据，但变化时要跟上（讨论正在长出新的字） */
  streaming: object;
  /** 思考态：同上，出现 / 消失都意味着消息区内容要动 */
  thinking: object | null;
}

/**
 * 把滚动策略挂到消息区的滚动容器上，返回该容器的 ref。
 *
 * ## 为什么是 `useLayoutEffect` 而不是 `useEffect`
 *
 * 装载时必须**先于绘制**落位。用 `useEffect` 的话浏览器会先画出「列表顶部」
 * 那一帧，再跳到底部 —— 用户看到的是闪一下。`useLayoutEffect` 在 DOM 变更后、
 * 绘制前同步执行，第一帧就是最终状态，视觉上完全无感。
 *
 * ## 为什么动画只在「追加一句」时开
 *
 * `scrollTo({ behavior: 'smooth' })` 每帧重调会不断重启动画，滚动永远落在光标
 * 后面 —— 流式输出时就像「一直卡着往下蹭」。装载与跟随都直接赋值，只有离散的
 * 一条新消息才值得那 200ms 的过渡。
 */
export function useChatScroll(src: ScrollSource): RefObject<HTMLDivElement> {
  const scrollRef = useRef<HTMLDivElement>(null);
  // 上一次的形状：用来区分「装载」与「追加」。用 ref 而不是 state ——
  // 它不参与渲染，写进 state 会让每次消息变化多一次无意义的渲染。
  const prevSigRef = useRef<ScrollSignature | null>(null);

  const { sessionId, messages, streaming, thinking } = src;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const next = signatureOf(sessionId, messages);
    const prev = prevSigRef.current;
    prevSigRef.current = next;
    if (!el) return;

    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const plan = planScroll({ prev, next, distanceFromBottom });
    if (!plan.follow) return;

    if (plan.animate) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      return;
    }
    // 同步赋值：赋值那一帧就已经在底部，没有可被看见的滚动过程
    el.scrollTop = el.scrollHeight;
  }, [sessionId, messages, streaming, thinking]);

  return scrollRef;
}
