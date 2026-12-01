/**
 * 公告有没有真的拼进**发给 CLI 的那段提示词**（`runRound` → 通道 `run()`）。
 *
 * ## 为什么还要这一层
 *
 * 光测 `buildChatPrompt`（公告段落对不对）与 `chat:send`（公告有没有被读出来）
 * 仍然不够：中间还有 `makePromptBuilder` 这一跳，它逐个字段往
 * `buildChatPrompt` 里搬参数 —— **漏搬一个字段不会有任何编译错误**，
 * 而表现正好就是「公告在库里、在界面上、在开轮参数里，但没进提示词」。
 *
 * 所以这里把通道换成桩，直接看 `run({ prompt })` 收到的字符串。
 */
import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** 通道每收到一次调用就记一次提示词 */
  prompts: [] as string[],
}));

vi.mock('../../electron/agent-channels/registry', () => ({
  getChannel: () => ({
    run: async (opts: { prompt: string }) => {
      hoisted.prompts.push(opts.prompt);
      return { ok: true, text: '收到', sessionId: 'sid-1', costUsd: 0 };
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
    agent_session_id: 'sid-1',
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

const agent: ChatAgent = {
  key: 'claude',
  name: 'Claude',
  provider: 'claude',
  model: null,
  duty: '',
  systemPrompt: '你是Claude',
  sessionId: null,
};

/** 一轮讨论的最小入参：只讨论档（不触盘、不查 git） */
function optsOf(announcement?: string): RoundOpts {
  return {
    win: { isDestroyed: () => false, webContents: { send: () => {} } } as never,
    db: {} as never,
    sessionId: 'chat_1',
    projectPath: null,
    speakers: [agent],
    history: [],
    userInput: '大家好，具体看群公告',
    permission: 'discuss',
    signal: new AbortController().signal,
    emit: () => {},
    announcement,
  };
}

describe('发给 CLI 的提示词里有没有公告', () => {
  it('公告出现在通道收到的 prompt 里', async () => {
    hoisted.prompts.length = 0;
    await runRound(optsOf('本群只讨论技术方案，结论同步到文档'));

    expect(hoisted.prompts).toHaveLength(1);
    expect(hoisted.prompts[0]).toContain('【群公告】');
    expect(hoisted.prompts[0]).toContain('结论同步到文档');
  });

  it('没有公告时不出现公告段', async () => {
    hoisted.prompts.length = 0;
    await runRound(optsOf(undefined));

    expect(hoisted.prompts[0]).not.toContain('【群公告】');
  });
});
