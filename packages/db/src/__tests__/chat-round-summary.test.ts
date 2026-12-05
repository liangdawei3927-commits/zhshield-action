/**
 * 轮次任务卡摘要的数据层（25 号稿 §六 A1）。
 *
 * ## 为什么这一层必须用真库测
 *
 * 断言的全是 **SQL 行为**：迁移建没建出表与索引、`UPDATE` 只改给出的字段、
 * 花费是累加不是覆盖、按锚点删只删对应的那几轮。用桩只能验「我调了某个函数」，
 * 而这类缺陷恰恰是「函数调了，但 SET 写成了整行覆盖」—— 桩测不出来。
 *
 * ## 与账本测试分开的原因
 *
 * 账本（018/024）与摘要（027）是两张表、两个模块，混在一个文件里会让
 * 「哪条断言属于哪张表」看不清。这里只测摘要，账本的行数两列只验「能写能读」。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { initDatabase } from '../connection';
import {
  deleteChatRoundSummaries,
  deleteChatRoundSummariesByAnchor,
  getChatRoundSummary,
  insertChatRoundSummary,
  listChatRoundSummaries,
  listRoundIdsByAnchor,
  parseRoundTodos,
  serializeRoundTodos,
  updateChatRoundOutcome,
} from '../queries-chat-round-summary';
import { insertChatWriteRound, listChatWriteFiles } from '../queries-chat-ledger';
import { appendChatMessage, createChatSession } from '../queries-chat';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-round-summary-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 造一行最小可用的摘要 */
function seed(roundId: string, roundSeq: number, sessionId = 's1'): void {
  insertChatRoundSummary(db, {
    roundId,
    sessionId,
    roundSeq,
    mode: 'execute',
    status: 'done',
  });
}

describe('迁移 027（A1）', () => {
  it('建出 chat_round_summary 与两个索引', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chat_round_summary'")
      .all();
    expect(tables).toHaveLength(1);

    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='chat_round_summary' AND name LIKE 'idx_%'",
      )
      .all() as Array<{ name: string }>;
    expect(indexes.map((i) => i.name).sort()).toEqual([
      'idx_chat_round_summary_anchor',
      'idx_chat_round_summary_session',
    ]);
  });

  it('chat_write_file 新增两列，存量行读出来是 NULL（不是 0）', () => {
    const cols = db.prepare('PRAGMA table_info(chat_write_file)').all() as Array<{
      name: string;
    }>;
    const names = cols.map((c) => c.name);
    expect(names).toContain('added_lines');
    expect(names).toContain('removed_lines');

    // 不写行数 → 落成 NULL。若写成 0，卡片上会显示「+0 −0」，
    // 那是在声称「一行都没改」，与「测不出来」是两件事。
    insertChatWriteRound(
      db,
      {
        id: 'r-null',
        sessionId: 's1',
        projectPath: '/p',
        baseCommit: null,
        status: 'done',
      },
      [{ path: 'a.ts', changeKind: 'modified', dirtyBefore: false, backupRel: null }],
    );
    const [file] = listChatWriteFiles(db, 'r-null');
    expect(file?.added_lines).toBeNull();
    expect(file?.removed_lines).toBeNull();
  });

  it('行数能写进去并原样读回', () => {
    insertChatWriteRound(
      db,
      { id: 'r-lines', sessionId: 's1', projectPath: '/p', baseCommit: null, status: 'done' },
      [
        {
          path: 'a.ts',
          changeKind: 'modified',
          dirtyBefore: false,
          backupRel: 'a.ts',
          addedLines: 10,
          removedLines: 35,
        },
      ],
    );
    const [file] = listChatWriteFiles(db, 'r-lines');
    expect(file?.added_lines).toBe(10);
    expect(file?.removed_lines).toBe(35);
  });
});

/**
 * 升级路径：用 001–026 建一个「升级前」的库，写入存量账本行，再跑 027。
 *
 * 只测「全新建库」是不够的 —— 真实用户那边库里有存量数据，而 `ADD COLUMN`
 * 的默认值语义才是这里的风险点：写成 `DEFAULT 0` 会让每一张旧卡都显示
 * 「+0 −0」，那是在声称「一行都没改」。
 */
describe('从 026 升级到 027（A1 的升级路径）', () => {
  const MIGRATIONS = join(__dirname, '../../migrations');
  const preFiles = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f < '027')
    .sort();

  it('存量 chat_write_file 行加上两列后是 NULL，且摘要表为空', () => {
    const db2 = new Database(':memory:');
    try {
      db2.pragma('foreign_keys = ON');
      for (const f of preFiles) {
        db2.exec(readFileSync(join(MIGRATIONS, f), 'utf-8'));
      }
      // 升级前就存在的一轮账本
      db2
        .prepare(
          `INSERT INTO chat_write_round (id, session_id, project_path, base_commit, status, file_count)
           VALUES ('old', 's1', '/p', NULL, 'done', 1)`,
        )
        .run();
      db2
        .prepare(
          `INSERT INTO chat_write_file (round_id, path, change_kind, dirty_before, backup_rel)
           VALUES ('old', 'a.ts', 'modified', 0, 'a.ts')`,
        )
        .run();

      db2.exec(readFileSync(join(MIGRATIONS, '027_chat_round_summary.sql'), 'utf-8'));

      const old = db2.prepare("SELECT * FROM chat_write_file WHERE round_id='old'").get() as {
        added_lines: number | null;
        removed_lines: number | null;
      };
      expect(old.added_lines).toBeNull();
      expect(old.removed_lines).toBeNull();

      // 新表建出来了，且没有凭空生成任何行
      const rows = db2.prepare('SELECT COUNT(*) AS n FROM chat_round_summary').get() as { n: number };
      expect(rows.n).toBe(0);

      // 升级后新写的行能带上行数（新老并存的真实形态）
      db2
        .prepare(
          `INSERT INTO chat_write_file
             (round_id, path, change_kind, dirty_before, backup_rel, added_lines, removed_lines)
           VALUES ('old', 'b.ts', 'created', 0, NULL, 12, 0)`,
        )
        .run();
      const newer = db2
        .prepare("SELECT * FROM chat_write_file WHERE path='b.ts'")
        .get() as { added_lines: number; removed_lines: number };
      expect(newer.added_lines).toBe(12);
      expect(newer.removed_lines).toBe(0);
    } finally {
      db2.close();
    }
  });
});

describe('写入与读取', () => {
  it('新轮次默认没有结论、没有待办、没有收尾时间', () => {
    seed('r1', 1);
    const row = getChatRoundSummary(db, 'r1');
    expect(row?.status).toBe('done');
    expect(row?.signal).toBeNull();
    expect(row?.todos).toBe('');
    expect(row?.changed_files).toBe(0);
    expect(row?.ended_at).toBeNull();
  });

  it('列表按 round_seq 倒序（新的在前）', () => {
    seed('r1', 1);
    seed('r2', 2);
    seed('r3', 3);

    expect(listChatRoundSummaries(db, 's1').map((r) => r.round_id)).toEqual(['r3', 'r2', 'r1']);
  });

  it('列表只返回本会话，且遵守 limit', () => {
    seed('r1', 1, 's1');
    seed('r2', 2, 's2');
    seed('r3', 3, 's2');

    expect(listChatRoundSummaries(db, 's2').map((r) => r.round_id)).toEqual(['r3', 'r2']);
    expect(listChatRoundSummaries(db, 's2', 1).map((r) => r.round_id)).toEqual(['r3']);
  });

  it('同一个 round_id 重复插入是覆盖，不是报错', () => {
    seed('r1', 1);
    seed('r1', 1);
    expect(listChatRoundSummaries(db, 's1')).toHaveLength(1);
  });
});

describe('收尾回写（updateChatRoundOutcome）', () => {
  it('只更新给出的字段，不把没给的抹成 NULL', () => {
    seed('r1', 1);
    updateChatRoundOutcome(db, 'r1', {
      todos: [{ content: '补单测', status: 'in_progress' }],
      changedFiles: 3,
    });
    // 策略层后到，只补结论 —— 待办与文件数必须还在
    updateChatRoundOutcome(db, 'r1', { signal: 'task_done' });

    const row = getChatRoundSummary(db, 'r1');
    expect(row?.signal).toBe('task_done');
    expect(row?.changed_files).toBe(3);
    expect(parseRoundTodos(row?.todos)).toEqual([{ content: '补单测', status: 'in_progress' }]);
  });

  it('花费是累加，不是覆盖（收敛判定者那一笔不能冲掉执行器的）', () => {
    seed('r1', 1);
    updateChatRoundOutcome(db, 'r1', { extraCostUsd: 0.25, extraTokens: 100 });
    updateChatRoundOutcome(db, 'r1', { extraCostUsd: 0.75, extraTokens: 50 });

    const row = getChatRoundSummary(db, 'r1');
    expect(row?.cost_usd).toBeCloseTo(1.0, 6);
    expect(row?.tokens).toBe(150);
  });

  it('一次写完时把 ended_at 封上', () => {
    seed('r1', 1);
    updateChatRoundOutcome(db, 'r1', { signal: 'verdict_pass', status: 'done' });
    expect(getChatRoundSummary(db, 'r1')?.ended_at).not.toBeNull();
  });

  it('什么都没给时不写、也不封口', () => {
    seed('r1', 1);
    expect(updateChatRoundOutcome(db, 'r1', {})).toBe(false);
    expect(getChatRoundSummary(db, 'r1')?.ended_at).toBeNull();
  });

  it('signalNote 超长按 200 字截断（与解析侧的截断同口径）', () => {
    seed('r1', 1);
    updateChatRoundOutcome(db, 'r1', { signal: 'task_continue', signalNote: 'x'.repeat(500) });
    expect(getChatRoundSummary(db, 'r1')?.signal_note).toHaveLength(200);
  });

  it('显式传 null 能把结论清掉（与「没给」区分开）', () => {
    seed('r1', 1);
    updateChatRoundOutcome(db, 'r1', { signal: 'task_done' });
    updateChatRoundOutcome(db, 'r1', { signal: null });
    expect(getChatRoundSummary(db, 'r1')?.signal).toBeNull();
  });

  it('写不存在的 round_id 返回 true 但什么都不改（不抛）', () => {
    expect(updateChatRoundOutcome(db, 'nope', { signal: 'task_done' })).toBe(true);
    expect(getChatRoundSummary(db, 'nope')).toBeUndefined();
  });
});

describe('撤回与删除的清理口径（§六 A7）', () => {
  it('按锚点删只删对应的那几轮，其他轮次留着', () => {
    insertChatRoundSummary(db, {
      roundId: 'r1',
      sessionId: 's1',
      roundSeq: 1,
      mode: 'execute',
      status: 'done',
      userMessageId: 11,
    });
    // 自动续跑的轮次共用同一个锚点，删的时候要一起走
    insertChatRoundSummary(db, {
      roundId: 'r2',
      sessionId: 's1',
      roundSeq: 2,
      mode: 'execute',
      status: 'done',
      userMessageId: 11,
    });
    insertChatRoundSummary(db, {
      roundId: 'r3',
      sessionId: 's1',
      roundSeq: 3,
      mode: 'execute',
      status: 'done',
      userMessageId: 22,
    });

    expect(listRoundIdsByAnchor(db, 11).sort()).toEqual(['r1', 'r2']);
    expect(deleteChatRoundSummariesByAnchor(db, 11)).toBe(2);
    expect(listChatRoundSummaries(db, 's1').map((r) => r.round_id)).toEqual(['r3']);
  });

  it('锚点为 NULL 的轮次不会被任何一次撤回误删', () => {
    insertChatRoundSummary(db, {
      roundId: 'r1',
      sessionId: 's1',
      roundSeq: 1,
      mode: 'execute',
      status: 'done',
    });
    expect(listRoundIdsByAnchor(db, 11)).toEqual([]);
    expect(deleteChatRoundSummariesByAnchor(db, 11)).toBe(0);
    expect(listChatRoundSummaries(db, 's1')).toHaveLength(1);
  });

  it('删会话时按 session_id 清干净', () => {
    seed('r1', 1, 's1');
    seed('r2', 2, 's1');
    seed('r3', 1, 's2');

    expect(deleteChatRoundSummaries(db, 's1')).toBe(2);
    expect(listChatRoundSummaries(db, 's1')).toEqual([]);
    expect(listChatRoundSummaries(db, 's2')).toHaveLength(1);
  });
});

describe('待办序列化（A6 的前置）', () => {
  it('空列表写成空串而不是 []', () => {
    expect(serializeRoundTodos([])).toBe('');
  });

  it('往返一致', () => {
    const todos = [
      { content: '读 chat-round.ts', status: 'completed' as const },
      { content: '补单测', status: 'in_progress' as const },
    ];
    expect(parseRoundTodos(serializeRoundTodos(todos))).toEqual(todos);
  });

  it('腐坏 JSON 与形状不对都按「没报过待办」处理', () => {
    expect(parseRoundTodos('{不是 json')).toEqual([]);
    expect(parseRoundTodos('{"a":1}')).toEqual([]);
    expect(parseRoundTodos('')).toEqual([]);
    expect(parseRoundTodos(null)).toEqual([]);
    // 混进来的坏条目被剔掉，好的留下
    expect(
      parseRoundTodos('[{"content":"ok","status":"pending"},{"content":"no-status"},42]'),
    ).toEqual([{ content: 'ok', status: 'pending' }]);
  });
});

describe('与真实消息的配合', () => {
  it('锚点可以直接用 appendChatMessage 返回的 id', () => {
    const session = 'sess-1';
    // 会话行必须先存在：chat_message.session_id 有外键，直接插消息会报
    // FOREIGN KEY constraint failed（看不出是缺了会话）
    createChatSession(db, { id: session, projectId: null, groupId: null, title: '干活' });
    const user = appendChatMessage(db, { sessionId: session, authorKind: 'user', content: '干活' });
    insertChatRoundSummary(db, {
      roundId: 'r1',
      sessionId: session,
      roundSeq: 1,
      mode: 'execute',
      status: 'done',
      userMessageId: user.id,
    });
    expect(listRoundIdsByAnchor(db, user.id)).toEqual(['r1']);
  });
});
