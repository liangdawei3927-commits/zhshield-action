/**
 * 整场运行的起止事件（run-start / run-end）。
 *
 * ## 为什么不能拿 round-done 当结束
 *
 * `round-done` 每轮都发，而自动续跑在轮次之间几乎没有间隙。界面若在每轮
 * 收尾就把运行态清掉，暂停 / 收束按钮会在续跑的整段时间里消失 ——
 * 2026-12-07 现场：50+ 步仍在跑，输入框却显示「发送」，点发送被主进程回
 * 「上一轮还在进行，请稍候或先停止」，而「停止」正是那颗被藏起来的按钮。
 *
 * 所以这里锁三件事：run-start 置 true（确认交接等非用户发送的轮次也靠它）、
 * round-done 不清运行态、只有 run-end 置 false。
 */
import { describe, expect, it, vi } from 'vitest';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { ChatEventPayload } from '../agent-chat/chat-contract';

function sinkWith(): { sink: EventSink; runningCalls: boolean[] } {
  const runningCalls: boolean[] = [];
  const sink: EventSink = {
    setStreaming: vi.fn(),
    setThinking: vi.fn(),
    appendMessage: vi.fn(),
    addCost: vi.fn(),
    addTokens: vi.fn(),
    setRunning: (v) => runningCalls.push(v),
    setError: vi.fn(),
    setWriteLedger: vi.fn(),
    setRoundInfo: vi.fn(),
    setAgentStatus: vi.fn(),
    reloadSessions: vi.fn(),
    setNotice: vi.fn(),
  };
  return { sink, runningCalls };
}

describe('整场运行的起止事件', () => {
  it('run-start 把运行态置 true（确认交接等非用户发送的轮次也有停止入口）', () => {
    const { sink, runningCalls } = sinkWith();
    applyChatEvent({ type: 'run-start' } as ChatEventPayload, sink);
    expect(runningCalls).toEqual([true]);
  });

  it('round-done 只收本轮临时态，不清运行态', () => {
    const { sink, runningCalls } = sinkWith();
    applyChatEvent(
      { type: 'round-done', totalCostUsd: 0, totalTokens: 0 } as ChatEventPayload,
      sink,
    );
    // 关键：每轮收尾若清 running，自动续跑期间就再也点不到停止
    expect(runningCalls).toEqual([]);
    // 本轮的临时态照旧清掉：中止 / 没回话的不能留在闪烁态
    expect(sink.setThinking).toHaveBeenCalled();
    expect(sink.setStreaming).toHaveBeenCalled();
  });

  it('run-end 才把运行态置 false', () => {
    const { sink, runningCalls } = sinkWith();
    applyChatEvent({ type: 'run-end' } as ChatEventPayload, sink);
    expect(runningCalls).toEqual([false]);
  });
});
