/**
 * `notice` 事件的消费：能力正常降级，不是故障。
 *
 * ## 为什么这条值得单独锁
 *
 * 它和 `error` 用的是同一条通道、同一个界面位置，最容易被后来的人
 * 「顺手合并」成一个字段。一旦合并，用户看到「它重开了新会话」会以为
 * 系统坏了，去查安装、查登录、查网络——全是白费力气，而真正的处置
 * 只是把关键背景再说一遍。
 *
 * 所以这里锁三件事：落到了 notice 而不是 error 上；不打断正在跑的轮次；
 * 可被用户关掉。
 */
import { describe, expect, it, vi } from 'vitest';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { ChatEventPayload } from '../agent-chat/chat-contract';

function sinkWith(over: Partial<EventSink> = {}): {
  sink: EventSink;
  notices: (string | null)[];
} {
  const notices: (string | null)[] = [];
  const sink: EventSink = {
    setStreaming: vi.fn(),
    setThinking: vi.fn(),
    appendMessage: vi.fn(),
    addCost: vi.fn(),
    addTokens: vi.fn(),
    setRunning: vi.fn(),
    setError: vi.fn(),
    setWriteLedger: vi.fn(),
    setRoundInfo: vi.fn(),
    setAgentStatus: vi.fn(),
    reloadSessions: vi.fn(),
    setNotice: (v) => notices.push(v),
    ...over,
  };
  return { sink, notices };
}

describe('notice 事件', () => {
  it('落到 notice，不进 error', () => {
    const { sink, notices } = sinkWith();
    applyChatEvent(
      { type: 'notice', level: 'info', message: '原会话已失效，已自动重开' } as ChatEventPayload,
      sink,
    );

    expect(notices).toEqual(['原会话已失效，已自动重开']);
    // 关键：它不该进错误条。进了就是「把正常降级画成故障」。
    expect(sink.setError).not.toHaveBeenCalled();
  });

  it('不打断正在跑的轮次', () => {
    const { sink } = sinkWith();
    applyChatEvent(
      { type: 'notice', level: 'info', message: '重开了一条新会话' } as ChatEventPayload,
      sink,
    );

    // 这是本条最重要的断言：notice 只是告知，这一轮还在正常跑。
    // 若像 error 那样收尾，正在输出的文字会被半路截断。
    expect(sink.setRunning).not.toHaveBeenCalled();
    expect(sink.setStreaming).not.toHaveBeenCalled();
    expect(sink.setAgentStatus).not.toHaveBeenCalled();
  });

  it('缺 message 时置空而不是留下 undefined', () => {
    const { sink, notices } = sinkWith();
    applyChatEvent({ type: 'notice' } as ChatEventPayload, sink);
    // 界面据此判断「要不要渲染这条」，undefined 会让 chat.notice 变成假值
    // 但类型上又不是 null，渲染层两种空值都要判，容易漏一半
    expect(notices).toEqual([null]);
  });
});
