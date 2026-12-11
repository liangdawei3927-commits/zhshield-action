/**
 * 讨论会话内的三态状态机（M1，会话内内存态、切会话即丢、不落库）。
 *
 * ## 为什么是一个纯 reducer
 *
 * 输入「上一条消息之前的状态 + 这一条消息」→ 输出新状态，不碰 IO、不碰时间、
 * 不读全局。这样它能 100% 单测，也能在 M2 上移到主进程落账本时几乎零改动复用。
 *
 * ## 三态怎么变（M1 只有两态）
 *
 * - 一条发言立了 CLAIM → 该主张先记 `unchecked`（未校验）。
 * - 另一条发言用 [[ATTACK]] 指向它的 messageId → 转 `challenged`（待判定）。
 *   但 **永不转绿**：绿的「站住」要 M2 判「达标且没拆动」，M1 不能冒充。
 * - [[ECHO]] 不改状态（起不到任何校验作用）。
 *
 * ## 攻击者不许攻击自己
 *
 * 协议要求「提出者不攻击自己」，这里做防御性兜底：speaker 与主张者相同就忽略。
 * 纯函数不做 IO，把这条拦截放在这里最省心——UI 层和主进程都不用各防一遍。
 */
import type { ClaimView, DiscussionInput, DiscussionState } from './discussion-contract';

export const EMPTY_DISCUSSION_STATE: DiscussionState = { claims: [] };

export function reduceDiscussion(
  prev: DiscussionState,
  input: DiscussionInput,
): DiscussionState {
  let claims = prev.claims;
  let changed = false;

  for (const sig of input.signals) {
    if (sig.kind === 'claim') {
      // 同一条消息只立一次主张，重复解析到就忽略
      if (claims.some((c) => c.messageId === sig.messageId)) continue;
      claims = [
        ...claims,
        {
          messageId: sig.messageId,
          speaker: input.speaker,
          text: sig.text,
          state: 'unchecked',
          attackedBy: [],
        },
      ];
      changed = true;
      continue;
    }

    if (sig.kind === 'attack' && sig.targetMessageId) {
      const targetId = sig.targetMessageId;
      const target = claims.find((c) => c.messageId === targetId);
      // attack 指向不存在的主张：忽略（不脑补成「新的主张」）
      if (!target) continue;
      // 攻击者不许攻击自己的主张
      if (target.speaker === input.speaker) continue;
      // 同一人重复攻击同一条，不重复记账
      if (target.state === 'challenged' && target.attackedBy.includes(input.speaker)) {
        continue;
      }
      const attacker = input.speaker;
      claims = claims.map((c): ClaimView => {
        if (c.messageId !== targetId) return c;
        return {
          ...c,
          state: 'challenged',
          attackedBy: c.attackedBy.includes(attacker)
            ? c.attackedBy
            : [...c.attackedBy, attacker],
        };
      });
      changed = true;
    }
  }

  // 没有变化就返回原引用：React 层据此跳过重渲染（派生量保持不变）
  return changed ? { claims } : prev;
}
