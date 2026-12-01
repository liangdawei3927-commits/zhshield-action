/**
 * 档案注入（`memoryBlock`）与参谋的工作目录覆盖（17 号稿 §C.9 T4 / T5）。
 *
 * ## 为什么这两条必须单独测
 *
 * T5「空串时提示词逐字不变」：`memoryBlock` 是新增字段，加一个空段落**不会有
 * 任何编译错误**，但会让全部七家现有的提示词集体漂移，而且症状是「模型说话
 * 风格变了」——没人会想到是一个空字符串造成的。
 *
 * T4「workDir 优先于 projectPath」：漏透传的后果不是报错，而是参谋**能读到
 * 全部项目源码**，且它自己都不知道这是越界。这是整套分离里最贵的失效。
 */
import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  prompts: [] as string[],
  cwds: [] as (string | undefined)[],
}));

vi.mock('../../electron/agent-channels/registry', () => ({
  getChannel: () => ({
    run: async (opts: { prompt: string; cwd?: string }) => {
      hoisted.prompts.push(opts.prompt);
      hoisted.cwds.push(opts.cwd);
      return { ok: true, text: '收到', sessionId: 'sid-1', costUsd: 0 };
    },
  }),
  // `runRound` 还要用它拼「群里有谁」，漏了这个导出整条路径都跑不起来
  providerLabel: (p: string) => p,
}));

import { buildChatPrompt } from '../agent-chat/chat-core';
import type { ChatAgent, ChatMessage } from '../agent-chat/chat-types';

const agent: ChatAgent = {
  key: 'deepseek',
  name: 'DeepSeek',
  provider: 'deepseek',
  model: null,
  duty: '推理',
  systemPrompt: '你是一个专家。',
  role: 'advisor',
  sessionId: null,
};

const base = {
  agent,
  history: [] as readonly ChatMessage[],
  roundSoFar: [] as readonly ChatMessage[],
  userInput: '这个方案行不行',
  firstTime: true,
  mode: 'chat' as const,
};

describe('memoryBlock（17 号稿 §C.5）', () => {
  it('缺省时提示词不含任何档案标记', () => {
    const p = buildChatPrompt(base);
    expect(p).not.toContain('档案开始');
    expect(p).not.toContain('你的档案');
  });

  it('空串与缺省逐字相等（T5：存量提示词不得漂移）', () => {
    const without = buildChatPrompt(base);
    const empty = buildChatPrompt({ ...base, memoryBlock: '' });
    const blank = buildChatPrompt({ ...base, memoryBlock: '   \n\t ' });
    expect(empty).toBe(without);
    expect(blank).toBe(without);
  });

  it('有内容时插在角色段之前，并带成对边界', () => {
    const p = buildChatPrompt({ ...base, memoryBlock: '- 11-09 门禁不兼巡检' });
    expect(p).toContain('<<<档案开始>>>');
    expect(p).toContain('- 11-09 门禁不兼巡检');
    expect(p).toContain('<<<档案结束>>>');
    // 「先给档案、再给人格」：档案必须在 systemPrompt 之前出现
    expect(p.indexOf('档案开始')).toBeLessThan(p.indexOf('你是一个专家。'));
  });

  it('明确告诉模型档案是历史而非当下指令', () => {
    const p = buildChatPrompt({ ...base, memoryBlock: '- 某条判断' });
    expect(p).toContain('历史记录');
    expect(p).toContain('以他本轮为准');
    // 约束「没有依据就说没有」——这是回测里唯一稳定的好行为，必须写进提示词
    expect(p).toContain('档案里没有依据');
  });

  it('要求按来源分级，回溯条不得说成「你说过」（P0-2）', () => {
    const p = buildChatPrompt({ ...base, memoryBlock: '- 某条判断 【回溯】' });
    // 两种标记的含义必须都写进提示词，否则标记只是装饰
    expect(p).toContain('【亲口】');
    expect(p).toContain('【回溯】');
    // 「亲口」可直接引用，「回溯」不得冒充用户原话——这是 12-01 那次
    // 「引着假出处自信地答反」的直接对策
    expect(p).toContain('不得说成「你说过」');
    expect(p).toContain('以当场为准');
  });

  it('首次发言与非首次发言两条分支都注入', () => {
    const first = buildChatPrompt({ ...base, memoryBlock: '- 甲' });
    const later = buildChatPrompt({ ...base, firstTime: false, memoryBlock: '- 甲' });
    expect(first).toContain('- 甲');
    expect(later).toContain('- 甲');
  });
});

describe('workDir 覆盖 cwd（17 号稿 §C.4 / T4）', () => {
  it('workDir 有值时通道收到它，而不是 projectPath', async () => {
    hoisted.cwds.length = 0;
    const { runRound } = await import('../../electron/ipc/chat-round');
    // 直接验证 invokeChannel 的取值：跑一轮单成员
    await runRound({
      win: { id: 1, webContents: { send: () => {} } } as never,
      db: makeDb(),
      sessionId: 's1',
      projectPath: '/tmp/project',
      workDir: '/tmp/chief-of-staff',
      speakers: [agent],
      history: [],
      userInput: '你好',
      signal: new AbortController().signal,
      emit: () => {},
      mode: 'chat',
    } as never);
    expect(hoisted.cwds[0]).toBe('/tmp/chief-of-staff');
  });

  it('workDir 缺省时回落到 projectPath（锁死旧行为）', async () => {
    hoisted.cwds.length = 0;
    const { runRound } = await import('../../electron/ipc/chat-round');
    await runRound({
      win: { id: 1, webContents: { send: () => {} } } as never,
      db: makeDb(),
      sessionId: 's1',
      projectPath: '/tmp/project',
      speakers: [agent],
      history: [],
      userInput: '你好',
      signal: new AbortController().signal,
      emit: () => {},
      mode: 'chat',
    } as never);
    expect(hoisted.cwds[0]).toBe('/tmp/project');
  });
});

/** 最小可用的 db 桩：`runRound` 只用到 append / 读 agent 会话 id 这几条 */
function makeDb() {
  const row = {
    id: 1,
    session_id: 's1',
    author_kind: 'agent',
    author_key: 'deepseek',
    agent_session_id: 'sid-1',
    content: '收到',
    cost_usd: 0,
    failed: 0,
    seq: 1,
    attachments: '[]',
    created_at: '2026-12-01T00:00:00Z',
  };
  return {
    prepare: () => ({
      // `appendChatMessage` 要读 `lastInsertRowid`，`get` 要能取回刚写的行
      run: () => ({ lastInsertRowid: 1, changes: 1 }),
      get: () => row,
      all: () => [row],
    }),
  } as never;
}
