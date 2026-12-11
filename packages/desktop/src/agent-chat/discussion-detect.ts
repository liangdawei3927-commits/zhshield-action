/**
 * 纯附和检测（防谄媚，28 号稿 §六 / D8）。
 *
 * ## 为什么只认显式 [[ECHO]]，不从自然语言里猜「这算不算附和」
 *
 * 「我同意 X」和「我同意 X，但有个前提……」文本上差之毫厘、判意却相反。用启发式
 * 规则去猜，要么漏（把真附和当论据）、要么误（把带论据的支持当附和）。协议已强制
 * 每轮带机器块，所以这里**只信结构化标记**：标了 ECHO 才算附和，其余一律不判——
 * 不确定就不下结论，与整仓纪律一致。
 *
 * ## 只打标、不惩罚
 *
 * M1 只回答「该不该给它贴『疑似附和』标」，不扣分不阻断；「不计入论据」的硬扣分
 * 要等 M2 的结构判定。所以这里返回布尔给 UI 用，不承担惩罚逻辑。
 */
import type { DiscussionSignal } from './discussion-contract';
import { parseSignals } from './discussion-parse';

/** 该信号是否被判定为纯附和（仅 [[ECHO]]）。 */
export function detectEcho(signal: DiscussionSignal): boolean {
  return signal.kind === 'echo';
}

/**
 * 整条发言是否「纯附和」：正文解析出 ECHO、且**没有任何 CLAIM / ATTACK**。
 *
 * 只要带实质主张或攻击就不算纯附和——它给了论据，该当论据看，而不是贴「附和」标。
 * 供界面按消息内容直接判定（无需额外状态）：确定性、不猜自然语言。
 */
export function isEchoMessage(content: string): boolean {
  const signals = parseSignals(content, '');
  const hasEcho = signals.some(detectEcho);
  const hasSubstantive = signals.some((s) => s.kind === 'claim' || s.kind === 'attack');
  return hasEcho && !hasSubstantive;
}
