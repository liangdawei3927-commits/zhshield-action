/**
 * 后台会话的事件隔离（2026-12-05 报障）。
 *
 * 现象：用户从技术部切到参谋，什么都没发，参谋视图里却冒出 Gemini/GLM
 * 正在说技术部那一轮的话。库里那两条消息的 session_id 属于技术部，参谋
 * 会话只有 chief —— 说明消息不属于当前会话，是**推送事件**画错了地方。
 *
 * 主进程按窗口广播，而一个窗口里可以切群，后台那一轮还在跑；所以每条
 * 事件必须带 sessionId，渲染层只把属于当前会话的那部分写进视图。
 * 后台会话的 `agent-done` / `round-done` 仍要刷新侧栏，否则列表停在旧摘要。
 */
import { describe, expect, it } from 'vitest';
import { eventViewScope } from '../agent-chat/chat-events';
import { withSessionId } from '../../electron/ipc/chat-events-type';
import type { ChatEventPayload } from '../agent-chat/chat-contract';

const STAFF = 'chat_staff';
const DEPT = 'chat_dept';

describe('后台会话的事件隔离', () => {
  it('本会话的发言写进当前视图', () => {
    expect(eventViewScope({ type: 'agent-delta', sessionId: STAFF }, STAFF)).toBe('apply');
  });

  it('别的群正在说的话绝不写进参谋视图（本次报障的回归）', () => {
    expect(
      eventViewScope(
        { type: 'agent-delta', agentKey: 'gemini', text: '我读的不是检测数据', sessionId: DEPT },
        STAFF,
      ),
    ).toBe('ignore');
  });

  it('别的群说完只刷新侧栏，不写进当前视图', () => {
    expect(eventViewScope({ type: 'agent-done', sessionId: DEPT }, STAFF)).toBe('refresh-sessions');
    expect(eventViewScope({ type: 'round-done', sessionId: DEPT }, STAFF)).toBe('refresh-sessions');
  });

  it('没有打开的会话时，任何事件都不写视图', () => {
    expect(eventViewScope({ type: 'agent-delta', sessionId: STAFF }, null)).toBe('ignore');
    expect(eventViewScope({ type: 'agent-done', sessionId: STAFF }, null)).toBe('refresh-sessions');
  });

  it('缺 sessionId 的事件不写视图：宁可丢，也不能画错群', () => {
    expect(eventViewScope({ type: 'agent-delta' } as ChatEventPayload, STAFF)).toBe('ignore');
  });
});

describe('事件打标', () => {
  it('原样保留事件体并加上所属会话', () => {
    const event = {
      type: 'agent-start' as const,
      agentKey: 'gemini',
      name: 'Gemini',
      provider: 'gemini',
      providerLabel: 'Gemini',
    };
    const scoped = withSessionId(event, DEPT);
    expect(scoped.sessionId).toBe(DEPT);
    expect(scoped.agentKey).toBe('gemini');
  });

  it('不改动原事件对象', () => {
    const event = {
      type: 'agent-start' as const,
      agentKey: 'glm',
      name: 'GLM',
      provider: 'glm',
      providerLabel: 'GLM',
    };
    withSessionId(event, DEPT);
    expect('sessionId' in event).toBe(false);
  });
});
