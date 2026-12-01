/**
 * 参与者角色的持久化（真实 SQLite + 真实迁移 015 → 016 → 022）。
 *
 * 这一层最值得测的三处，错了都会「看起来能用」：
 *
 * 1. **022 在存量库上能加列且默认 executor**：存量参与者过去是按整轮
 *    统一权限跑的，迁移若把它们默认成 reviewer，用户升级后会发现
 *    「Agent 忽然不能改文件了」，而这完全看不出与迁移有关。
 * 2. **两张成员表都会存角色**：只写一张的话，改群配置生效、当前会话不生效，
 *    排查时想不到是两张表不同步。
 * 3. **更新角色是原地更新**：插成两条会在群里出现两个同名成员。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createChatSession, listChatAgents, upsertChatAgent } from '../queries-chat';
import { createChatGroup, listChatGroupMembers, upsertChatGroupMember } from '../queries-chat-groups';

let dir: string;
let db: Database.Database;

function apply(name: string): void {
  db.exec(readFileSync(join(__dirname, '../../migrations', name), 'utf-8'));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-chat-role-'));
  db = new Database(join(dir, 'test.db'));
  apply('015_chat_sessions.sql');
  apply('016_chat_groups.sql');
  // 017 给 chat_group 加了 announcement：少了它，`createChatGroup` 报
  // `no column named announcement`（位置在 INSERT，看不出是缺迁移）
  apply('017_chat_group_announcement.sql');
  apply('019_chat_message_attachments.sql');
  apply('022_chat_agent_role.sql');
  // 025 给 chat_group 加了 kind：`listChatGroups` 会按它过滤
  apply('025_chat_group_kind.sql');
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const base = {
  provider: 'claude',
  name: 'Claude',
  duty: '',
  systemPrompt: '',
};

describe('迁移 022：角色列', () => {
  it('两张成员表都有 role 列，缺省为 executor', () => {
    db.prepare(
      `INSERT INTO chat_session (id, title, total_cost_usd) VALUES ('s1', 't', 0)`,
    ).run();
    db.prepare(
      `INSERT INTO chat_agent (session_id, agent_key, name, duty, system_prompt)
       VALUES ('s1', 'claude', 'Claude', '', '')`,
    ).run();
    const agent = db.prepare('SELECT role FROM chat_agent WHERE agent_key = ?').get('claude') as {
      role: string;
    };
    expect(agent.role).toBe('executor');

    const group = createChatGroup(db, { id: 'g1', name: 'g' });
    db.prepare(
      `INSERT INTO chat_group_member (group_id, agent_key, name, duty, system_prompt)
       VALUES (?, 'claude', 'Claude', '', '')`,
    ).run(group.id);
    const member = db
      .prepare('SELECT role FROM chat_group_member WHERE group_id = ?')
      .get(group.id) as { role: string };
    expect(member.role).toBe('executor');
  });
});

describe('会话参与者：角色往返', () => {
  it('写入 reviewer 后读回仍是 reviewer', () => {
    const session = createChatSession(db, { id: 's1', title: 't' });
    upsertChatAgent(db, {
      ...base,
      sessionId: session.id,
      agentKey: 'claude',
      role: 'reviewer',
    });
    const agents = listChatAgents(db, session.id);
    expect(agents.map((a) => a.role)).toEqual(['reviewer']);
  });

  it('省略角色时按 executor 写入（旧调用方行为不变）', () => {
    const session = createChatSession(db, { id: 's1', title: 't' });
    upsertChatAgent(db, { ...base, sessionId: session.id, agentKey: 'claude' });
    expect(listChatAgents(db, session.id).map((a) => a.role)).toEqual(['executor']);
  });

  it('改角色是原地更新，不会插出第二个成员', () => {
    const session = createChatSession(db, { id: 's1', title: 't' });
    upsertChatAgent(db, { ...base, sessionId: session.id, agentKey: 'claude', role: 'executor' });
    upsertChatAgent(db, { ...base, sessionId: session.id, agentKey: 'claude', role: 'advisor' });
    const rows = db.prepare('SELECT role FROM chat_agent WHERE session_id = ?').all(session.id);
    expect(rows).toEqual([{ role: 'advisor' }]);
  });
});

describe('组成员：角色往返', () => {
  it('写入 advisor 后读回仍是 advisor', () => {
    const group = createChatGroup(db, { id: 'g1', name: 'g' });
    upsertChatGroupMember(db, { ...base, groupId: group.id, agentKey: 'claude', role: 'advisor' });
    const members = listChatGroupMembers(db, group.id);
    expect(members.map((m) => m.role)).toEqual(['advisor']);
  });
});
