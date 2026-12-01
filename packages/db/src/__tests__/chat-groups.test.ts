/**
 * 群聊组数据层的守卫（真实 SQLite + 真实迁移 015→016）。
 *
 * 这一层最值得测的六处，都是「错了会让功能看起来能用」的：
 *
 * 1. **016 能真的建出表**：迁移是纯 SQL，写错类型检查发现不了
 * 2. **旧版 015 的 chat_agent 被归一**：本机真实库就缺 provider/model 两列，
 *    不重建的话一切写入参与者行都报 `no such column`（真踩过）
 * 3. **存量会话被挂进默认群**：否则升级后二级侧边栏里历史记录凭空消失
 * 4. **改组成员不影响已开会话**：会话是快照，改了组配置历史记录里的发言人
 *    不该跟着变（用户会以为自己的记录被篡改了）
 * 5. **删组连带删话题**：留下 group_id 指向已消失组的孤儿会话，
 *    在只按组列会话的界面上永远点不到，等于数据静默消失
 * 6. **成员 key 冲突是原地更新**：插成两条会让群里出现两个同名成员
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { initDatabase } from '../connection';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createChatSession, listChatMessages, listChatSessions, upsertChatAgent } from '../queries-chat';
import { appendChatMessage } from '../queries-chat';
import {
  createChatGroup,
  deleteChatGroup,
  deleteChatGroupMember,
  getChatGroup,
  hasUnreadAgentMessage,
  lastGroupMessage,
  listChatGroupMembers,
  listChatGroups,
  listGroupSessions,
  markChatGroupRead,
  renameChatGroup,
  touchChatGroup,
  updateChatGroupMeta,
  upsertChatGroupMember,
} from '../queries-chat-groups';

let dir: string;
let db: Database.Database;

beforeEach(() => {
  // mkdtemp 到子目录：AGENTS.md 记录过「往 tmpdir 根写夹具」导致用例恒红的坑
  dir = mkdtempSync(join(tmpdir(), 'zh-chat-group-'));
  db = new Database(join(dir, 'test.db'));
  db.exec(readFileSync(join(__dirname, '../../migrations/015_chat_sessions.sql'), 'utf-8'));
  // 019 给 chat_message 加了 attachments 列；`appendChatMessage` 会写这一列，
  // 少了它报的是 `no column named attachments`（位置在 INSERT，看不出是缺迁移）
  db.exec(
    readFileSync(join(__dirname, '../../migrations/019_chat_message_attachments.sql'), 'utf-8'),
  );
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 在一个「已跑过 015」的库上叠加 016 + 017，模拟真实升级路径。
 *
 * 017（群公告）也在这里执行：`createChatGroup` 写的是当前 schema，
 * 少了那一列会直接 `no such column: announcement` —— 而报错位置在 INSERT，
 * 看不出是「迁移没跑」。所有用例统一走这个入口，就不存在「有的用例跑 017、
 * 有的没跑」这种一半新一半旧的假象。
 *
 * `seed` 里**不能**用 `createChatSession`：它写的是当前 schema（含 group_id），
 * 而此刻库里还没有那一列 —— 这就成了「拿新代码造旧数据」。
 * 旧数据必须用 015 时代的 SQL 直接插。
 *
 * 021（已读位点）也叠在这里：`markChatGroupRead` 写的是当前 schema，
 * 少了那一列会报 `no such column: last_read_at` —— 位置在 UPDATE，
 * 同样看不出是「迁移没跑」。
 */
function apply016(seed?: () => void): void {
  if (seed) seed();
  db.exec(readFileSync(join(__dirname, '../../migrations/016_chat_groups.sql'), 'utf-8'));
  db.exec(readFileSync(join(__dirname, '../../migrations/017_chat_group_announcement.sql'), 'utf-8'));
  db.exec(readFileSync(join(__dirname, '../../migrations/021_chat_group_read_state.sql'), 'utf-8'));
  // 022 给两张成员表加了 role：`upsertChatAgent` 现在会写这一列，
  // 少了它报的是 `no column named role`（位置在 INSERT，看不出是缺迁移）
  db.exec(readFileSync(join(__dirname, '../../migrations/022_chat_agent_role.sql'), 'utf-8'));
  // 025 给 chat_group 加了 kind：`listChatGroups` / `listChatSessions` 都会读它
  db.exec(readFileSync(join(__dirname, '../../migrations/025_chat_group_kind.sql'), 'utf-8'));
}

/** 按 015 schema 插一条会话（row 里的 group_id 会被忽略） */
function insertLegacySession(id: string, title: string, projectId: string | null): void {
  db.prepare('INSERT INTO chat_session (id, project_id, title, total_cost_usd) VALUES (?,?,?,0)').run(
    id,
    projectId,
    title,
  );
}

/**
 * 按 015 schema 插一条参与者。
 *
 * 与 `insertLegacySession` 同一条纪律：`seed` 跑在 016 之前，此刻的表还是
 * 015 的形状（没有 role），必须用当时的列清单插，否则就是「拿新代码造旧数据」。
 */
function insertLegacyAgent(
  sessionId: string,
  agentKey: string,
  provider: string,
  name: string,
  duty: string,
  prompt: string,
  sortOrder = 0,
): void {
  db.prepare(
    `INSERT INTO chat_agent (session_id, agent_key, provider, name, duty, system_prompt, sort_order)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(sessionId, agentKey, provider, name, duty, prompt, sortOrder);
}

describe('迁移 016：表结构与索引', () => {
  it('建出 chat_group 与 chat_group_member', () => {
    apply016();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toContain('chat_group');
    expect(tables).toContain('chat_group_member');
  });

  it('会话表加上 group_id 并建索引', () => {
    apply016();
    const cols = db
      .prepare('PRAGMA table_info(chat_session)')
      .all()
      .map((r) => (r as { name: string }).name);
    expect(cols).toContain('group_id');
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index'")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(indexes).toContain('idx_chat_session_group');
    expect(indexes).toContain('idx_chat_group_member_key');
  });

  /**
   * 守护一个真实踩到的迁移陷阱。
   *
   * 015 在开发中改过一次结构（加了 provider / model），而已跑过旧版 015 的库
   * **不会**自动获得这两列（迁移只按文件名记录已应用）。结果是在那种库上
   * 一切写入参与者行的语句都报 `no such column: provider`，
   * 报错位置在 INSERT，看不出真正原因 —— 本机用户的真实库就是这个状态。
   *
   * 故 016 重建了 chat_agent，而不是只给另外两张表加列。
   */
  it('把「旧版 015」缺 provider/model 的 chat_agent 归一（真实库的处境）', () => {
    // 造一个旧版 015：没有 provider / model 两列
    db.exec(`
      DROP TABLE chat_agent;
      CREATE TABLE chat_agent (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES chat_session(id) ON DELETE CASCADE,
        agent_key TEXT NOT NULL,
        name TEXT NOT NULL,
        duty TEXT NOT NULL,
        system_prompt TEXT NOT NULL,
        agent_session_id TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX idx_chat_agent_key ON chat_agent(session_id, agent_key);
    `);
    insertLegacySession('legacy', 'T', '/p');
    db.prepare(
      `INSERT INTO chat_agent (session_id, agent_key, name, duty, system_prompt, agent_session_id, sort_order)
       VALUES ('legacy','architect','架构师','拆解','你是架构师','uuid-old',0)`,
    ).run();

    apply016();

    // 两列补齐
    const cols = db
      .prepare('PRAGMA table_info(chat_agent)')
      .all()
      .map((r) => (r as { name: string }).name);
    expect(cols).toContain('provider');
    expect(cols).toContain('model');

    // 存量行完整保留（id / 会话钥匙都不能丢，丢了续聊就断）
    const row = db
      .prepare('SELECT * FROM chat_agent WHERE session_id = ? AND agent_key = ?')
      .get('legacy', 'architect') as Record<string, unknown> | undefined;
    expect(row?.name).toBe('架构师');
    expect(row?.agent_session_id).toBe('uuid-old');
    // 旧行产生于跨厂商改造之前，确实都是 claude 通道 —— 默认值是事实准确的
    expect(row?.provider).toBe('claude');
    expect(row?.model).toBeNull();

    // 补列后能正常执行 upsert（这正是原来会炸的语句）
    expect(() =>
      upsertChatAgent(db, {
        sessionId: 'legacy',
        agentKey: 'architect',
        provider: 'claude',
        name: '架构师',
        duty: '拆解',
        systemPrompt: 'p',
      }),
    ).not.toThrow();
  });

  it('重建 chat_agent 后唯一索引仍在（重复 key 不能插成两条）', () => {
    apply016();
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: 'p',
    });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude 二号',
      duty: '',
      systemPrompt: 'p2',
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM chat_agent').get()).toEqual({ n: 1 });
  });

  it('同一组内 (agent_key) 唯一：插成两条会是两个同名成员', () => {
    apply016();
    const g = createChatGroup(db, { id: 'g1', name: 'G' });
    upsertChatGroupMember(db, {
      groupId: g.id,
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: 'p',
    });
    upsertChatGroupMember(db, {
      groupId: g.id,
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude 二号',
      duty: '',
      systemPrompt: 'p2',
    });
    const rows = listChatGroupMembers(db, 'g1');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe('Claude 二号');
    expect(rows[0]?.system_prompt).toBe('p2');
  });
});

describe('迁移 016：存量会话回填', () => {
  it('015 时期的会话被挂进按项目分的「默认群聊」', () => {
    // 这条用例守护的是一个真实的数据丢失风险：侧边栏只按组列会话，
    // 没回填的会话在界面上永远看不见。
    apply016(() => {
      insertLegacySession('old1', '旧会话 A', '/p1');
      insertLegacySession('old2', '旧会话 B', '/p2');
    });

    const rows = listChatSessions(db);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.group_id).not.toBeNull();

    // 两个项目各自一个默认群
    const groups = listChatGroups(db);
    expect(groups.map((g) => g.project_id).sort()).toEqual(['/p1', '/p2']);
    expect(groups.every((g) => g.name === '默认群聊')).toBe(true);
  });

  it('同一项目的多个存量会话共用一个默认群', () => {
    apply016(() => {
      insertLegacySession('a', 'A', '/same');
      insertLegacySession('b', 'B', '/same');
    });
    const groups = listChatGroups(db, '/same');
    expect(groups).toHaveLength(1);
    expect(listGroupSessions(db, groups[0]!.id)).toHaveLength(2);
  });

  it('存量会话的参与者被并进默认群的成员表', () => {
    apply016(() => {
      insertLegacySession('old', 'T', '/p');
      // 用 015 时代的 SQL 直接插：此刻 chat_agent 还没有 role 列（022 之后才有），
      // 走 upsertChatAgent 会写当前 schema，成了「拿新代码造旧数据」
      insertLegacyAgent('old', 'claude', 'claude', 'Claude', 'd', 'p', 0);
      insertLegacyAgent('old', 'codex', 'codex', 'Codex', 'd2', 'p2', 1);
    });
    const group = listChatGroups(db, '/p')[0]!;
    const members = listChatGroupMembers(db, group.id);
    expect(members.map((m) => m.agent_key).sort()).toEqual(['claude', 'codex']);
  });

  it('不属于任何项目的会话也会被收进一个默认群（而不是丢掉）', () => {
    apply016(() => {
      insertLegacySession('noproj', 'T', null);
    });
    const groups = listChatGroups(db);
    expect(groups).toHaveLength(1);
    expect(listGroupSessions(db, groups[0]!.id).map((s) => s.id)).toEqual(['noproj']);
  });
});

describe('群聊组：增删改查', () => {
  beforeEach(() => apply016());

  it('创建后能读回', () => {
    const g = createChatGroup(db, { id: 'g1', name: '研发群', projectId: '/p' });
    expect(g.name).toBe('研发群');
    expect(getChatGroup(db, 'g1')?.name).toBe('研发群');
  });

  it('按项目过滤', () => {
    createChatGroup(db, { id: 'g1', name: 'A', projectId: '/p1' });
    createChatGroup(db, { id: 'g2', name: 'B', projectId: '/p2' });
    expect(listChatGroups(db, '/p1').map((g) => g.id)).toEqual(['g1']);
  });

  it('改名', () => {
    createChatGroup(db, { id: 'g1', name: '旧名' });
    renameChatGroup(db, 'g1', '新名');
    expect(getChatGroup(db, 'g1')?.name).toBe('新名');
  });

  it('改名不推进 updated_at：换个称呼不该让群跳到列表最上面', () => {
    createChatGroup(db, { id: 'g1', name: '旧名' });
    db.prepare("UPDATE chat_group SET updated_at = '2020-01-01 00:00:00' WHERE id = 'g1'").run();
    renameChatGroup(db, 'g1', '新名');
    // 只有「新开话题 / 真的用过」才该走 touchChatGroup
    expect(getChatGroup(db, 'g1')!.updated_at).toBe('2020-01-01 00:00:00');
  });

  it('touch 会推进 updated_at（让最近用过的群浮上来）', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    // 手动退到很早以前，否则同一秒内 CURRENT_TIMESTAMP 看不出变化
    db.prepare("UPDATE chat_group SET updated_at = '2020-01-01 00:00:00' WHERE id = 'g1'").run();
    touchChatGroup(db, 'g1');
    expect(getChatGroup(db, 'g1')!.updated_at.startsWith('2020')).toBe(false);
  });

  it('组内会话按 group_id 归属', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    createChatGroup(db, { id: 'g2', name: 'H' });
    createChatSession(db, { id: 's1', groupId: 'g1', title: 'T1' });
    createChatSession(db, { id: 's2', groupId: 'g2', title: 'T2' });
    expect(listGroupSessions(db, 'g1').map((s) => s.id)).toEqual(['s1']);
    expect(listGroupSessions(db, 'g2').map((s) => s.id)).toEqual(['s2']);
  });
});

describe('迁移 017：群公告', () => {
  beforeEach(() => apply016());

  it('列存在、非空、默认空串（存量行读出来是空串而不是 undefined）', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    expect(getChatGroup(db, 'g1')!.announcement).toBe('');
    const col = db
      .prepare('PRAGMA table_info(chat_group)')
      .all()
      .find((r) => (r as { name: string }).name === 'announcement') as
      | { notnull: number; dflt_value: string }
      | undefined;
    expect(col, '017 没跑：chat_group 缺 announcement 列').toBeTruthy();
    expect(col!.notnull).toBe(1);
    expect(col!.dflt_value).toBe("''");
  });

  it('建群时能带公告', () => {
    const g = createChatGroup(db, { id: 'g1', name: 'G', announcement: '本周只看性能' });
    expect(g.announcement).toBe('本周只看性能');
  });

  it('updateChatGroupMeta 能只改公告（不动名字）', () => {
    createChatGroup(db, { id: 'g1', name: '原名', announcement: '旧公告' });
    updateChatGroupMeta(db, 'g1', { announcement: '新公告' });
    const g = getChatGroup(db, 'g1')!;
    expect(g.name).toBe('原名');
    expect(g.announcement).toBe('新公告');
  });

  it('updateChatGroupMeta 能只改名字（不动公告）', () => {
    createChatGroup(db, { id: 'g1', name: '原名', announcement: '别动我' });
    updateChatGroupMeta(db, 'g1', { name: '新名' });
    const g = getChatGroup(db, 'g1')!;
    expect(g.name).toBe('新名');
    expect(g.announcement).toBe('别动我');
  });

  it('改公告不推进 updated_at：老群不该因为写了句公告就跳到列表顶', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    db.prepare("UPDATE chat_group SET updated_at = '2020-01-01 00:00:00' WHERE id = 'g1'").run();
    updateChatGroupMeta(db, 'g1', { announcement: '公告' });
    expect(getChatGroup(db, 'g1')!.updated_at).toBe('2020-01-01 00:00:00');
  });
});

describe('删组：连带清理', () => {
  beforeEach(() => apply016());

  it('删组会删掉组内全部话题、消息与成员', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    createChatSession(db, { id: 's1', groupId: 'g1', title: 'T' });
    appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: 'hi' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: 'p',
    });

    deleteChatGroup(db, 'g1');

    expect(getChatGroup(db, 'g1')).toBeUndefined();
    expect(listGroupSessions(db, 'g1')).toEqual([]);
    expect(listChatMessages(db, 's1')).toEqual([]);
    expect(listChatGroupMembers(db, 'g1')).toEqual([]);
  });

  it('不影响别的组与其话题', () => {
    createChatGroup(db, { id: 'g1', name: 'A' });
    createChatGroup(db, { id: 'g2', name: 'B' });
    createChatSession(db, { id: 's1', groupId: 'g1', title: 'T1' });
    createChatSession(db, { id: 's2', groupId: 'g2', title: 'T2' });

    deleteChatGroup(db, 'g1');

    expect(listGroupSessions(db, 'g2').map((s) => s.id)).toEqual(['s2']);
  });
});

describe('组成员：与会话快照的关系', () => {
  beforeEach(() => apply016());

  it('成员的 provider / model 落库后能读回', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'opencode',
      provider: 'opencode',
      model: 'opencode/big-pickle',
      name: 'OpenCode',
      duty: '开源多模型',
      systemPrompt: 'p',
    });
    const row = listChatGroupMembers(db, 'g1')[0];
    expect(row?.provider).toBe('opencode');
    expect(row?.model).toBe('opencode/big-pickle');
  });

  it('按 sort_order 排序', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'codex',
      provider: 'codex',
      name: 'Codex',
      duty: '',
      systemPrompt: '',
      sortOrder: 1,
    });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: '',
      sortOrder: 0,
    });
    expect(listChatGroupMembers(db, 'g1').map((m) => m.agent_key)).toEqual(['claude', 'codex']);
  });

  it('更新成员不覆盖 provider（各家的 CLI 会话钥匙不通用）', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'x',
      provider: 'claude',
      name: '原名',
      duty: '',
      systemPrompt: 'p1',
    });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'x',
      provider: 'codex',
      name: '新名',
      duty: '',
      systemPrompt: 'p2',
    });
    const row = listChatGroupMembers(db, 'g1')[0];
    expect(row?.name).toBe('新名');
    expect(row?.provider).toBe('claude');
  });

  /** 这是本迁移最要紧的不变量：改组不改变历史 */
  it('改组成员不改变已开会话的参与者快照', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '旧职责',
      systemPrompt: '旧提示词',
    });

    // 建会话时从组里复制快照（这里模拟 seedFrom 的行为）
    createChatSession(db, { id: 's1', groupId: 'g1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '旧职责',
      systemPrompt: '旧提示词',
    });

    // 用户之后改了组配置
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '新职责',
      systemPrompt: '新提示词',
    });

    // 组变了
    expect(listChatGroupMembers(db, 'g1')[0]?.duty).toBe('新职责');
    // 已开的会话不变：历史记录里的发言人不该被追溯改写
    const agentRow = db
      .prepare('SELECT duty FROM chat_agent WHERE session_id = ? AND agent_key = ?')
      .get('s1', 'claude') as { duty: string } | undefined;
    expect(agentRow?.duty).toBe('旧职责');
  });

  it('移除成员', () => {
    createChatGroup(db, { id: 'g1', name: 'G' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: '',
    });
    deleteChatGroupMember(db, 'g1', 'claude');
    expect(listChatGroupMembers(db, 'g1')).toEqual([]);
  });

  it('不同组的同名成员互不影响', () => {
    createChatGroup(db, { id: 'g1', name: 'A' });
    createChatGroup(db, { id: 'g2', name: 'B' });
    upsertChatGroupMember(db, {
      groupId: 'g1',
      agentKey: 'claude',
      provider: 'claude',
      name: '组一的 Claude',
      duty: '',
      systemPrompt: '',
    });
    upsertChatGroupMember(db, {
      groupId: 'g2',
      agentKey: 'claude',
      provider: 'claude',
      name: '组二的 Claude',
      duty: '',
      systemPrompt: '',
    });
    expect(listChatGroupMembers(db, 'g1')[0]?.name).toBe('组一的 Claude');
    expect(listChatGroupMembers(db, 'g2')[0]?.name).toBe('组二的 Claude');
  });
});

/**
 * 群行第二行的数据源：全群最后一条发言。
 *
 * 这条查询的错误方式都很安静：取成「最新会话的第一条」会显示成很早以前的话；
 * 只查最新会话会显示「暂无消息」而记录明明存在；作者名不 JOIN 就只剩
 * `claude` 这样的 key，界面上看到的是机器标识而不是人名。
 */
describe('群行预览：最后一条发言', () => {
  beforeEach(() => apply016());

  /** 一个群两个会话（老库/早期的群就是这个形状），成员快照落在 s2 */
  function seed(): void {
    createChatGroup(db, { id: 'g1', name: 'G' });
    createChatSession(db, { id: 's1', groupId: 'g1', title: 'T1' });
    createChatSession(db, { id: 's2', groupId: 'g1', title: 'T2' });
    upsertChatAgent(db, {
      sessionId: 's2',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: '',
    });
  }

  it('跨会话取全群最后一条（不是「只看最新会话」）', () => {
    seed();
    appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '早先会话的收尾' });
    db.prepare(
      "UPDATE chat_message SET created_at = '2026-11-20 10:00:00' WHERE session_id = 's1'",
    ).run();
    appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: '最新一句' });
    expect(lastGroupMessage(db, 'g1')?.content).toBe('最新一句');
  });

  it('AI 发言带出展示名，人类发言不编一个假名字', () => {
    seed();
    appendChatMessage(db, {
      sessionId: 's2',
      authorKind: 'agent',
      authorKey: 'claude',
      content: '这个接口我改完了',
    });
    expect(lastGroupMessage(db, 'g1')?.author_name).toBe('Claude');

    appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: '我看看' });
    const last = lastGroupMessage(db, 'g1');
    expect(last?.author_kind).toBe('user');
    // user 时 author_key 为 NULL ⇒ LEFT JOIN 拿不到名字，界面据此显示「我」
    expect(last?.author_name).toBeNull();
  });

  it('同一秒内的多条按 seq 定序（并发发言不会取错）', () => {
    seed();
    appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: '第一条' });
    appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: '第二条' });
    expect(lastGroupMessage(db, 'g1')?.content).toBe('第二条');
  });

  it('正文折成一行并截断：预览只占侧边栏一行', () => {
    seed();
    appendChatMessage(db, {
      sessionId: 's2',
      authorKind: 'user',
      content: '第一行\n第二行\t缩进',
    });
    expect(lastGroupMessage(db, 'g1')?.content).toBe('第一行 第二行 缩进');

    appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: 'a'.repeat(200) });
    const long = lastGroupMessage(db, 'g1')?.content ?? '';
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBe(121);
  });

  it('一句话没说过返回 undefined（界面据此显示空态）', () => {
    seed();
    expect(lastGroupMessage(db, 'g1')).toBeUndefined();
  });
});

/**
 * 迁移器级校验：上面几条用 `db.exec` 直接跑 SQL，绕过了真正的迁移执行器
 * （排序、_migrations 记账、事务包裹）。而线上跑的是执行器 —— 这里补一条，
 * 免得「raw SQL 能跑、执行器跑不起来」这种差异漏到用户机器上。
 */
describe('迁移 016+017 经真实执行器跑通', () => {
  it('全新库跑完全部迁移后，chat_group 有公告列且可写入', () => {
    const fresh = initDatabase({
      dbPath: join(dir, 'fresh.db'),
      migrationsDir: join(__dirname, '../../migrations'),
    });
    try {
      const cols = fresh
        .prepare('PRAGMA table_info(chat_group)')
        .all()
        .map((r) => (r as { name: string }).name);
      expect(cols).toContain('announcement');
      const g = createChatGroup(fresh, { id: 'g1', name: 'G', announcement: '公告' });
      expect(g.announcement).toBe('公告');
    } finally {
      fresh.close();
    }
  });
});

/**
 * 未读位点（迁移 021）。
 *
 * 2026-11-30 用户实测：群内已有多条 Agent 消息，列表上没有红点，点进去才发现。
 * 根因是数据层没有「读到哪了」的记录（只有群活动时间 updated_at）。
 * 这一组用例锁住判定口径里最容易写错的四处：
 *
 * 1. 只算 AI —— 自己刚发的一句不该让自己亮红点；
 * 2. **逐条比较**而不是只看最后一条 —— 最后一句若是自己发的，
 *    前面 Agent 的话仍是未读（只看最后一条会把整段未读吃掉）；
 * 3. 从来没过账（空串位点）时，所有 AI 发言都算未读；
 * 4. 推进位点后已读，之后再有 AI 发言再次未读。
 */
describe('迁移 021：未读位点与红点判定', () => {
  beforeEach(() => apply016());

  function seed(): void {
    createChatGroup(db, { id: 'g1', name: 'G' });
    createChatSession(db, { id: 's1', groupId: 'g1', title: 'T1' });
  }

  /** 插一条消息并把时间钉死（CURRENT_TIMESTAMP 只到秒，同一秒内无法区分先后） */
  function say(kind: 'user' | 'agent', at: string, content: string): void {
    const row = appendChatMessage(db, { sessionId: 's1', authorKind: kind, content });
    db.prepare('UPDATE chat_message SET created_at = ? WHERE id = ?').run(at, row.id);
  }

  it('从未读过 + 有过 AI 发言 → 未读（空串位点小于任何时间）', () => {
    seed();
    say('agent', '2026-11-30 10:00:00', '接口改完了');
    expect(hasUnreadAgentMessage(db, 'g1', getChatGroup(db, 'g1')?.last_read_at ?? '')).toBe(true);
  });

  it('只有自己发言 → 不算未读', () => {
    seed();
    say('user', '2026-11-30 10:00:00', '我先说一句');
    expect(hasUnreadAgentMessage(db, 'g1', '')).toBe(false);
  });

  it('最后一条是自己发的，前面 Agent 的发言仍算未读（逐条比较）', () => {
    seed();
    say('agent', '2026-11-30 10:00:00', '方案我写好了');
    say('user', '2026-11-30 10:05:00', '我看看');
    expect(hasUnreadAgentMessage(db, 'g1', '2026-11-30 09:59:00')).toBe(true);
  });

  it('推进已读位点后未读消失，之后的 AI 发言再次触发', () => {
    seed();
    say('agent', '2026-11-30 10:00:00', '旧消息');
    markChatGroupRead(db, 'g1', '2026-11-30 10:01:00');
    expect(getChatGroup(db, 'g1')?.last_read_at).toBe('2026-11-30 10:01:00');
    expect(hasUnreadAgentMessage(db, 'g1', '2026-11-30 10:01:00')).toBe(false);

    say('agent', '2026-11-30 10:02:00', '新消息');
    expect(hasUnreadAgentMessage(db, 'g1', '2026-11-30 10:01:00')).toBe(true);
  });

  it('位点按群隔离：读过 g1 不影响 g2', () => {
    createChatGroup(db, { id: 'g2', name: 'G2' });
    createChatSession(db, { id: 's2', groupId: 'g2', title: 'T2' });
    appendChatMessage(db, {
      sessionId: 's2',
      authorKind: 'agent',
      content: '另一个群的发言',
    });
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    expect(hasUnreadAgentMessage(db, 'g2', '')).toBe(true);
  });
});
