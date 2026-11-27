/**
 * 「当前群」→「当前会话」的判定（纯函数，便于单测）。
 *
 * ## 一个群就是一个会话
 *
 * 用户原话：「每个群组点进去就是一个聊天会话」。于是界面上不再有
 * 「话题列表 + 新开话题」这层，会话与群是一一对应的：建群即建会话。
 *
 * 但底层的 `chat_session` 表仍然是「多条会话可挂一个群」（历史数据也是这么存的），
 * 所以渲染层必须明确：**该把哪一条当作这个群的会话**。答案取最近更新的那条 ——
 * `listChatSessions` 已按 `updated_at DESC` 排序，`find` 命中的第一条就是它。
 * 这条规则写在这里而不是散在 effect 里，是因为它决定了「点群名看到哪段对话」，
 * 值得有一条能直接读的用例钉住。
 */
import type { SessionSummary } from './chat-contract';

export type GroupSessionAction =
  | { kind: 'keep' }
  | { kind: 'open'; sessionId: string }
  | { kind: 'create' }
  /** 手上挂着一个会话，但已经没有「当前群」—— 它必然已失效，必须从界面上撤掉 */
  | { kind: 'clear' };

/**
 * 决定「选中的群」该走哪条路：
 *
 * - `keep`   当前会话就属于这个群（或压根没有会话），什么都不用做（幂等，effect 反复跑也不会抖动）
 * - `open`   这个群已有会话（历史数据 / 另一处建的），切过去
 * - `create` 这个群还没有会话，需要补建一个
 * - `clear`  没有当前群，但界面上还挂着一个会话 —— 撤掉它
 *
 * ## `clear` 这条分支是踩出来的（2026-11-26）
 *
 * 原来 `groupId === null` 一律 `keep`，理由是「别建出不属于任何群的孤儿会话」。
 * 但删群之后 `null` 有第二种含义：群没了，聊天记录却还挂在中间。
 * 用户截图报障「群组删除了聊天记录还在」，库里 `chat_group / chat_session /
 * chat_message` 都已经是 0 行 —— 纯粹是渲染层没撤。
 *
 * 换句话说，`null` 不是「不要动」，而是「没有任何会话该被显示」。
 */
export function resolveGroupSession(opts: {
  sessions: readonly SessionSummary[];
  activeId: string | null;
  groupId: string | null;
}): GroupSessionAction {
  const { sessions, activeId, groupId } = opts;
  if (groupId === null) return activeId === null ? { kind: 'keep' } : { kind: 'clear' };

  const current = sessions.find((s) => s.id === activeId);
  if (current && (current.group_id ?? null) === groupId) return { kind: 'keep' };

  // 列表已按 updated_at 倒序：命中的第一条就是「这个群最近聊过的会话」
  const existing = sessions.find((s) => (s.group_id ?? null) === groupId);
  if (existing) return { kind: 'open', sessionId: existing.id };
  return { kind: 'create' };
}
