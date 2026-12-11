/**
 * 讨论三态 reducer（discussion-state）单测。
 *
 * 重点四条：① 立 claim→未校验；② 被攻击→待判定；③ **永不出绿**；
 * ④ 自攻忽略 / 攻击不存在的主张忽略 / 无变化返回原引用（React 派生量稳定）。
 */
import { describe, expect, it } from 'vitest';
import { EMPTY_DISCUSSION_STATE, reduceDiscussion } from '../agent-chat/discussion-state';
import type { DiscussionInput, DiscussionSignal } from '../agent-chat/discussion-contract';

function input(messageId: string, speaker: string, signals: DiscussionSignal[]): DiscussionInput {
  return { messageId, speaker, signals };
}
const claim = (messageId: string, text = '断言'): DiscussionSignal => ({
  kind: 'claim',
  messageId,
  text,
});
const attack = (target: string, messageId = 'a'): DiscussionSignal => ({
  kind: 'attack',
  messageId,
  text: '拆',
  targetMessageId: target,
});

describe('reduceDiscussion', () => {
  it('立一条 CLAIM → 未校验', () => {
    const s = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    expect(s.claims).toHaveLength(1);
    expect(s.claims[0]?.state).toBe('unchecked');
    expect(s.claims[0]?.speaker).toBe('甲');
  });

  it('别的发言 ATTACK 指向它 → 待判定，记录攻击者', () => {
    const s1 = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    const s2 = reduceDiscussion(s1, input('m2', '乙', [attack('m1', 'm2')]));
    expect(s2.claims[0]?.state).toBe('challenged');
    expect(s2.claims[0]?.attackedBy).toEqual(['乙']);
  });

  it('ATTACK 指向不存在的主张 → 什么都不变（返回原引用）', () => {
    const s1 = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    const s2 = reduceDiscussion(s1, input('m2', '乙', [attack('ghost', 'm2')]));
    expect(s2).toBe(s1);
  });

  it('攻击自己的主张被忽略', () => {
    const s1 = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    const s2 = reduceDiscussion(s1, input('m1', '甲', [attack('m1', 'm1')]));
    expect(s2).toBe(s1);
  });

  it('ECHO 不改状态', () => {
    const s1 = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    const echo: DiscussionSignal = { kind: 'echo', messageId: 'm3', text: '同意' };
    const s2 = reduceDiscussion(s1, input('m3', '丙', [echo]));
    expect(s2).toBe(s1);
  });

  it('同一条消息重复 CLAIM 只记一次', () => {
    const s = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1'), claim('m1')]));
    expect(s.claims).toHaveLength(1);
  });

  it('多人攻击同一条：attackedBy 累积且去重', () => {
    const s1 = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    const s2 = reduceDiscussion(s1, input('m2', '乙', [attack('m1', 'm2')]));
    const s3 = reduceDiscussion(s2, input('m3', '丙', [attack('m1', 'm3')]));
    const s4 = reduceDiscussion(s3, input('m2', '乙', [attack('m1', 'm2')])); // 乙重复攻击
    expect(s4.claims[0]?.attackedBy).toEqual(['乙', '丙']);
  });

  it('M1 三态永不出「站住/绿」', () => {
    let s = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    s = reduceDiscussion(s, input('m2', '乙', [attack('m1', 'm2')]));
    s = reduceDiscussion(s, input('m3', '丙', [attack('m1', 'm3')]));
    for (const c of s.claims) {
      expect(['unchecked', 'challenged']).toContain(c.state);
    }
  });

  it('无变化返回原引用（供 React 跳过重渲染）', () => {
    const s1 = reduceDiscussion(EMPTY_DISCUSSION_STATE, input('m1', '甲', [claim('m1')]));
    const s2 = reduceDiscussion(s1, input('m9', 'x', []));
    expect(s2).toBe(s1);
  });
});
