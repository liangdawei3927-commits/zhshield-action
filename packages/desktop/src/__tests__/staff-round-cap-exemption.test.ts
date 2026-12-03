/**
 * 参谋会话不吃「讨论轮次硬顶」（2026-12-03 用户报障的回归）。
 *
 * ## 报障现场
 *
 * 用户在参谋里聊到第 10 句被拦住，点过一次「再续 10 轮」，到第 16 句时
 * 库里 `round_seq = 16`、`round_cap_extra = 10`（有效上限 20），而现存用户
 * 发言只有 6 条 —— 撤回/删除消息不退轮次，这个计数器是**终身累计**的。
 * 参谋群不可删、一个群 = 一个会话，「新开话题另起一段」这条出路对它不存在。
 *
 * ## 为什么必须端到端测
 *
 * 纯函数用例只能证明「传了 staff=true 就不拦」。真正会断的是**判据有没有
 * 从会话推到拦截点**：`prepareSend` 拿的是 `payload`，而参谋身份存在
 * `chat_session.group_id → chat_group.kind` 里，中间任何一层没查库，
 * 拦截就照旧按 10 轮生效，而纯函数测试一点也看不出来。
 *
 * 所以这里起真实迁移过的内存库、注册真实 `chat:send`，只把 `runRound` 换成桩。
 *
 * ## 还锁第二件事：参谋不继承应用级的模式偏好
 *
 * 模式是全局配置（`zh.chat-session-mode.v1`）：用户上次在某个项目群选了
 * 「辩论」，渲染层切到参谋时会把它一并带上来。若主进程照单全收，参谋就会
 * 按辩论自动续跑，一句发言吃掉好几轮配额 —— 这是让「没聊几次就到顶」
 * 更早发生的第二只手。参谋会话必须把它回落成 `undefined`（一轮一问一答）。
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
  /** 每次 runRound 收到的开轮参数：`mode` 是「参谋有没有继承全局偏好」的证据 */
  rounds: [] as Array<{ mode?: string; round?: number; autoTurn?: boolean }>,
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
      webContents: { send: () => {} },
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

vi.mock('../../electron/ipc/chat-judge', () => ({
  runVerdict: async () => null,
}));

vi.mock('../../electron/ipc/chat-round', () => ({
  runRound: async (opts: { mode?: string; round?: number; autoTurn?: boolean }) => {
    hoisted.rounds.push({ mode: opts.mode, round: opts.round, autoTurn: opts.autoTurn });
    // 交流档一轮即止：空摘要不会触发自动续跑
    return { costUsd: 0, tokens: 0, allFailed: false, messages: [], changedFiles: 0 };
  },
}));

import { registerChatIpc } from '../../electron/ipc/chat';
import { createChatSession, getChatSession, initDatabase, setChatSessionRound } from '@zh/db';
import { ensureStaffGroup } from '../../electron/ipc/staff-group';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-cap-'));
  hoisted.home = dir;
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  hoisted.rounds.length = 0;
  hoisted.handlers.clear();
  registerChatIpc();
});

afterEach(() => {
  hoisted.db?.close();
  hoisted.db = null;
  rmSync(dir, { recursive: true, force: true });
});

/** 建参谋群 + 它唯一的会话，并把轮次计数器推到指定值 */
function seedStaffSession(roundLearned: number): string {
  const db = hoisted.db!;
  const group = ensureStaffGroup(db);
  const sessionId = 'chat_staff_cap';
  createChatSession(db, { id: sessionId, groupId: group.id, title: '您好' });
  setChatSessionRound(db, sessionId, roundLearned);
  return sessionId;
}

async function send(sessionId: string, mode = 'exchange'): Promise<Record<string, unknown>> {
  const handler = hoisted.handlers.get('chat:send')!;
  const res = await handler({}, { sessionId, text: '你好', mode });
  for (let i = 0; i < 50 && hoisted.rounds.length === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return res;
}

describe('参谋不受讨论轮次硬顶约束', () => {
  it('轮次已过 10 轮仍发得出去（报障现场：16 轮 / 6 条现存发言）', async () => {
    const sessionId = seedStaffSession(16);
    const res = await send(sessionId);

    expect(res.ok, `参谋第 17 句被拦：${String(res.error)}`).toBe(true);
    expect(res.capReached).toBeUndefined();
    expect(hoisted.rounds).toHaveLength(1);
  });

  it('远超过上限（第 200 句）也照常放行：参谋是常驻顾问，不是一场辩论', async () => {
    const sessionId = seedStaffSession(200);
    const res = await send(sessionId);
    expect(res.ok).toBe(true);
  });

  it('参谋会话把全局模式偏好回落成「无模式」，不按辩论自动续跑', async () => {
    const sessionId = seedStaffSession(0);
    const res = await send(sessionId, 'debate');

    expect(res.ok).toBe(true);
    expect(hoisted.rounds[0].mode).toBeUndefined();
    // 没有模式就不会自动续轮：一轮发言只花一轮的钱
    expect(hoisted.rounds.filter((r) => r.autoTurn === true)).toHaveLength(0);
  });

  it('参谋仍拒绝执行档与流水线档（这条门禁不能因豁免轮次而松动）', async () => {
    const sessionId = seedStaffSession(0);
    const res = await send(sessionId, 'execute');
    expect(res.ok).toBe(false);
    expect(hoisted.rounds).toHaveLength(0);
  });
});

describe('群聊一侧不受影响', () => {
  it('普通群聊到第 10 轮照样被拦，且带着「再续」的出路标记', async () => {
    const db = hoisted.db!;
    const sessionId = 'chat_group_cap';
    createChatSession(db, { id: sessionId, title: '群聊' });
    expect(getChatSession(db, sessionId)?.group_id).toBeNull();
    setChatSessionRound(db, sessionId, 10);

    const res = await send(sessionId);

    expect(res.ok).toBe(false);
    expect(res.capReached).toBe(true);
    expect(hoisted.rounds).toHaveLength(0);
  });
});
