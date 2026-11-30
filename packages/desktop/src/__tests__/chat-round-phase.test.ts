/**
 * `round-phase` 事件的消费：栏头「第 N/10 轮」指示的数据来源。
 *
 * 自动续跑时用户没有输入，唯一能证明「它还在自己跑」的就是这条事件。
 * 断言两件事：字段落到 store 上正确；IPC 缺字段时不产生 NaN / undefined。
 */
import { describe, expect, it, vi } from 'vitest';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { ChatEventPayload, RoundInfo } from '../agent-chat/chat-contract';
import { CHAT_MAX_ROUNDS } from '../agent-chat/chat-session-mode';

function sinkWith(over: Partial<EventSink> = {}): { sink: EventSink; rounds: RoundInfo[] } {
  const rounds: RoundInfo[] = [];
  const sink: EventSink = {
    setStreaming: vi.fn(),
    setThinking: vi.fn(),
    appendMessage: vi.fn(),
    addCost: vi.fn(),
    addTokens: vi.fn(),
    setRunning: vi.fn(),
    setError: vi.fn(),
    setWriteLedger: vi.fn(),
    setRoundInfo: (v) => {
      if (v) rounds.push(v);
    },
    setAgentStatus: vi.fn(),
    reloadSessions: vi.fn(),
    ...over,
  };
  return { sink, rounds };
}

describe('round-phase 事件', () => {
  it('轮次、硬顶、阶段、模式原样落到 store', () => {
    const { sink, rounds } = sinkWith();
    const e: ChatEventPayload = { type: 'round-phase', round: 6, cap: 10, phase: 'overdue', mode: 'debate' };
    applyChatEvent(e, sink);
    expect(rounds).toEqual([{ round: 6, cap: 10, phase: 'overdue', mode: 'debate' }]);
  });

  it('字段缺失时兜底为 1 轮 / 交流 / 正常，不把 NaN 写进界面', () => {
    const { sink, rounds } = sinkWith();
    applyChatEvent({ type: 'round-phase' }, sink);
    expect(rounds).toEqual([{ round: 1, cap: CHAT_MAX_ROUNDS, phase: 'normal', mode: 'exchange' }]);
  });
});
