/**
 * 自动续跑策略的确定性用例。
 *
 * 2026-12-08 起不再有「轮数硬顶」：策略层只有三个停止条件 —— 未选模式（旧调用方）、
 * 用户停止、上一轮全员失败。讨论档收敛由循环层转流水线，执行 / 流水线由
 * 自报完成 / 验收通过 / 打转收尾；费用与墙钟由预算层兜底。
 *
 * 这里锁的是「哪些情况绝不能续」：判错会替用户继续烧钱，或者让一场
 * 还在收敛的讨论被提前掐断。策略是纯函数，所以不碰 IPC / DB。
 */
import { describe, expect, it } from 'vitest';
import { autoRoundNote, nextAutoRound, type AutoRoundState } from '../agent-chat/chat-autorun';

const base: AutoRoundState = {
  mode: 'debate',
  rounds: 1,
  aborted: false,
  allFailed: false,
};

describe('自动续跑：何时停', () => {
  it('未选模式（旧调用方）一律不续跑，保持旧行为', () => {
    expect(nextAutoRound({ ...base, mode: undefined })).toBe('stop');
  });

  it('任何讨论档都会续跑，直到收敛或用户停止', () => {
    for (const mode of ['exchange', 'debate', 'rebut'] as const) {
      expect(nextAutoRound({ ...base, mode })).toBe('continue');
      expect(nextAutoRound({ ...base, mode, rounds: 10 })).toBe('continue');
      expect(nextAutoRound({ ...base, mode, rounds: 9999 })).toBe('continue');
    }
  });

  it('流水线同样不设轮数上限：验收通过才算完', () => {
    expect(nextAutoRound({ ...base, mode: 'pipeline', rounds: 40 })).toBe('continue');
    expect(nextAutoRound({ ...base, mode: 'pipeline', rounds: 400 })).toBe('continue');
  });

  it('用户停止、或上一轮全员失败，都停', () => {
    expect(nextAutoRound({ ...base, aborted: true })).toBe('stop');
    expect(nextAutoRound({ ...base, allFailed: true })).toBe('stop');
    expect(nextAutoRound({ mode: 'pipeline', rounds: 99, aborted: true, allFailed: false })).toBe(
      'stop',
    );
    expect(nextAutoRound({ mode: 'pipeline', rounds: 99, aborted: false, allFailed: true })).toBe(
      'stop',
    );
  });
});

describe('自动续轮提示词', () => {
  it('明说「没有新的用户发言」并带上轮次，避免退化成反问', () => {
    const note = autoRoundNote('debate', 3);
    expect(note).toContain('没有新的用户发言');
    expect(note).toContain('第 3 轮');
    expect(note).not.toContain('第 3/');
    expect(note).toContain('本轮无新增');
  });

  it('两档的续跑方向不同：辩论挑漏洞，反驳补证伪路径', () => {
    expect(autoRoundNote('debate', 2)).toContain('反例');
    expect(autoRoundNote('rebut', 2)).toContain('证伪路径');
  });

  it('深轮次也不写分母：没有上限可对照', () => {
    expect(autoRoundNote('debate', 999)).toContain('第 999 轮');
    expect(autoRoundNote('debate', 999)).not.toContain('/');
  });
});
