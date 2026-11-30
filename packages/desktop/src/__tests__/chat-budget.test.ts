/**
 * 预算与墙钟硬限的确定性用例。
 *
 * 判定是纯函数，不碰 IPC / DB：这里锁的是「什么时候算超限」；
 * 循环真的据此停由 `chat-autorounds-loop.test.ts` 验证。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHAT_BUDGET,
  budgetBreaches,
  budgetNote,
  type ChatBudgetLimits,
} from '../agent-chat/chat-budget';

const limits: ChatBudgetLimits = { maxCostUsd: 5, maxWallClockMs: 30 * 60_000 };

describe('硬限判定', () => {
  it('未达到任何上限时返回空数组', () => {
    expect(budgetBreaches({ spentUsd: 4.99, elapsedMs: 29 * 60_000 }, limits)).toEqual([]);
  });

  it('费用达到上限即触发（等于也算）', () => {
    expect(budgetBreaches({ spentUsd: 5, elapsedMs: 0 }, limits)).toEqual(['budget']);
  });

  it('墙钟达到上限即触发（等于也算）', () => {
    expect(budgetBreaches({ spentUsd: 0, elapsedMs: 30 * 60_000 }, limits)).toEqual([
      'wall-clock',
    ]);
  });

  it('两者同时超过时都返回，顺序稳定', () => {
    expect(budgetBreaches({ spentUsd: 6, elapsedMs: 31 * 60_000 }, limits)).toEqual([
      'budget',
      'wall-clock',
    ]);
  });

  it('默认上限是保守值（5 美元 / 30 分钟）', () => {
    expect(DEFAULT_CHAT_BUDGET).toEqual({ maxCostUsd: 5, maxWallClockMs: 30 * 60_000 });
  });
});

describe('硬限说明', () => {
  it('费用原因带金额，墙钟原因带分钟，并说明不补收束轮', () => {
    const note = budgetNote(['budget', 'wall-clock'], limits);
    expect(note).toContain('$5');
    expect(note).toContain('30 分钟');
    expect(note).toContain('收束轮');
  });

  it('只触发一项时只说明这一项', () => {
    expect(budgetNote(['budget'], limits)).not.toContain('分钟');
  });
});
