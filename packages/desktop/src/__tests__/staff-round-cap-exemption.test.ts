/**
 * 深轮次不拦任何会话（2026-12-08 取消轮次上限后的回归）。
 *
 * 原先这里锁的是「参谋豁免 10 轮硬顶」；硬顶整体取消后，参谋与群聊都
 * 不该再被轮次拦住。保留这些用例是为了防止上限以任何形式回潮。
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
  rounds: [] as Array<{ mode?: string; round?: number; autoTurn?: boolean; closing?: boolean }>,
  home: '',
  /** 收敛判定队列：空队列返回 null（不判定），与生产侧的「没有中立模型」同义 */
  verdicts: [] as ({ hasNewEvidence: boolean; reason: string } | null)[],
  /**
   * 每个用例一个**独立窗口 id**。
   *
   * `chat:send` 的并发槽位按窗口登记（`RunningRegistry`），而它挂在模块作用域、
   * 跨用例存活。`handleSend` 是 `void runAutoDiscussion(...)` 之后立刻返回的，
   * 槽位要等后台讨论自然结束才释放 —— 固定用 id: 1 的话，上一个用例没跑完的
   * 讨论会让下一个用例拿到「上一轮还在进行」，红得像是产品缺陷。
   * 真实场景里不同窗口本就互不影响，按用例分 id 同时也更接近实况。
   */
  winId: 0,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => hoisted.handlers.set(channel, fn),
  },
  BrowserWindow: {
    fromWebContents: () => ({
      id: hoisted.winId,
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
  runVerdict: async () => hoisted.verdicts.shift() ?? null,
}));

vi.mock('../../electron/ipc/chat-round', () => ({
  runRound: async (opts: {
    mode?: string;
    round?: number;
    autoTurn?: boolean;
    closing?: boolean;
  }) => {
    hoisted.rounds.push({
      mode: opts.mode,
      round: opts.round,
      autoTurn: opts.autoTurn,
      closing: opts.closing,
    });
    // 交流档一轮即止：空摘要不会触发自动续跑
    return { costUsd: 0, tokens: 0, allFailed: false, messages: [], changedFiles: 0 };
  },
}));

import { registerChatIpc } from '../../electron/ipc/chat';
import { createChatSession, getChatSession, initDatabase, setChatSessionRound } from '@zh/db';
import { ensureStaffGroup } from '../../electron/ipc/staff-group';

let dir: string;
/** 逐用例递增，见 `hoisted.winId` 的说明 */
let nextWinId = 1;

beforeEach(() => {
  hoisted.winId = nextWinId;
  nextWinId += 1;
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-cap-'));
  hoisted.home = dir;
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  hoisted.rounds.length = 0;
  hoisted.verdicts.length = 0;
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

async function send(
  sessionId: string,
  mode = 'exchange',
  /** 等到的开轮次数：讨论档会持续续跑，用例按需等到收束轮落地 */
  untilRounds = 1,
): Promise<Record<string, unknown>> {
  const handler = hoisted.handlers.get('chat:send')!;
  const res = await handler({}, { sessionId, text: '你好', mode });
  for (let i = 0; i < 100 && hoisted.rounds.length < untilRounds; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return res;
}

describe('参谋在深轮次照常可用', () => {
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

  it('参谋仍拒绝流水线档（这条门禁不能因豁免轮次而松动）', async () => {
    const sessionId = seedStaffSession(0);
    const res = await send(sessionId, 'pipeline');
    expect(res.ok).toBe(false);
    expect(hoisted.rounds).toHaveLength(0);
  });

  /**
   * 深轮次不会把参谋变成「收束轮」。
   *
   * 豁免只解开了拦截，轮次计数器仍在往上加（它同时是历史徽标的数据源）。
   * 而 `roundPhase(undefined, round, cap)` 在 round ≥ cap 时返回 `closing` ——
   * 一旦这条 `closing` 漏进开轮参数，参谋就会被要求「只出三项结论」，这是个
   * 比拦截更隐蔽的问题：用户发得出消息，但答复变成总结腔。
   *
   * 拦住它的是模式回落（`mode === undefined` 时提示词段与轮次广播都短路），
   * 而这两处短路都在**别的模块**里 —— 所以用开轮参数把它钉在回归里。
   */
  it('轮次已过上限时，开轮参数仍不带「收束」标记', async () => {
    const sessionId = seedStaffSession(16);
    const res = await send(sessionId, 'debate');

    expect(res.ok, `第 17 句被拦：${String(res.error)}`).toBe(true);
    expect(hoisted.rounds).toHaveLength(1);
    expect(hoisted.rounds[0].mode).toBeUndefined();
    expect(hoisted.rounds[0].closing).not.toBe(true);
  });

  it('第 200 句同样不带「收束」标记：深轮次与收束无关', async () => {
    const sessionId = seedStaffSession(200);
    await send(sessionId, 'debate');

    expect(hoisted.rounds).toHaveLength(1);
    expect(hoisted.rounds[0].closing).not.toBe(true);
  });
});

describe('群聊同样不受轮次上限约束', () => {
  it('普通群聊到第 10 轮照常发得出去（取消上限的核心回归）', async () => {
    const db = hoisted.db!;
    const sessionId = 'chat_group_cap';
    createChatSession(db, { id: sessionId, title: '群聊' });
    expect(getChatSession(db, sessionId)?.group_id).toBeNull();
    setChatSessionRound(db, sessionId, 10);

    // 两轮无新增 → 补一轮收束并结束：给循环一个确定性终点，避免用例挂死
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const res = await send(sessionId, 'exchange', 3);

    expect(res.ok, `群聊第 11 句被拦：${String(res.error)}`).toBe(true);
    expect(res.capReached).toBeUndefined();
    // 首轮确实发出去了；后续两轮是自动续跑（取消上限后的预期行为）
    expect(hoisted.rounds.length).toBeGreaterThanOrEqual(1);
    expect(hoisted.rounds[0].autoTurn).toBe(false);
  });
});
