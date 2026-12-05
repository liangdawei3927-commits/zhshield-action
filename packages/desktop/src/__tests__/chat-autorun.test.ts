/**
 * 自动续跑策略的确定性用例。
 *
 * 这里锁的是「什么时候停」：任何一条判错，用户要么被偷偷烧掉十轮的钱，
 * 要么一场没收敛的辩论在第 2 轮被掐断。策略是纯函数，所以不碰 IPC / DB。
 */
import { describe, expect, it } from 'vitest';
import { autoRoundNote, nextAutoRound, type AutoRoundState } from '../agent-chat/chat-autorun';
import { CHAT_MAX_ROUNDS } from '../agent-chat/chat-session-mode';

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

  it('交流一轮即满，不自动续跑', () => {
    expect(nextAutoRound({ ...base, mode: 'exchange' })).toBe('stop');
  });

  it('辩论与反驳在硬顶之前继续', () => {
    expect(nextAutoRound(base)).toBe('continue');
    expect(nextAutoRound({ ...base, mode: 'rebut' })).toBe('continue');
    expect(nextAutoRound({ ...base, rounds: CHAT_MAX_ROUNDS - 1 })).toBe('continue');
  });

  it('到达硬顶 10 轮立即停（第 10 轮本身就是收束轮）', () => {
    expect(nextAutoRound({ ...base, rounds: CHAT_MAX_ROUNDS })).toBe('stop');
  });

  it('用户停止、或上一轮全员失败，都停', () => {
    expect(nextAutoRound({ ...base, aborted: true })).toBe('stop');
    expect(nextAutoRound({ ...base, allFailed: true })).toBe('stop');
  });
});

describe('自动续轮提示词', () => {
  it('明说「没有新的用户发言」并带上轮次，避免退化成反问', () => {
    const note = autoRoundNote('debate', 3);
    expect(note).toContain('没有新的用户发言');
    expect(note).toContain('第 3/');
    expect(note).toContain('本轮无新增');
  });

  it('两档的续跑方向不同：辩论挑漏洞，反驳补证伪路径', () => {
    expect(autoRoundNote('debate', 2)).toContain('反例');
    expect(autoRoundNote('rebut', 2)).toContain('证伪路径');
  });
});

describe('自动续跑：执行档与流水线都不受轮数限制', () => {
  it('超过 10 轮仍继续：任务是干完才算完，不是吵完才算完', () => {
    expect(nextAutoRound({ mode: 'execute', rounds: CHAT_MAX_ROUNDS + 1, aborted: false, allFailed: false })).toBe('continue');
  });

  it('也不设步数上限：跑得再久都不由策略层判停（用户 2026-12-06 决定）', () => {
    // 结束条件只剩：自报完成 / 验收通过 / 打转 / 用户停止 / 预算与墙钟
    for (const mode of ['execute', 'pipeline'] as const) {
      expect(nextAutoRound({ mode, rounds: 40, aborted: false, allFailed: false })).toBe('continue');
      expect(nextAutoRound({ mode, rounds: 400, aborted: false, allFailed: false })).toBe('continue');
    }
  });

  it('用户停止与全员失败仍然兜底：不设轮数上限不等于停不下来', () => {
    expect(nextAutoRound({ mode: 'execute', rounds: 99, aborted: true, allFailed: false })).toBe('stop');
    expect(nextAutoRound({ mode: 'pipeline', rounds: 99, aborted: false, allFailed: true })).toBe('stop');
  });
});

describe('自动续跑：手动解除上限后按新的上限收手', () => {
  const extended = CHAT_MAX_ROUNDS + 10;

  it('解除之后第 11 轮继续跑：否则「再续十轮」只对用户自己那一句生效', () => {
    expect(nextAutoRound({ ...base, rounds: CHAT_MAX_ROUNDS, cap: extended })).toBe('continue');
    expect(nextAutoRound({ ...base, rounds: extended - 1, cap: extended })).toBe('continue');
  });

  it('到新的上限才停', () => {
    expect(nextAutoRound({ ...base, rounds: extended, cap: extended })).toBe('stop');
  });

  it('缺省 cap 时行为与改动前一致（旧调用方逐字不变）', () => {
    expect(nextAutoRound({ ...base, rounds: CHAT_MAX_ROUNDS })).toBe('stop');
  });

  it('续轮提示词的分母也用有效上限：写「第 11/10 轮」等于告诉他续的没用', () => {
    expect(autoRoundNote('debate', 11, undefined, extended)).toContain(`第 11/${extended} 轮`);
    expect(autoRoundNote('debate', 11)).toContain(`第 11/${CHAT_MAX_ROUNDS} 轮`);
  });
});
