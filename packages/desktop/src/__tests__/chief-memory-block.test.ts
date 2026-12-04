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
    // 约束「判断时没有依据就说没有」——这是回测里唯一稳定的好行为，必须写进提示词
    expect(p).toContain('档案里没有依据');
    // 2026-12-04：这句必须限定在「做判断」的场合。原话没有限定，
    // 模型把它当成对所有提问的通用应答，用户问「现在该做什么」也回
    // 「档案里没有依据」，一句都聊不下去。
    expect(p).toContain('只约束「替他做判断」的场合');
    expect(p).toContain('不需要命中档案');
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
    // 直接验证 invokeChannel 的取值：跑一轮单成员。
    // 2026-12-02 起这两项归属到具体发言人（`staffAgentKey`），不再整轮广播 ——
    // 所以「workDir 生效」的前提是这位发言人**就是**参谋。
    await runRound({
      win: { id: 1, webContents: { send: () => {} } } as never,
      db: makeDb(),
      sessionId: 's1',
      projectPath: '/tmp/project',
      workDir: '/tmp/chief-of-staff',
      staffAgentKey: agent.key,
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

/**
 * 档案只发给参谋本人（2026-12-02 事故）。
 *
 * ## 为什么这条必须锁
 *
 * `workDir` / `memoryBlock` 原本是「本轮参数」，`runConcurrent` / `runSerial`
 * 都直接把它们传给**每一位** speaker。群聊侧从来不会有参谋，所以这个错误
 * 一直不显形；一旦有客座 Agent 被邀进参谋会话，它就会同时拿到参谋的档案
 * 内容和参谋的档案目录 —— 既越权读到档案，又被从项目源码上挪开。
 *
 * 现场观测：Claude 进参谋群那轮，答话里引用了只存在于档案里的判断。
 * 修复的判据是「同一位发言人只在自己是参谋时拿到这两项」，所以两条都要测：
 * 参谋拿得到（否则功能当场消失），别人拿不到（否则就是泄露）。
 */
describe('参谋参数按发言人下发，不整轮广播', () => {
  const chief: ChatAgent = {
    key: 'chief',
    name: '参谋',
    provider: 'deepseek',
    model: null,
    duty: '常驻参谋',
    systemPrompt: '你是参谋。',
    role: 'advisor',
    sessionId: null,
  };
  const guest: ChatAgent = { ...agent, key: 'claude', name: 'Claude', provider: 'claude' };

  async function runWith(speakers: ChatAgent[], serial: boolean): Promise<void> {
    hoisted.cwds.length = 0;
    hoisted.prompts.length = 0;
    const { runRound } = await import('../../electron/ipc/chat-round');
    await runRound({
      win: { id: 1, webContents: { send: () => {} } } as never,
      db: makeDb(),
      sessionId: 's1',
      projectPath: '/tmp/project',
      workDir: '/tmp/chief-of-staff',
      memoryBlock: '- 机密判断：不要外传',
      staffAgentKey: 'chief',
      speakers,
      history: [],
      userInput: '你好',
      signal: new AbortController().signal,
      emit: () => {},
      // 串行调度由模式决定：`debate` 才走 `runSerial`（见 chatModeSerial）
      mode: serial ? 'debate' : 'chat',
    } as never);
  }

  it('并发轮：客座 Agent 拿不到档案，也拿不到参谋的目录', async () => {
    await runWith([chief, guest], false);

    // speakers 顺序返回，故 cwds/prompts 按下标对应
    expect(hoisted.cwds[0]).toBe('/tmp/chief-of-staff');
    expect(hoisted.cwds[1]).toBe('/tmp/project');
    expect(hoisted.prompts[0]).toContain('机密判断');
    expect(hoisted.prompts[1]).not.toContain('机密判断');
    expect(hoisted.prompts[1]).not.toContain('档案开始');
  });

  it('串行轮：同样只给参谋', async () => {
    await runWith([chief, guest], true);

    expect(hoisted.cwds[0]).toBe('/tmp/chief-of-staff');
    expect(hoisted.cwds[1]).toBe('/tmp/project');
    expect(hoisted.prompts[0]).toContain('机密判断');
    expect(hoisted.prompts[1]).not.toContain('机密判断');
  });

  it('没有 staffAgentKey（群聊侧）：谁都不注入，行为与修复前一致', async () => {
    hoisted.cwds.length = 0;
    hoisted.prompts.length = 0;
    const { runRound } = await import('../../electron/ipc/chat-round');
    await runRound({
      win: { id: 1, webContents: { send: () => {} } } as never,
      db: makeDb(),
      sessionId: 's1',
      projectPath: '/tmp/project',
      workDir: '/tmp/chief-of-staff',
      memoryBlock: '- 机密判断：不要外传',
      speakers: [agent],
      history: [],
      userInput: '你好',
      signal: new AbortController().signal,
      emit: () => {},
      mode: 'chat',
    } as never);

    expect(hoisted.prompts[0]).not.toContain('机密判断');
  });
});
