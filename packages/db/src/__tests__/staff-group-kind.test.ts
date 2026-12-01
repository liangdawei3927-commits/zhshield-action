/**
 * 参谋群的数据层约束（17 号稿 §C.9 T1–T3）。
 *
 * ## 为什么这几条必须用真库测
 *
 * 这三条断言的都是 **SQL 行为**：「不带参数的全量读取会不会把参谋群扫进去」、
 * 「ensureStaffGroup 连调两次会不会建两个」。用桩测只能验证「我调用了某个函数」，
 * 而这类 bug 恰恰是「函数调了，但 WHERE 漏了一个分支」——桩测不出来。
 *
 * 用真 better-sqlite3 + 真迁移，跑一遍真实 schema。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDatabase } from '../connection';
import { createChatGroup, listChatGroups, getStaffGroup } from '../queries-chat-groups';
import { createChatSession, listChatSessions } from '../queries-chat';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-test-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('参谋群与项目群的分离（§C.3 / T1）', () => {
  it('不带参数的全量读取不包含参谋群', () => {
    createChatGroup(db, { id: 'p1', projectId: '/proj/a', name: '项目群' });
    createChatGroup(db, { id: 's1', projectId: null, name: '参谋', kind: 'staff' });

    const all = listChatGroups(db);
    expect(all.map((g) => g.id)).toEqual(['p1']);
  });

  it('按项目过滤时也不包含参谋群', () => {
    createChatGroup(db, { id: 'p1', projectId: '/proj/a', name: '项目群' });
    createChatGroup(db, { id: 's1', projectId: null, name: '参谋', kind: 'staff' });

    const scoped = listChatGroups(db, '/proj/a');
    expect(scoped.map((g) => g.id)).toEqual(['p1']);
  });

  it('会话列表同样排除参谋会话', () => {
    createChatGroup(db, { id: 'p1', projectId: '/proj/a', name: '项目群' });
    createChatGroup(db, { id: 's1', projectId: null, name: '参谋', kind: 'staff' });
    createChatSession(db, { id: 'sess-p', projectId: '/proj/a', groupId: 'p1', title: '项目话题' });
    createChatSession(db, { id: 'sess-s', projectId: null, groupId: 's1', title: '参谋话题' });

    expect(listChatSessions(db).map((s) => s.id)).toEqual(['sess-p']);
  });

  it('没有 group_id 的存量会话不会被 JOIN 丢掉', () => {
    // 016 之前的存量：group_id 为 NULL。INNER JOIN 会把它们静默吞掉——
    // 列表少几行，没人会报错，也没人会发现。
    createChatSession(db, { id: 'legacy', projectId: '/proj/a', groupId: null, title: '存量话题' });
    expect(listChatSessions(db).map((s) => s.id)).toEqual(['legacy']);
  });

  it('getStaffGroup 按 kind 取，取不到返回 undefined', () => {
    expect(getStaffGroup(db)).toBeUndefined();
    createChatGroup(db, { id: 's1', projectId: null, name: '参谋', kind: 'staff' });
    expect(getStaffGroup(db)?.id).toBe('s1');
  });
});

describe('createChatGroup 的 kind 默认值（不破坏存量）', () => {
  it('不传 kind 时落为 project', () => {
    const g = createChatGroup(db, { id: 'p1', projectId: '/proj/a', name: '项目群' });
    expect(g.kind).toBe('project');
  });
});
