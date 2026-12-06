/**
 * 事件 → 五态的真实迁移（13 号稿 2.2）。
 *
 * 状态机本身测清楚还不够：只要有一条事件没接上，「状态由事件驱动」就退化成
 * 「界面自己猜」——而那正是需求稿零、原则 1 明确禁止的。所以这里只跑
 * `applyChatEvent`，看状态表最后变成什么。
 */
import { describe, expect, it, vi } from 'vitest';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { ChatEventPayload } from '../agent-chat/chat-contract';
import type { AgentStatusMap } from '../agent-chat/agent-status';
import { AGENT_STALL_MS, demoteStalled, initialAgentStatus } from '../agent-chat/agent-status';

function harness(): {
  sink: EventSink;
  status: () => AgentStatusMap;
  fire: (e: ChatEventPayload) => void;
  order: () => unknown;
  notice: () => unknown;
} {
  let map: AgentStatusMap = initialAgentStatus([
    {
      key: 'claude',
      name: 'Claude',
      provider: 'claude',
      duty: '',
      systemPrompt: '',
      sessionId: null,
    },
  ]);
  let orderState: unknown = null;
  let noticeState: unknown = null;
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
    setToolProgress: vi.fn(),
    setTodos: vi.fn(),
    setHandoff: vi.fn(),
    setProfileProposal: vi.fn(),
    setOrder: (v) => {
      orderState = v;
    },
    setNotice: (v) => {
      noticeState = v;
    },
    setAgentStatus: (fn) => {
      map = fn(map);
    },
    reloadSessions: vi.fn(),
  };
  return {
    sink,
    status: () => map,
    fire: (e) => applyChatEvent(e, sink),
    order: () => orderState,
    notice: () => noticeState,
  };
}

describe('事件驱动的五态迁移', () => {
  it('agent-start → working（起点是请求已受理，不是点发送）', () => {
    const h = harness();
    h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
    expect(h.status().claude?.state).toBe('working');
  });

  it('agent-done 成功 → done，失败 → failed', () => {
    const h = harness();
    h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
    h.fire({ type: 'agent-done', agentKey: 'claude', name: 'Claude', text: '好了' });
    expect(h.status().claude?.state).toBe('done');

    const f = harness();
    f.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
    f.fire({ type: 'agent-done', agentKey: 'claude', name: 'Claude', text: '', failed: true });
    expect(f.status().claude?.state).toBe('failed');
  });

  it('round-phase 开启新一轮时把上一个 done 清掉（按轮重置）', () => {
    const h = harness();
    h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
    h.fire({ type: 'agent-done', agentKey: 'claude', name: 'Claude', text: '好了' });
    expect(h.status().claude?.state).toBe('done');
    h.fire({ type: 'round-phase', round: 2, cap: 10, phase: 'normal', mode: 'debate' });
    expect(h.status().claude?.state).toBe('idle');
  });

  it('round-done 把还停在 working 的退回 idle（中止不留闪烁）', () => {
    const h = harness();
    h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
    h.fire({ type: 'round-done', totalCostUsd: 0, totalTokens: 0 });
    expect(h.status().claude?.state).toBe('idle');
  });

  it('agent-delta 刷新停滞计时：流式输出不会到 90 秒就被误判 stalled', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const h = harness();
      h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
      // 距开跑已 85 秒，但流一直在推：最后一次增量就在 5 秒前
      vi.setSystemTime(AGENT_STALL_MS - 5_000);
      h.fire({ type: 'agent-delta', agentKey: 'claude', name: 'Claude', text: '仍在输出' });
      vi.setSystemTime(AGENT_STALL_MS + 5_000);
      expect(demoteStalled(h.status(), Date.now()).claude?.state).toBe('working');
    } finally {
      vi.useRealTimers();
    }
  });

  it('tool-progress / todo-list 同样是活动心跳：执行档长时间不吐正文也不误判', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const h = harness();
      h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
      vi.setSystemTime(AGENT_STALL_MS - 5_000);
      h.fire({
        type: 'tool-progress',
        agentKey: 'claude',
        name: 'Claude',
        kind: 'read',
        detail: 'src/a.ts',
      });
      vi.setSystemTime(AGENT_STALL_MS + 5_000);
      expect(demoteStalled(h.status(), Date.now()).claude?.state).toBe('working');
    } finally {
      vi.useRealTimers();
    }
  });

  it('整体 error：全员回 idle，不把中止算成某一家的失败', () => {
    const h = harness();
    h.fire({ type: 'agent-start', agentKey: 'claude', name: 'Claude' });
    h.fire({ type: 'error', message: '已停止' });
    expect(h.status().claude?.state).toBe('idle');
  });

  /**
   * S3-2：拟令与过程提示走 `setOrder` / `setNotice` 两个独立槽位。
   *
   * 漏接的症状不是报错，而是「参谋明明拟了令、界面上什么都没有」——
   * 26 号稿 S3-3 的横幅签发链正是连着这条事件。这里锁的是分发本身。
   */
  it('staff-order → setOrder（拟令进独立槽位，不动其它状态）', () => {
    const h = harness();
    h.fire({
      type: 'staff-order',
      order: { messageId: 'm1', instruction: '跑全量回归', acceptance: '全部通过' },
    });
    expect(h.order()).toEqual({
      messageId: 'm1',
      instruction: '跑全量回归',
      acceptance: '全部通过',
    });
    // 拟令不是暂停点：不碰 running / 状态
    expect(h.status().claude?.state).toBe('idle');
  });

  it('notice → setNotice（降级提示不打断运行态）', () => {
    const h = harness();
    h.fire({ type: 'notice', level: 'info', message: '参谋重开了新会话' });
    expect(h.notice()).toBe('参谋重开了新会话');
    expect(h.status().claude?.state).toBe('idle');
  });
});

describe('agent-done 气泡的 id（撤回连带删除的前提）', () => {
  /**
   * 用户撤回自己那一轮时，主进程按库里的行 id 回传 `deletedIds`，渲染层
   * 按它摘气泡。气泡若是自造的 `live_*` 临时 id，永远对不上 —— 用户的话
   * 删了、Agent 的回复留在屏上，刷新一次才消失（2026-12-06 截图现场）。
   */
  it('事件带 messageId 时，气泡用库里的真实 id', () => {
    const h = harness();
    h.fire({ type: 'agent-done', agentKey: 'claude', name: 'Claude', text: '好了', messageId: '856' });
    expect(h.sink.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id: '856' }));
  });

  it('主进程没带 messageId（升级当口灰区）时退回临时 id，至少不丢气泡', () => {
    const h = harness();
    h.fire({ type: 'agent-done', agentKey: 'claude', name: 'Claude', text: '好了' });
    const appended = vi.mocked(h.sink.appendMessage).mock.calls[0][0];
    expect(appended.id.startsWith('live_')).toBe(true);
  });
});
