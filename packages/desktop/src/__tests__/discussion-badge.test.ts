/**
 * 主张徽标视图模型（discussion-badge）单测。
 *
 * 重点：普通发言/无态返回 null、两态各出对应对字、**永不出绿**。
 */
import { describe, expect, it } from 'vitest';
import { claimBadgeFor } from '../agent-chat/discussion-badge';
import type { DiscussionState } from '../agent-chat/discussion-contract';

const unchecked: DiscussionState = {
  claims: [{ messageId: 'm1', speaker: '甲', text: 'x', state: 'unchecked', attackedBy: [] }],
};
const challenged: DiscussionState = {
  claims: [
    { messageId: 'm1', speaker: '甲', text: 'x', state: 'challenged', attackedBy: ['乙', '丙'] },
  ],
};

describe('claimBadgeFor', () => {
  it('没有讨论态（老调用方不传）：null，不炸', () => {
    expect(claimBadgeFor('m1', undefined)).toBeNull();
  });

  it('不是主张的消息：null（普通发言不挂徽标）', () => {
    expect(claimBadgeFor('m9', unchecked)).toBeNull();
  });

  it('未校验主张：标「未校验」，说明尚无人检验', () => {
    const v = claimBadgeFor('m1', unchecked);
    expect(v?.tone).toBe('unchecked');
    expect(v?.label).toBe('未校验');
    expect(v?.hint).toContain('尚无人检验');
  });

  it('待判定主张：标「待判定」，说明有几人在质疑', () => {
    const v = claimBadgeFor('m1', challenged);
    expect(v?.tone).toBe('challenged');
    expect(v?.label).toBe('待判定');
    expect(v?.hint).toContain('2 人');
  });

  it('永不出绿：只会是 unchecked / challenged 两种 tone', () => {
    for (const s of [unchecked, challenged]) {
      const v = claimBadgeFor('m1', s);
      expect(['unchecked', 'challenged']).toContain(v?.tone);
    }
  });
});
