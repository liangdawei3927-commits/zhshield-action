/**
 * `ensureStaffGroup` 的幂等与人格隔离（17 号稿 §C.9 T2 / T3）。
 *
 * ## 为什么 T3 必须存在
 *
 * `syncProviders` 会用 `BUILTIN_AGENTS` 的模板覆盖成员的 name / duty /
 * systemPrompt / role。参谋的人格是档案，不是 DeepSeek 那条通用群聊模板。
 * 一旦走错路径，参谋的人格会在**建群那一瞬间**被换掉，而且界面上
 * 看起来一切正常——用户只会觉得「这个参谋说话怎么跟别人一样」。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/zh-test-userdata' } }));

import { initDatabase } from '@zh/db';
import { listChatGroupMembers, getStaffGroup } from '@zh/db';
import { ensureStaffGroup, isStaffGroupId, STAFF_GROUP_ID } from '../../electron/ipc/staff-group';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-ensure-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('ensureStaffGroup（§C.2 / T2）', () => {
  it('连续调用两次只产生一个群、一个成员', () => {
    const a = ensureStaffGroup(db);
    const b = ensureStaffGroup(db);

    expect(a.id).toBe(b.id);
    expect(a.id).toBe(STAFF_GROUP_ID);
    expect(listChatGroupMembers(db, a.id)).toHaveLength(1);
  });

  it('第二次调用不修改已有字段（用户可能手工改过人格）', () => {
    const first = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET duty = ? WHERE group_id = ?').run(
      '用户自己改过的职责',
      first.id,
    );

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, first.id);
    expect(member?.duty).toBe('用户自己改过的职责');
  });

  it('建出来的是 staff 群，且不属于任何项目', () => {
    const g = ensureStaffGroup(db);
    expect(g.kind).toBe('staff');
    expect(g.project_id).toBeNull();
    expect(getStaffGroup(db)?.id).toBe(g.id);
  });
});

describe('参谋成员的人格与角色（T3 / T6）', () => {
  it('systemPrompt 不是 BUILTIN_AGENTS 里 deepseek 那条群聊模板', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    // deepseek 的内置模板以「你正在一个多模型群聊里」开头。参谋不该有这句：
    // 它不是在群里跟别的模型辩论，它是在跟一个人讲判断。
    expect(member?.system_prompt).not.toContain('你正在一个多模型群聊里');
    expect(member?.system_prompt).toContain('参谋');
  });

  it('角色是 advisor，且提示词明确要求「没有依据就说没有」', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    expect(member?.role).toBe('advisor');
    // 这一条是回测里唯一稳定的好行为，必须固化在提示词里
    expect(member?.system_prompt).toContain('档案里没有依据');
  });
});

describe('isStaffGroupId', () => {
  it('只对参谋群返回 true', () => {
    const staff = ensureStaffGroup(db);
    db.prepare('INSERT INTO chat_group (id, project_id, name, announcement) VALUES (?,?,?,?)').run(
      'p1',
      '/proj',
      '项目群',
      '',
    );

    expect(isStaffGroupId(db, staff.id)).toBe(true);
    expect(isStaffGroupId(db, 'p1')).toBe(false);
    expect(isStaffGroupId(db, null)).toBe(false);
    expect(isStaffGroupId(db, '不存在的群')).toBe(false);
  });
});
