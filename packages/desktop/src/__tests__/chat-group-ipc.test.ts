/**
 * 群聊 IPC 处理器：建群 / 改群设置 / 邀请 Agent 的**真实落库行为**。
 *
 * 为什么值得单独测：渲染层的弹窗测试只证明「勾了谁」，真正决定组里有没有那个人
 * 的是主进程的 `syncProviders`。那里面有一条容易写错的规则 ——
 * **只增删内置成员（`agent_key === provider`），自定义成员不能碰**。
 * 按 provider 一刀切会把用户在「管理Agent」里自建的成员静默删掉，
 * 而界面上只会表现为「我加的人不见了」。
 *
 * 环境：node 里没有 Electron，`electron` 与 `ipc-context` 都被替身接管。
 * 处理器注册一次后，每次用例换一个新的内存库 —— 处理器内部都是调用时取 `getDb()`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

type Handler = (event: unknown, payload: unknown) => Promise<Record<string, unknown>>;

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  db: null as unknown as null,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => hoisted.handlers.set(channel, fn),
  },
}));

vi.mock('../../electron/ipc-context', () => ({
  getDb: () => hoisted.db,
  whenDbReady: async () => {},
  requireDbReady: async () => hoisted.db,
}));

import { registerChatGroupIpc } from '../../electron/ipc/chat-groups';
import {
  appendChatMessage,
  createChatGroup,
  createChatSession,
  initDatabase,
  listChatGroupMembers,
  upsertChatGroupMember,
} from '@zh/db';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-group-ipc-'));
  // 走**真实迁移执行器**（不是逐条 exec）：排序、记账、事务都按线上那条路走
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  registerChatGroupIpc();
});

afterEach(() => {
  hoisted.db?.close();
  hoisted.db = null;
  rmSync(dir, { recursive: true, force: true });
});

function call(channel: string, payload?: unknown): Promise<Record<string, unknown>> {
  const fn = hoisted.handlers.get(channel);
  if (!fn) throw new Error(`未注册的通道：${channel}`);
  return fn({}, payload);
}

describe('chatGroups:create', () => {
  it('建群时把名字、公告、勾选的 Agent 一起落库', async () => {
    const res = await call('chatGroups:create', {
      projectPath: '/tmp/p',
      name: '  前端开发群 ',
      announcement: '只讨论方案',
      providers: ['claude', 'gemini'],
    });
    expect(res.ok).toBe(true);
    const group = res.group as { id: string; name: string; announcement: string; providers: string[] };
    expect(group.name).toBe('前端开发群');
    expect(group.announcement).toBe('只讨论方案');
    expect(group.providers).toEqual(['claude', 'gemini']);
    // 落库成员是「内置模板」那两条，不是空组
    expect(listChatGroupMembers(hoisted.db!, group.id).map((m) => m.agent_key)).toEqual([
      'claude',
      'gemini',
    ]);
  });

  it('一个 Agent 都不勾 = 拒绝（空群没人能发言）', async () => {
    const res = await call('chatGroups:create', { name: 'G', providers: [] });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('至少要留一个');
  });

  /**
   * 13 号稿 §1.4：两张卡片同时叫「新群聊」，列表里分不清。
   *
   * 这条走真实 IPC + 真实落库，因为规则放在主进程 —— 弹窗里改名只能覆盖
   * 「用户手动建群」，而冷启动默认群、多 Agent 核实群都不经过弹窗。
   */
  it('连续建两个同名群 → 第二个自动带上厂商，列表可区分', async () => {
    const first = await call('chatGroups:create', { name: '新群聊' });
    const second = await call('chatGroups:create', { name: '新群聊' });

    const nameOf = (r: Record<string, unknown>) => (r.group as { name: string }).name;
    expect(nameOf(first)).toBe('新群聊');
    expect(nameOf(second)).toBe('新群聊 · Claude/Codex');

    // 落库的也是这个名字，不是只在返回值里改过
    const listed = await call('chatGroups:list');
    const names = (listed.groups as { name: string }[]).map((g) => g.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('用户起的名字只要不重名，一个字都不改', async () => {
    const res = await call('chatGroups:create', { name: '  前端重构  ' });
    expect((res.group as { name: string }).name).toBe('前端重构');
  });

  it('重名但成员不同的群也能分清（厂商段不同）', async () => {
    await call('chatGroups:create', { name: '评审', providers: ['claude'] });
    const other = await call('chatGroups:create', { name: '评审', providers: ['gemini'] });
    expect((other.group as { name: string }).name).toBe('评审 · Gemini');
  });

  it('不传 providers 时回落默认两家（冷启动自动建群走这条）', async () => {
    const res = await call('chatGroups:create', { name: '默认群聊' });
    const group = res.group as { id: string; providers: string[] };
    expect(group.providers).toEqual(['claude', 'codex']);
  });

  it('未知厂商被忽略，不会变成跑不起来的成员', async () => {
    const res = await call('chatGroups:create', { name: 'G', providers: ['claude', 'nope'] });
    const group = res.group as { id: string; providers: string[] };
    expect(group.providers).toEqual(['claude']);
  });
});

describe('chatGroups:update（改名 / 公告互不覆盖）', () => {
  it('只给公告时名字不动', async () => {
    const created = await call('chatGroups:create', { name: '原名', announcement: '旧公告' });
    const id = (created.group as { id: string }).id;
    const res = await call('chatGroups:update', { groupId: id, announcement: '新公告' });
    expect(res.ok).toBe(true);
    const list = await call('chatGroups:list');
    const row = (list.groups as Array<{ id: string; name: string; announcement: string }>).find(
      (g) => g.id === id,
    )!;
    expect(row.name).toBe('原名');
    expect(row.announcement).toBe('新公告');
  });

  it('群名只有空格 = 拒绝，不会把群改成空名', async () => {
    const created = await call('chatGroups:create', { name: '原名' });
    const id = (created.group as { id: string }).id;
    const res = await call('chatGroups:update', { groupId: id, name: '   ' });
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('群名不能为空');
  });
});

describe('chatGroups:setProviders（邀请 / 移出）', () => {
  it('新勾的进群，取消勾选的内置成员被移出', async () => {
    const created = await call('chatGroups:create', { name: 'G', providers: ['claude', 'codex'] });
    const id = (created.group as { id: string }).id;

    await call('chatGroups:setProviders', { groupId: id, providers: ['claude', 'gemini'] });
    expect(listChatGroupMembers(hoisted.db!, id).map((m) => m.agent_key)).toEqual([
      'claude',
      'gemini',
    ]);
  });

  it('自定义成员不会被连带删掉（按 provider 一刀切就会）', async () => {
    const group = createChatGroup(hoisted.db!, { id: 'g1', name: 'G' });
    // 用户自建的成员：provider 与内置同名，但 key 是 custom_1
    upsertChatGroupMember(hoisted.db!, {
      groupId: group.id,
      agentKey: 'custom_1',
      provider: 'codex',
      model: null,
      name: '我的审稿人',
      duty: '挑刺',
      systemPrompt: '',
    });

    await call('chatGroups:setProviders', { groupId: group.id, providers: ['claude'] });
    const keys = listChatGroupMembers(hoisted.db!, group.id).map((m) => m.agent_key);
    expect(keys).toContain('custom_1');
    expect(keys).not.toContain('codex');
    expect(keys).toContain('claude');
  });

  it('清空勾选 = 拒绝（否则群里一个能发言的人都没有）', async () => {
    const created = await call('chatGroups:create', { name: 'G', providers: ['claude'] });
    const id = (created.group as { id: string }).id;
    const res = await call('chatGroups:setProviders', { groupId: id, providers: [] });
    expect(res.ok).toBe(false);
    expect(listChatGroupMembers(hoisted.db!, id)).toHaveLength(1);
  });
});

/**
 * 未读红点的 IPC 契约（2026-11-30）。
 *
 * 用户实测「群里有好几条 Agent 消息，列表上没有红点」。修法是把未读做成
 * 主进程算好的摘要字段（`unread`），并给一个唯一的清除入口 `markRead`。
 * 这里锁住两件对外可见的事：
 *
 * 1. `chatGroups:list` 的摘要带 `unread`，且只由 AI 发言触发；
 * 2. `chatGroups:markRead` 之后同一查询立刻变已读（不需要重启或重建群）。
 */
describe('未读红点：摘要字段与 markRead', () => {
  async function createGroupWithSession(): Promise<{ groupId: string; sessionId: string }> {
    const created = await call('chatGroups:create', { projectPath: '/tmp/p', name: 'G' });
    const groupId = (created.group as { id: string }).id;
    createChatSession(hoisted.db!, { id: 's1', groupId, title: 'T' });
    return { groupId, sessionId: 's1' };
  }

  it('AI 发言后列表 unread=true；markRead 后立刻 false', async () => {
    const { groupId, sessionId } = await createGroupWithSession();
    appendChatMessage(hoisted.db!, { sessionId, authorKind: 'agent', content: '接口改完了' });

    const before = await call('chatGroups:list');
    const row = (before.groups as Array<{ id: string; unread: boolean }>).find(
      (g) => g.id === groupId,
    )!;
    expect(row.unread).toBe(true);

    const marked = await call('chatGroups:markRead', groupId);
    expect(marked.ok).toBe(true);

    const after = await call('chatGroups:list');
    const again = (after.groups as Array<{ id: string; unread: boolean }>).find(
      (g) => g.id === groupId,
    )!;
    expect(again.unread).toBe(false);
  });

  it('只有自己发的消息 → 不会亮红点（AI 才触发）', async () => {
    const { groupId, sessionId } = await createGroupWithSession();
    appendChatMessage(hoisted.db!, { sessionId, authorKind: 'user', content: '我先说一句' });

    const list = await call('chatGroups:list');
    const row = (list.groups as Array<{ id: string; unread: boolean }>).find(
      (g) => g.id === groupId,
    )!;
    expect(row.unread).toBe(false);
  });
});
