/**
 * 群公告有没有真的到达「开轮参数」（`chat:send` → `runAutoDiscussion` 的真实落库链路）。
 *
 * ## 为什么这条必须端到端地测
 *
 * 2026-11-29 的事故就是这么漏过去的：`buildChatPrompt` 的公告段落写得再对，
 * 只要中间任何一层没往下传，界面上横幅照样显示、六个 Agent 照样说「没看到公告」。
 * 纯函数用例证明不了「主进程到底传了什么」—— 那正是断掉的那一段。
 *
 * 所以这里起一个**真实迁移过的内存库**，注册真实的 `chat:send` 处理器，
 * 把 `runRound` 换成桩来截获它收到的 `RoundOpts`：公告在里面就算接通。
 *
 * ## 还锁三件事
 *
 * 1. **每轮现读，不是建群快照**：群主改了公告，现存话题的下一轮就必须用新的；
 * 2. **自动续轮也带**：续轮由 `chat-autorounds` 里另两处 `runRound` 发起，
 *    只给首轮带上，等于第二轮开始又「看不见公告」—— 这是最容易漏的一处；
 * 3. **不绑群的临时会话不炸**：`group_id` 为 NULL 时公告为空串，不能抛错。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';

type Handler = (event: unknown, payload: unknown) => Promise<Record<string, unknown>>;

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  db: null as Database.Database | null,
  /** 每次 runRound 收到的开轮参数（顺序即第几轮） */
  rounds: [] as Array<{
    announcement?: string;
    round?: number;
    autoTurn?: boolean;
    mode?: string;
  }>,
  /** 推给渲染层的事件（目前只用于断言「开始修」把模式胶囊切到流水线） */
  events: [] as Array<{ type?: string; mode?: string }>,
  verdicts: [] as ({ hasNewEvidence: boolean; reason: string } | null)[],
  /** 每轮返回的摘要；用例可改它来控制「续不续轮」 */
  summary: () => ({
    costUsd: 0,
    tokens: 0,
    allFailed: false,
    messages: [] as unknown[],
    changedFiles: 0,
  }),
  home: '',
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => hoisted.handlers.set(channel, fn),
  },
  BrowserWindow: {
    fromWebContents: () => ({
      id: 1,
      isDestroyed: () => false,
      webContents: {
        send: (_channel: string, event: { type?: string; mode?: string }) =>
          hoisted.events.push(event),
      },
    }),
    getAllWindows: () => [],
  },
  app: { getPath: (k: string) => (k === 'temp' ? hoisted.home : join(hoisted.home, 'userData')) },
}));

vi.mock('../../electron/ipc-context', () => ({
  getDb: () => hoisted.db,
  whenDbReady: async () => {},
  requireDbReady: async () => hoisted.db,
}));

vi.mock('../../electron/agent-channels/registry', () => ({
  probeAll: async () => [],
  probeAllCached: async () => [],
  probeChannels: async () => [],
  probeChannel: async (provider: string) => ({ provider, label: provider, available: false }),
  getChannel: () => undefined,
  providerLabel: (p: string) => p,
  verifyCommand: () => null,
}));

// 判定队列：空队列返回 null（没有中立模型）。取消轮数上限后，交流档会
// 持续续跑，本文件只关心公告是否随每轮下发，故默认不发模式、只跑一轮；
// 唯一需要自动续轮的 debate 用例显式给两轮「无新增」收束。
vi.mock('../../electron/ipc/chat-judge', () => ({
  runVerdict: async () => hoisted.verdicts.shift() ?? null,
}));

vi.mock('../../electron/ipc/chat-round', () => ({
  runRound: async (opts: {
    announcement?: string;
    round?: number;
    autoTurn?: boolean;
    mode?: string;
  }) => {
    hoisted.rounds.push({
      announcement: opts.announcement,
      round: opts.round,
      autoTurn: opts.autoTurn,
      mode: opts.mode,
    });
    return hoisted.summary();
  },
}));

import { registerChatIpc } from '../../electron/ipc/chat';
import {
  createChatGroup,
  createChatSession,
  initDatabase,
  updateChatGroupMeta,
  upsertChatGroupMember,
} from '@zh/db';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-announcement-ipc-'));
  hoisted.home = dir;
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  hoisted.rounds.length = 0;
  hoisted.events.length = 0;
  hoisted.verdicts.length = 0;
  hoisted.summary = () => ({
    costUsd: 0,
    tokens: 0,
    allFailed: false,
    messages: [],
    changedFiles: 0,
  });
  hoisted.handlers.clear();
  registerChatIpc();
});

afterEach(() => {
  hoisted.db?.close();
  hoisted.db = null;
  rmSync(dir, { recursive: true, force: true });
});

/** 建一个带公告的群 + 它的会话 */
function seedGroup(groupId: string, announcement: string): string {
  const db = hoisted.db!;
  createChatGroup(db, { id: groupId, name: 'CEO助理', announcement });
  const sessionId = `chat_${groupId}`;
  createChatSession(db, { id: sessionId, groupId, title: '话题' });
  return sessionId;
}

/** 发一条用户发言并等主进程把整轮跑完（`chat:send` 不 await 整轮，故这里等一轮） */
async function send(sessionId: string, text = '大家好，具体看群公告'): Promise<void> {
  const handler = hoisted.handlers.get('chat:send')!;
  const before = hoisted.rounds.length;
  // 不带模式：本文件只验证「公告进开轮参数」，不需要自动续跑
  const res = await handler({}, { sessionId, text });
  expect(res.ok, `发送失败：${String(res.error)}`).toBe(true);
  // 整轮在 `void runAutoDiscussion(...)` 里跑；先等它真的开了新的一轮。
  for (let i = 0; i < 50 && hoisted.rounds.length === before; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  // runRound 被调用 ≠ 整轮已收尾：再让出一次事件循环，等 `.finally` 释放 running，
  // 否则下一条发送会被“上一轮还在进行”挡住（2026-12-05 全量回归实测）。
  await new Promise((r) => setTimeout(r, 10));
}

describe('群公告进入开轮参数', () => {
  it('公告随第一轮发出去（这就是「Agent 看不到公告」的断点）', async () => {
    const sessionId = seedGroup('g1', '本群只讨论技术方案，结论同步到文档');
    await send(sessionId);

    expect(hoisted.rounds).toHaveLength(1);
    expect(hoisted.rounds[0].announcement).toBe('本群只讨论技术方案，结论同步到文档');
  });

  it('群主改了公告，同一个话题的下一轮就用新公告（不是建会话时的快照）', async () => {
    const sessionId = seedGroup('g2', '本周只看性能');
    await send(sessionId, '第一条');
    updateChatGroupMeta(hoisted.db!, 'g2', { announcement: '本周只看安全' });
    await send(sessionId, '第二条');

    // 第一轮还可能是旧值（其实是新值，这里只关心第二轮），关键是第二轮必须新
    expect(hoisted.rounds[hoisted.rounds.length - 1].announcement).toBe('本周只看安全');
  });

  it('自动续轮也带公告（不是只有首轮带）', async () => {
    // debate 会持续续跑；给两轮「无新增」让它在收束轮后自然结束
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const sessionId = seedGroup('g3', '辩论要给出反例');
    const handler = hoisted.handlers.get('chat:send')!;
    const res = await handler({}, { sessionId, text: '开个辩论', mode: 'debate' });
    expect(res.ok).toBe(true);
    for (let i = 0; i < 100 && hoisted.rounds.length < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }

    expect(hoisted.rounds.length).toBeGreaterThanOrEqual(2);
    // 自动续轮那几轮的 autoTurn 为 true；它们同样必须拿到公告
    const auto = hoisted.rounds.filter((r) => r.autoTurn === true);
    expect(auto.length).toBeGreaterThan(0);
    for (const r of auto) expect(r.announcement).toBe('辩论要给出反例');
  });

  it('空公告照常发得出去，只是公告为空串（没写公告的群占绝大多数）', async () => {
    const sessionId = seedGroup('g4', '');
    await send(sessionId);
    expect(hoisted.rounds[0].announcement).toBe('');
  });

  it('不属于任何群的临时会话：不读公告也不报错', async () => {
    createChatSession(hoisted.db!, { id: 'solo', title: '临时' });
    await send('solo');
    expect(hoisted.rounds[0].announcement).toBe('');
  });
});

describe('开始修指令：从讨论档切到流水线', () => {
  it('用户说「开始修」时本轮按流水线跑，并把模式胶囊切到 pipeline', async () => {
    const db = hoisted.db!;
    createChatGroup(db, { id: 'g5', name: '核实群', announcement: '' });
    // 流水线只收有席位的成员：给一个执行者，否则开轮前就会报「没有可发言的人」
    upsertChatGroupMember(db, {
      groupId: 'g5',
      agentKey: 'claude',
      provider: 'claude',
      model: null,
      name: 'Claude',
      duty: '',
      systemPrompt: '',
      role: 'executor',
      sortOrder: 0,
    });
    createChatSession(db, { id: 'chat_g5', groupId: 'g5', title: '话题' });
    // 第一轮直接给 PASS，让流水线在开轮后收住，避免测试留下后台循环
    hoisted.summary = () => ({
      costUsd: 0,
      tokens: 0,
      allFailed: false,
      changedFiles: 1,
      messages: [
        {
          id: 'm1',
          kind: 'agent',
          agentKey: 'claude',
          name: 'Claude',
          content: 'VERDICT: PASS',
          failed: false,
          createdAt: Date.now(),
          attachments: [],
        },
      ],
    });

    const handler = hoisted.handlers.get('chat:send')!;
    const res = await handler({}, {
      sessionId: 'chat_g5',
      text: '开始修',
      mode: 'rebut',
      permission: 'auto',
      projectPath: dir,
    });
    expect(res.ok, `发送失败：${String(res.error)}`).toBe(true);
    for (let i = 0; i < 50 && hoisted.rounds.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // 关键：不是继续按「反驳」只找漏洞，而是真的开了一场流水线
    expect(hoisted.rounds[0].mode).toBe('pipeline');
    // 输入区的模式胶囊也要跟着换档，否则下一条消息会把档位带回去
    expect(
      hoisted.events.some((e) => e.type === 'mode-changed' && e.mode === 'pipeline'),
    ).toBe(true);
  });
});
