/**
 * 主进程自动改档的消费：输入区的模式 / 权限胶囊必须跟着变。
 *
 * ## 为什么单独锁这一条
 *
 * 顶部徽标读的是事件流里的实际模式，底部胶囊读的是渲染层本地偏好。
 * 两者曾经各自为政：主进程自己升到反驳 / 转流水线，事件只弹了一条提示，
 * 没有回写偏好 —— 用户看到的是「顶部写着流水线、底部还停在交流」，
 * 下一条消息带着旧档位发出去，刚开的自动流水线被悄悄降回讨论
 * （2026-12-08 现场：讨论已收敛、执行者已交接，但修复一行没做）。
 */
import { describe, expect, it, vi } from 'vitest';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { ChatEventPayload } from '../agent-chat/chat-contract';
import type { ChatSessionMode } from '../agent-chat/chat-session-mode';
import type { ChatPermission } from '../agent-chat/chat-core';

function sinkWith(): {
  sink: EventSink;
  modes: ChatSessionMode[];
  permissions: ChatPermission[];
  notices: (string | null)[];
} {
  const modes: ChatSessionMode[] = [];
  const permissions: ChatPermission[] = [];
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
    setMode: (m) => modes.push(m),
    setPermission: (p) => permissions.push(p),
  };
  return { sink, modes, permissions, notices };
}

describe('mode-changed：主进程自动改档', () => {
  it('讨论收敛转流水线：模式与权限一起同步，不弹提示条', () => {
    const { sink, modes, permissions, notices } = sinkWith();
    applyChatEvent(
      { type: 'mode-changed', mode: 'pipeline', permission: 'auto' } as ChatEventPayload,
      sink,
    );

    // 底部胶囊必须换成「流水线」：否则用户下一条消息会带着旧档位发出去
    expect(modes).toEqual(['pipeline']);
    // 权限胶囊同样要亮在自动档：主进程已经按自动档下发了
    expect(permissions).toEqual(['auto']);
    // 转流水线自己有一条 notice；这条事件只做状态同步，不叠第二句
    expect(notices).toEqual([]);
  });

  it('只改模式不动权限', () => {
    const { sink, modes, permissions } = sinkWith();
    applyChatEvent({ type: 'mode-changed', mode: 'rebut' } as ChatEventPayload, sink);

    expect(modes).toEqual(['rebut']);
    expect(permissions).toEqual([]);
  });

  it('缺 mode 的脏事件不写状态', () => {
    const { sink, modes, permissions } = sinkWith();
    applyChatEvent({ type: 'mode-changed' } as ChatEventPayload, sink);

    expect(modes).toEqual([]);
    expect(permissions).toEqual([]);
  });
});

describe('mode-escalated：辩论升反驳', () => {
  it('模式胶囊同步到 rebut，并保留被动提示', () => {
    const { sink, modes, notices } = sinkWith();
    applyChatEvent({ type: 'mode-escalated', mode: 'rebut' } as ChatEventPayload, sink);

    expect(modes).toEqual(['rebut']);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('已自动升级');
  });
});
