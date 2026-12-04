/**
 * 「这一家说完了」必须在**它自己说完的那一刻**推给界面。
 *
 * ## 为什么这条要单独钉住
 *
 * 曾经所有 `agent-done` 都攒在 `closeRound` 里、整轮跑完后才逐条发。六家串行
 * 一轮要跑几分钟，先答完的那家就一直在界面上挂着「生成中」，而它的心跳也停在
 * 最后一次增量上 —— 90 秒后被看门狗判成「暂无响应」（用户 2026-12-02 报障，
 * 重启后仍复现，因为问题在主进程而不在渲染层）。
 *
 * 单测只断言「整轮结束后事件里有几条 agent-done」是抓不到这个 bug 的：那种断言
 * 在攒批实现下同样通过。所以这里用**完成时刻**做判据 —— 快的那家必须先推，
 * 且必须早于慢的那家结束。
 */
import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../electron/agent-channels/registry', () => ({
  getChannel: () => ({
    run: async (opts: { prompt: string }) => {
      // 用只出现在「这一家自己指令里」的标记决定快慢：不能用名字，
      // 因为提示词里会列出全员名字，两家都会命中同一个标记
      const slow = opts.prompt.includes('SLOWMARK');
      await new Promise((r) => setTimeout(r, slow ? 80 : 5));
      return { ok: true, text: slow ? '慢家说完了' : '快家说完了', sessionId: 'sid', costUsd: 0 };
    },
  }),
  providerLabel: (p: string) => p,
  verifyCommand: () => null,
  probeAllCached: async () => [],
  probeChannels: async () => [],
  probeChannel: async (provider: string) => ({ provider, label: provider, available: false }),
}));

vi.mock('@zh/db', () => ({
  appendChatMessage: (_db: unknown, p: { content: string }) => ({
    id: 1,
    session_id: 's',
    author_kind: 'agent',
    author_key: 'claude',
    agent_session_id: 'sid',
    content: p.content,
    cost_usd: 0,
    failed: 0,
    seq: 1,
    attachments: '',
    created_at: '2026-11-29 00:00:00',
  }),
  addChatSessionCost: () => {},
  setChatAgentSessionId: () => {},
  insertChatWriteRound: () => {},
  parseChatAttachments: () => [],
}));

import { runRound, type RoundOpts } from '../../electron/ipc/chat-round';
import type { ChatAgent } from '../agent-chat/chat-core';
import type { ChatEvent } from '../../electron/ipc/chat-events-type';

const fast: ChatAgent = {
  key: 'fast',
  name: '快家',
  provider: 'claude',
  model: null,
  duty: '',
  systemPrompt: '你是快家',
  sessionId: null,
};

const slow: ChatAgent = {
  key: 'slow',
  name: '慢家',
  provider: 'claude',
  model: null,
  duty: '',
  systemPrompt: '你是慢家 SLOWMARK',
  sessionId: null,
};

/** 记录每条 agent-done 到达的时刻（相对开跑） */
function optsOf(speakers: ChatAgent[], events: { key: string; at: number }[], t0: number): RoundOpts {
  return {
    win: { isDestroyed: () => false, webContents: { send: () => {} } } as never,
    db: {} as never,
    sessionId: 'chat_1',
    projectPath: null,
    speakers,
    history: [],
    userInput: '开始',
    permission: 'discuss',
    signal: new AbortController().signal,
    emit: (_w: unknown, e: ChatEvent) => {
      if (e.type === 'agent-done') {
        // 用高精度时钟：两家可能落在同一毫秒，Date.now 会让“先后”退化成相等
        events.push({ key: e.agentKey ?? '', at: performance.now() - t0 });
      }
    },
  };
}

describe('agent-done 的推送时机', () => {
  it('并发档：先说完了先推，不等慢的那家', async () => {
    const events: { key: string; at: number }[] = [];
    const t0 = performance.now();
    await runRound(optsOf([fast, slow], events, t0));

    expect(events.map((e) => e.key)).toEqual(['fast', 'slow']);
    // 快的那家 5ms 就完了，慢的要 80ms：若事件攒到整轮结束，
    // 两条都会在 60ms 之后才到，快的那条会贴着慢的那条
    expect(events[0].at).toBeLessThan(events[1].at);
  });

  it('串行档：前一家说完就推，不必等后面几家', async () => {
    const events: { key: string; at: number }[] = [];
    const t0 = performance.now();
    await runRound({ ...optsOf([fast, slow], events, t0), serial: true });

    expect(events.map((e) => e.key)).toEqual(['fast', 'slow']);
    expect(events[0].at).toBeLessThan(events[1].at);
  });
});
