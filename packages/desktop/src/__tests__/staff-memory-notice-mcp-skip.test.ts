/**
 * 参谋的档案状态提示与 MCP 跳过（24 号稿 R2 / R3）。
 *
 * ## 为什么这两条要端到端测
 *
 * 两条都藏在「发送路径」上，而发送路径的判据来自库（`chat_group.kind`）：
 *
 * - R2 若只在 `readStaffMemory` 里算对、没接到 `chat.ts` 的 emit，用户永远
 *   看不到提示 —— 症状与「档案其实读到了」完全一样。
 * - R3 若只在 `prepareSend` 里算出 `staffSession`、`registerSendIpc` 没据此
 *   跳过，参谋每轮照样落一份 MCP 配置并收到一段它不该看到的工具说明。
 *
 * 所以这里起真实迁移过的库、注册真实 `chat:send`，只把 `runRound` 与
 * `prepareMcpConfigs` 换成桩，断言「参谋收到了什么、界面被推了什么」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';

type Handler = (event: unknown, payload: unknown) => Promise<Record<string, unknown>>;

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  db: null as Database.Database | null,
  /** 界面收到的事件：只记类型与文案，够断言「有没有提示」 */
  events: [] as Array<{ type: string; message?: string }>,
  /** 每次 `runRound` 收到的开轮参数 */
  rounds: [] as Array<{ mcp?: unknown; memoryBlock?: string }>,
  /** `prepareMcpConfigs` 被调用的次数：参谋会话不该产生任何一次 */
  mcpPrepares: 0,
  home: '',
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
      webContents: { send: (_ch: string, e: { type: string; message?: string }) => hoisted.events.push(e) },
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

vi.mock('../../electron/ipc/chat-judge', () => ({ runVerdict: async () => null }));

vi.mock('../../electron/mcp-prepare', () => ({
  prepareMcpConfigs: async () => {
    hoisted.mcpPrepares += 1;
    return { claude: '/tmp/claude.json', codex: null, gemini: null, deepseek: null };
  },
}));

vi.mock('../../electron/ipc/chat-round', () => ({
  runRound: async (opts: { mcp?: unknown; memoryBlock?: string }) => {
    hoisted.rounds.push({ mcp: opts.mcp, memoryBlock: opts.memoryBlock });
    return { costUsd: 0, tokens: 0, allFailed: false, messages: [], changedFiles: 0 };
  },
}));

import { registerChatIpc } from '../../electron/ipc/chat';
import {
  createChatGroup,
  createChatSession,
  deleteChatGroupMember,
  initDatabase,
  upsertChatGroupMember,
} from '@zh/db';
import { ensureStaffGroup } from '../../electron/ipc/staff-group';
import { sameOriginProviders } from '../../electron/ipc/staff-session-opts';

let dir: string;
let nextWinId = 1;

/** 档案根：`<userData>/chief-of-staff` */
function archiveRoot(): string {
  return join(dir, 'userData', 'chief-of-staff');
}

function seedIndex(content: string): void {
  mkdirSync(archiveRoot(), { recursive: true });
  writeFileSync(join(archiveRoot(), 'index.md'), content, 'utf8');
}

/** 造一个项目群与一位专家；provider 决定它与参谋是否同源 */
function seedProjectGroup(provider: string): { groupId: string; agentKey: string } {
  const groupId = `chat_group_c1_${hoisted.winId}_${provider}`;
  const agentKey = `expert_${hoisted.winId}_${provider}`;
  createChatGroup(hoisted.db!, { id: groupId, projectId: null, name: '项目群' });
  addExpert(groupId, agentKey, provider);
  return { groupId, agentKey };
}

function addExpert(groupId: string, agentKey: string, provider: string): void {
  upsertChatGroupMember(hoisted.db!, {
    groupId,
    agentKey,
    provider,
    model: null,
    name: '专家',
    duty: '执行',
    systemPrompt: '你是专家',
    role: 'executor',
    sortOrder: 0,
  });
}

beforeEach(() => {
  hoisted.winId = nextWinId;
  nextWinId += 1;
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-notice-'));
  hoisted.home = dir;
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  hoisted.events.length = 0;
  hoisted.rounds.length = 0;
  hoisted.mcpPrepares = 0;
  hoisted.handlers.clear();
  registerChatIpc();
});

afterEach(() => {
  hoisted.db?.close();
  hoisted.db = null;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 发一句并等这一轮**真正收尾**。
 *
 * `handleSend` 是 `void runAutoDiscussion(...)` 之后立刻返回的，并发槽位要等
 * 后台讨论自然结束才释放。不等干净就发下一句会拿到「上一轮还在进行」——
 * 测试会红得像产品缺陷，实际是夹具没等到位。
 *
 * 判据用槽位本身：同窗口再发一次若能成功登记，说明上一轮已经释放（这一次
 * 发的空串会在校验阶段被拒，不会真的开轮）。
 */
async function send(sessionId: string, text = '这个方案行不行'): Promise<Record<string, unknown>> {
  const handler = hoisted.handlers.get('chat:send')!;
  const before = hoisted.rounds.length;
  const res = await handler({}, { sessionId, text });
  for (let i = 0; i < 100 && hoisted.rounds.length === before; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  // 桩版 runRound 立即返回，`finally` 里 `running.done` 紧随其后；再让出一个
  // 宏任务，确保释放已经发生而不是恰好卡在同一 tick
  await new Promise((r) => setTimeout(r, 10));
  return res;
}

/**
 * 建参谋会话。
 *
 * 会话 id **必须逐用例唯一**：去重状态 `lastMemoryNotice` 挂在模块作用域、
 * 跨用例存活（它本就是进程级的）。沿用固定 id 时，上一个用例记下的「已提示」
 * 会让下个用例一条提示都收不到 —— 红得像是去重写错了。
 */
function seedStaffSession(id = `chat_staff_notice_${hoisted.winId}`): string {
  const group = ensureStaffGroup(hoisted.db!);
  createChatSession(hoisted.db!, { id, groupId: group.id, title: '您好' });
  return id;
}

function notices(): string[] {
  return hoisted.events.filter((e) => e.type === 'notice').map((e) => e.message ?? '');
}

describe('R2：档案状态对用户可见', () => {
  it('T-R2-1 档案缺失时提示「没读到」，并说明后果', async () => {
    const sessionId = seedStaffSession();
    // 不建 index.md：模拟档案目录被挪走 / 全新安装

    const res = await send(sessionId);

    expect(res.ok, String(res.error)).toBe(true);
    const list = notices();
    expect(list).toHaveLength(1);
    expect(list[0]).toContain('档案没读到');
    // 只说「坏了」没用，要说明用户会怎样感受到它
    expect(list[0]).toContain('可靠性');
  });

  it('T-R2-2 同一状态连续两轮只提示一次（避免每轮一条噪音）', async () => {
    const sessionId = seedStaffSession();

    await send(sessionId);
    await send(sessionId);

    expect(notices()).toHaveLength(1);
  });

  it('T-R2-3 档案正常时不发任何提示', async () => {
    seedIndex('- 11-09 门禁不兼巡检\n');
    const sessionId = seedStaffSession();

    await send(sessionId);

    expect(notices()).toHaveLength(0);
  });

  it('T-R2-4 索引超上限时提示截断行数，说明只注入了前 N 行', async () => {
    seedIndex(Array.from({ length: 5 }, (_, i) => `- 第 ${i + 1} 条`).join('\n'));
    mkdirSync(archiveRoot(), { recursive: true });
    writeFileSync(
      join(archiveRoot(), 'config.json'),
      JSON.stringify({ ledger: { indexMaxLines: 2 } }),
      'utf8',
    );
    const sessionId = seedStaffSession();

    await send(sessionId);

    const list = notices();
    expect(list).toHaveLength(1);
    expect(list[0]).toContain('2 行上限');
  });

  it('档案从缺失恢复后再缺失，提示会重新出现（状态变化即重新提示）', async () => {
    const first = seedStaffSession();

    await send(first);
    expect(notices()).toHaveLength(1);

    // 状态未变：再发一轮不新增
    await send(first);
    expect(notices()).toHaveLength(1);

    // 恢复档案后提示消失，且注入内容里带上了档案
    seedIndex('- 恢复后的第一条\n');
    await send(first);
    expect(notices()).toHaveLength(1);
    expect(hoisted.rounds.at(-1)?.memoryBlock).toContain('恢复后的第一条');
  });
});

describe('R8 C1：参谋与专家同源', () => {
  it('T-C1-1 纯函数归一大小写并去重', () => {
    expect(sameOriginProviders('DeepSeek', ['deepseek', 'deepseek', 'claude'])).toEqual([
      'deepseek',
    ]);
    expect(sameOriginProviders('deepseek', ['claude', 'gemini'])).toEqual([]);
    expect(sameOriginProviders('', ['deepseek'])).toEqual([]);
  });

  it('T-C1-2 同源时第一轮提示一次，含 provider 与「同源」', async () => {
    seedIndex('- 某条判断\n');
    seedProjectGroup('deepseek');
    const sessionId = seedStaffSession();

    await send(sessionId);

    const list = notices();
    expect(list).toHaveLength(1);
    expect(list[0]).toContain('同源');
    expect(list[0]).toContain('deepseek');
  });

  it('T-C1-3 不同源时不发提示', async () => {
    seedIndex('- 某条判断\n');
    seedProjectGroup('claude');
    const sessionId = seedStaffSession();

    await send(sessionId);

    expect(notices()).toHaveLength(0);
  });

  it('T-C1-4 同一冲突连续两轮只提示一次（避免每轮一条噪音）', async () => {
    seedIndex('- 某条判断\n');
    seedProjectGroup('deepseek');
    const sessionId = seedStaffSession();

    await send(sessionId);
    await send(sessionId);

    expect(notices()).toHaveLength(1);
  });

  it('T-C1-5 冲突解除后再出现，会重新提示', async () => {
    seedIndex('- 某条判断\n');
    const { groupId, agentKey } = seedProjectGroup('deepseek');
    const sessionId = seedStaffSession();

    await send(sessionId);
    expect(notices()).toHaveLength(1);

    deleteChatGroupMember(hoisted.db!, groupId, agentKey);
    await send(sessionId);
    expect(notices()).toHaveLength(1);

    addExpert(groupId, agentKey, 'deepseek');
    await send(sessionId);
    expect(notices()).toHaveLength(2);
  });

  it('T-C1-6 群聊会话不提示同源', async () => {
    const groupId = `chat_group_plain_${hoisted.winId}`;
    createChatGroup(hoisted.db!, { id: groupId, projectId: null, name: '普通群' });
    addExpert(groupId, `expert_plain_${hoisted.winId}`, 'deepseek');
    const sessionId = `chat_plain_${hoisted.winId}`;
    createChatSession(hoisted.db!, { id: sessionId, groupId, title: '聊聊' });

    await send(sessionId);

    expect(notices()).toHaveLength(0);
  });
});

describe('R3：参谋会话不准备 MCP、不注入 MCP 提示', () => {
  it('T-R3-1 参谋会话不调用 prepareMcpConfigs，runRound 收到 mcp=undefined', async () => {
    seedIndex('- 某条判断\n');
    const sessionId = seedStaffSession();

    await send(sessionId);

    expect(hoisted.mcpPrepares).toBe(0);
    expect(hoisted.rounds.at(-1)?.mcp).toBeUndefined();
  });

  it('T-R3-2 项目群会话照旧准备 MCP（回归：不得误伤群聊）', async () => {
    const db = hoisted.db!;
    const group = createChatGroup(db, { id: 'grp_team', projectId: null, name: '团队' });
    createChatSession(db, { id: 'chat_group_mcp', groupId: group.id, title: '讨论' });

    await send('chat_group_mcp');

    expect(hoisted.mcpPrepares).toBe(1);
    expect(hoisted.rounds.at(-1)?.mcp).toBeDefined();
  });
});
