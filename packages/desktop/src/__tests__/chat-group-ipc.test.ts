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
import { ensureStaffGroup } from '../../electron/ipc/staff-group';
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

  /**
   * 2026-12-05：角色随入群落库。
   *
   * 建一个 Claude + Codex 的群直接就是「Codex 写、Claude 验」的流水线配置，
   * 不必再进群管理手动改角色。这条走真实 IPC + 真实迁移，锁的是**落库值**，
   * 不是界面上的下拉框。
   */
  it('建群时落对角色：多人群里 Claude 执行者、Codex 审查者', async () => {
    const res = await call('chatGroups:create', {
      projectPath: '/tmp/p',
      name: '开发验收群',
      providers: ['codex', 'claude'],
    });
    expect(res.ok).toBe(true);
    const group = res.group as { id: string };
    const roles = Object.fromEntries(
      listChatGroupMembers(hoisted.db!, group.id).map((m) => [m.agent_key, m.role]),
    );
    expect(roles).toEqual({ codex: 'reviewer', claude: 'executor' });
  });

  it('只有 Claude 一个人的群：拿到执行者席位（流水线缺审查者，不会硬跑）', async () => {
    const res = await call('chatGroups:create', { name: '单人群', providers: ['claude'] });
    const group = res.group as { id: string };
    expect(listChatGroupMembers(hoisted.db!, group.id).map((m) => m.role)).toEqual(['executor']);
  });

  /**
   * 预设只决定「新进群那一位」。用户手改过的角色不能被下一次编辑群设置
   * 静默改回去 —— 那会让「我明明设过」变成一个没有解释的谜。
   */
  it('用户手改过角色后，再次编辑厂商列表不会把角色改回预设', async () => {
    const res = await call('chatGroups:create', {
      name: 'G',
      providers: ['codex', 'claude'],
    });
    const group = res.group as { id: string };
    const claude = listChatGroupMembers(hoisted.db!, group.id).find((m) => m.agent_key === 'claude')!;
    upsertChatGroupMember(hoisted.db!, {
      groupId: group.id,
      agentKey: 'claude',
      provider: 'claude',
      model: null,
      name: claude.name,
      duty: claude.duty,
      role: 'executor',
      systemPrompt: claude.system_prompt,
      sortOrder: claude.sort_order,
    });

    // 重新提交同一份厂商列表（+ Gemini），触发 syncProviders 全列覆盖
    const again = await call('chatGroups:setProviders', {
      groupId: group.id,
      providers: ['codex', 'claude', 'gemini'],
    });
    expect(again.ok).toBe(true);
    const roles = Object.fromEntries(
      listChatGroupMembers(hoisted.db!, group.id).map((m) => [m.agent_key, m.role]),
    );
    expect(roles.claude).toBe('executor');
    // 其余厂商默认「仅讨论」：加进群里不会自动进入流水线
    expect(roles.gemini).toBe('none');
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

/**
 * 参谋群拒绝成员变更（2026-12-02 事故的回归锁）。
 *
 * ## 那天发生了什么
 *
 * 参谋窗口长得和项目群一样，左栏点一下 = 「把这家的 Agent 加进当前群」。
 * 于是 GLM 和 Claude 先后被邀进参谋群并正常发言 —— 从功能上看毫无异样，
 * 真正的后果在下一轮：`memoryBlock` 是整轮参数，会连客座成员一起注入，
 * 参谋的档案于是进了第三方模型的上下文。全程没有任何报错。
 *
 * 所以这两条锁的不是「界面上少画一个按钮」（那只是体验），而是**写库这一层**：
 * 只要调用到达 IPC，就必须被拒。
 */
describe('参谋群的成员是锁死的', () => {
  function staffGroup(): string {
    return ensureStaffGroup(hoisted.db!).id;
  }

  it('upsertMember：往参谋群加人 → 拒绝，且库里仍然只有 chief', async () => {
    const groupId = staffGroup();
    const res = await call('chatGroups:upsertMember', {
      groupId,
      key: 'claude',
      name: 'Claude',
      provider: 'claude',
      duty: '',
      role: 'executor',
      systemPrompt: '',
    });

    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('一对一');
    expect(listChatGroupMembers(hoisted.db!, groupId).map((m) => m.agent_key)).toEqual(['chief']);
  });

  it('setProviders：整组厂商列表一次提交 → 同样拒绝', async () => {
    const groupId = staffGroup();
    const res = await call('chatGroups:setProviders', {
      groupId,
      providers: ['claude', 'codex'],
    });

    expect(res.ok).toBe(false);
    expect(listChatGroupMembers(hoisted.db!, groupId).map((m) => m.agent_key)).toEqual(['chief']);
  });

  /**
   * 删除这一侧必须**放行**：现场就有误加进去的成员要清理，
   * 锁死删除等于把用户的烂摊子锁在库里。唯一例外是参谋本人。
   */
  it('removeMember：可以清掉误加进来的成员', async () => {
    const groupId = staffGroup();
    upsertChatGroupMember(hoisted.db!, {
      groupId,
      agentKey: 'glm',
      provider: 'glm',
      model: null,
      name: 'GLM',
      duty: '',
      role: 'executor',
      systemPrompt: '',
      sortOrder: 9,
    });

    const res = await call('chatGroups:removeMember', { groupId, agentKey: 'glm' });

    expect(res.ok).toBe(true);
    expect(listChatGroupMembers(hoisted.db!, groupId).map((m) => m.agent_key)).toEqual(['chief']);
  });

  it('removeMember：参谋本人不能被移出', async () => {
    const groupId = staffGroup();
    const res = await call('chatGroups:removeMember', { groupId, agentKey: 'chief' });

    expect(res.ok).toBe(false);
    expect(listChatGroupMembers(hoisted.db!, groupId).map((m) => m.agent_key)).toEqual(['chief']);
  });

  /** 项目群不能被这条规则误伤 */
  it('同一套处理器对项目群照旧放行', async () => {
    const created = await call('chatGroups:create', { name: '正常群', providers: ['claude'] });
    const groupId = (created.group as { id: string }).id;

    const res = await call('chatGroups:upsertMember', {
      groupId,
      key: 'codex',
      name: 'Codex',
      provider: 'codex',
      duty: '',
      role: 'executor',
      systemPrompt: '',
    });

    expect(res.ok).toBe(true);
    expect(listChatGroupMembers(hoisted.db!, groupId).map((m) => m.agent_key).sort()).toEqual([
      'claude',
      'codex',
    ]);
  });
});
