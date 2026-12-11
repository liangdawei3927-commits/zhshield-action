/**
 * agent-done → 讨论三态接线（M1 第 2 刀）。
 *
 * ## 这条测什么
 *
 * 第一刀的纯函数是「孤岛」；这一刀把解析 + reducer 接到**真实事件** `agent-done` 上。
 * 本测直接喂 `applyChatEvent`，断言：立论记未校验、定向攻击转待判定、附和不动、
 * 普通发言不产生主张；并断言**没有 setDiscussion 的旧 sink 不会崩**（老路径零影响）。
 *
 * 它同时锁住 §八 核对项 4/7 的结论：解析发生在 `agent-done`（全文 + 库 id 已在手），
 * 用的 key 就是气泡那个 id，ATTACK target 与用户看得到的消息一致。
 */
import { describe, expect, it, vi } from 'vitest';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { DiscussionState } from '../agent-chat/discussion-contract';
import { EMPTY_DISCUSSION_STATE } from '../agent-chat/discussion-state';
import type { ChatEventPayload } from '../agent-chat/chat-contract';

/** 一套「只关心三态」的最小 sink：其余 setter 全用 vi.fn 占位 */
function baseSink() {
  return {
    setStreaming: vi.fn(),
    setThinking: vi.fn(),
    appendMessage: vi.fn(),
    addCost: vi.fn(),
    addTokens: vi.fn(),
    setRunning: vi.fn(),
    setError: vi.fn(),
    reloadSessions: vi.fn(),
    setWriteLedger: vi.fn(),
    setRoundInfo: vi.fn(),
    setToolProgress: vi.fn(),
    setTodos: vi.fn(),
    setHandoff: vi.fn(),
    setProfileProposal: vi.fn(),
    setOrder: vi.fn(),
    setAgentStatus: vi.fn(),
    setNotice: vi.fn(),
  };
}

/** 带一个真会累积状态的 setDiscussion */
function makeSink() {
  let state: DiscussionState = EMPTY_DISCUSSION_STATE;
  const setDiscussion = vi.fn((fn: (p: DiscussionState) => DiscussionState) => {
    state = fn(state);
  });
  const sink = { ...baseSink(), setDiscussion } satisfies EventSink;
  return { sink, state: () => state };
}

const done = (over: Partial<ChatEventPayload>): ChatEventPayload => ({
  type: 'agent-done',
  ...over,
});

describe('agent-done → 讨论三态接线', () => {
  it('立论：记一条未校验主张，speaker 取显示名', () => {
    const { sink, state } = makeSink();
    applyChatEvent(
      done({ agentKey: 'a', name: '甲', messageId: 'm1', text: '结论如下 [[CLAIM]] 加缓存能降延迟' }),
      sink,
    );
    const s = state();
    expect(s.claims).toHaveLength(1);
    expect(s.claims[0]?.messageId).toBe('m1');
    expect(s.claims[0]?.state).toBe('unchecked');
    expect(s.claims[0]?.speaker).toBe('甲');
    expect(s.claims[0]?.text).toContain('加缓存');
  });

  it('另一条定向攻击：把它转成待判定并记攻击者', () => {
    const { sink, state } = makeSink();
    applyChatEvent(done({ agentKey: 'a', name: '甲', messageId: 'm1', text: '[[CLAIM]] 加缓存' }), sink);
    applyChatEvent(
      done({ agentKey: 'b', name: '乙', messageId: 'm2', text: '[[ATTACK target=m1]] 一致性会脏' }),
      sink,
    );
    const s = state();
    expect(s.claims[0]?.state).toBe('challenged');
    expect(s.claims[0]?.attackedBy).toEqual(['乙']);
  });

  it('附和：不改状态', () => {
    const { sink, state } = makeSink();
    applyChatEvent(done({ name: '甲', messageId: 'm1', text: '[[CLAIM]] x' }), sink);
    applyChatEvent(done({ name: '丙', messageId: 'm3', text: '[[ECHO]] 同意' }), sink);
    const s = state();
    expect(s.claims).toHaveLength(1);
    expect(s.claims[0]?.state).toBe('unchecked');
  });

  it('普通发言（无机器块）：不产生主张', () => {
    const { sink, state } = makeSink();
    applyChatEvent(done({ name: '甲', messageId: 'm1', text: '就是一段普通的话' }), sink);
    expect(state().claims).toHaveLength(0);
  });

  it('没有 setDiscussion 的 sink：接线跳过，不抛错（老路径零影响）', () => {
    const sink = { ...baseSink() } satisfies EventSink;
    expect(() =>
      applyChatEvent(done({ agentKey: 'a', name: '甲', messageId: 'm1', text: '[[CLAIM]] x' }), sink),
    ).not.toThrow();
  });
});
