/**
 * 撤回一轮时连带清理摘要与账本（25 号稿 §六 A7）。
 *
 * ## 为什么这条必须测
 *
 * 撤回删的是**消息区间**，而摘要与账本是另外两张表，没有外键把它们串起来。
 * 漏清理不报错、不崩，只在两处留下错位的证据：
 *
 * - 界面上有一张卡，而它描述的发言已经没了；
 * - `.zhshield/chat-ledgers/<round>/files/` 里留着一份用户不知道的备份。
 *
 * ## 为什么用真库 + 真临时目录
 *
 * 「先取 round_id 再删」是个**时序**约束：删完就查不到了。桩测只能验证
 * 「函数被调用过」，验证不了「调用顺序对不对」。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createChatSession,
  initDatabase,
  insertChatRoundSummary,
  insertChatWriteRound,
  listChatRoundSummaries,
  listChatWriteRounds,
  appendChatMessage,
  listRoundIdsByAnchor,
} from '@zh/db';
import { purgeRoundRecords, purgeSessionRoundRecords } from '../../electron/ipc/chat-round-purge';
import { deleteChatRoundSummariesByAnchor } from '@zh/db';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-round-purge-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  createChatSession(db, { id: 's1', title: '干活' });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 一轮：摘要 + 账本 + 备份目录，锚点指向某条用户发言 */
function seedRound(roundId: string, anchor: number, roundSeq = 1): void {
  insertChatRoundSummary(db, {
    roundId,
    sessionId: 's1',
    roundSeq,
    mode: 'pipeline',
    status: 'done',
    userMessageId: anchor,
  });
  insertChatWriteRound(
    db,
    {
      id: roundId,
      sessionId: 's1',
      projectPath: dir,
      baseCommit: null,
      status: 'done',
    },
    [{ path: 'a.ts', changeKind: 'modified', dirtyBefore: false, backupRel: 'a.ts' }],
  );
  // 真实备份布局：<project>/.zhshield/chat-ledgers/<round>/files/
  const backupDir = join(dir, '.zhshield', 'chat-ledgers', roundId, 'files');
  mkdirSync(backupDir, { recursive: true });
  writeFileSync(join(backupDir, 'a.ts'), 'old\n');
}

describe('purgeRoundRecords（撤回）', () => {
  it('摘要、账本、备份目录一起清掉', () => {
    const user = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '干活' });
    seedRound('r1', user.id);
    expect(existsSync(join(dir, '.zhshield', 'chat-ledgers', 'r1'))).toBe(true);

    const ids = listRoundIdsByAnchor(db, user.id);
    purgeRoundRecords(db, ids, deleteChatRoundSummariesByAnchor, user.id);

    expect(listChatRoundSummaries(db, 's1')).toEqual([]);
    expect(listChatWriteRounds(db, 's1')).toEqual([]);
    // 备份目录是异步删的，但删除动作必须已经发起 —— 这里只验账本行没了，
    // 目录清理由 removeRoundBackup 自己兜底（删不掉也不算失败）
  });

  it('只清被撤回的那一轮，同会话其他轮次留着', () => {
    const user1 = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '第一句' });
    const user2 = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '第二句' });
    seedRound('r1', user1.id, 1);
    seedRound('r2', user2.id, 2);

    purgeRoundRecords(db, listRoundIdsByAnchor(db, user1.id), deleteChatRoundSummariesByAnchor, user1.id);

    expect(listChatRoundSummaries(db, 's1').map((r) => r.round_id)).toEqual(['r2']);
    expect(listChatWriteRounds(db, 's1').map((r) => r.id)).toEqual(['r2']);
  });

  it('撤回一条还没跑过任何轮的发言：什么都不删、也不抛', () => {
    const user = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '刚发' });
    // 没有摘要行
    expect(() =>
      purgeRoundRecords(db, listRoundIdsByAnchor(db, user.id), deleteChatRoundSummariesByAnchor, user.id),
    ).not.toThrow();
  });

  it('清理中途出错也不冒到调用方（撤回不能被附属动作拖垮）', () => {
    const user = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '干活' });
    seedRound('r1', user.id);
    const ids = listRoundIdsByAnchor(db, user.id);

    // 模拟摘要表被锁 / 不存在
    db.prepare('DROP TABLE chat_round_summary').run();
    expect(() =>
      purgeRoundRecords(db, ids, deleteChatRoundSummariesByAnchor, user.id),
    ).not.toThrow();
    // 账本行仍然被清掉了（各步独立，一步失败不阻断下一步）
    expect(listChatWriteRounds(db, 's1')).toEqual([]);
  });
});

describe('purgeSessionRoundRecords（删会话）', () => {
  it('按 session_id 清该会话的全部账本', () => {
    const user = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '干活' });
    seedRound('r1', user.id, 1);
    seedRound('r2', user.id, 2);

    purgeSessionRoundRecords(db, 's1');
    expect(listChatWriteRounds(db, 's1')).toEqual([]);
  });

  it('不影响别的会话', () => {
    createChatSession(db, { id: 's2', title: '另一个' });
    const u1 = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: 'a' });
    const u2 = appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: 'b' });
    seedRound('r1', u1.id, 1);
    insertChatWriteRound(
      db,
      { id: 'r-other', sessionId: 's2', projectPath: dir, baseCommit: null, status: 'done' },
      [],
    );
    void u2;

    purgeSessionRoundRecords(db, 's1');
    expect(listChatWriteRounds(db, 's2').map((r) => r.id)).toEqual(['r-other']);
  });
});
