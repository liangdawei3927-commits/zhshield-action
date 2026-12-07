/**
 * 轮次步骤流的数据层（27 号稿 M2，迁移 028）。
 *
 * ## 为什么必须真库
 *
 * 断言全是 SQL 行为：批量插入会不会整批回滚、计数里 `COUNT(DISTINCT)` 的
 * 口径、按轮 / 按会话删除、保留期按 round_seq 裁。桩测只能验「调了函数」，
 * 而这里真正的坑是「语句写错但函数照常返回」。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDatabase } from '../connection';
import {
  countChatRoundSteps,
  deleteChatRoundStepsByRounds,
  deleteChatRoundStepsBySession,
  insertChatRoundSteps,
  listChatRoundSteps,
  trimChatRoundSteps,
  type InsertChatRoundStepParams,
} from '../queries-chat-round-steps';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-round-steps-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 造一行最小可用的步骤 */
function row(over: Partial<InsertChatRoundStepParams> = {}): InsertChatRoundStepParams {
  return {
    stepId: 'step-1',
    roundId: 'r1',
    sessionId: 's1',
    roundSeq: 1,
    seq: 1,
    agentKey: 'claude',
    provider: 'claude',
    kind: 'run',
    detail: 'pnpm test',
    status: 'ok',
    ...over,
  };
}

describe('chat_round_step 写入与读取', () => {
  it('批量写入后按 seq 升序读出，字段原样保留', () => {
    insertChatRoundSteps(db, [
      row({ stepId: 'b', seq: 2, kind: 'edit', detail: 'src/b.ts', status: 'unknown' }),
      row({ stepId: 'a', seq: 1, status: 'fail', exitCode: 2, durationMs: 1200 }),
    ]);
    const got = listChatRoundSteps(db, 'r1');
    expect(got.map((r) => r.step_id)).toEqual(['a', 'b']);
    expect(got[0]).toMatchObject({
      status: 'fail',
      exit_code: 2,
      duration_ms: 1200,
    });
    expect(got[1].status).toBe('unknown');
  });

  it('同一 stepId 重写是覆盖而非追加（开始态与结果合并成一行）', () => {
    insertChatRoundSteps(db, [row({ outputTail: '' })]);
    insertChatRoundSteps(db, [row({ status: 'fail', outputTail: 'boom' })]);
    const got = listChatRoundSteps(db, 'r1');
    expect(got).toHaveLength(1);
    expect(got[0].status).toBe('fail');
    expect(got[0].output_tail).toBe('boom');
  });

  it('空批次视为成功，不碰库', () => {
    expect(insertChatRoundSteps(db, [])).toBe(true);
    expect(listChatRoundSteps(db, 'r1')).toHaveLength(0);
  });
});

describe('chat_round_step 计数', () => {
  it('步数 / 命令数 / 改过几个文件（同一文件多次编辑只算一个）', () => {
    insertChatRoundSteps(db, [
      row({ stepId: 'a', detail: 'pnpm test' }),
      row({ stepId: 'b', kind: 'edit', detail: 'src/a.ts' }),
      row({ stepId: 'c', kind: 'edit', detail: 'src/a.ts' }),
      row({ stepId: 'd', kind: 'edit', detail: 'src/b.ts' }),
      // 读/查的同名 detail 不算「改过的文件」
      row({ stepId: 'e', kind: 'read', detail: 'src/a.ts' }),
    ]);
    const counts = countChatRoundSteps(db, ['r1']);
    expect(counts.get('r1')).toEqual({ steps: 5, commands: 1, files: 2 });
  });

  it('多轮一次查全；没有步骤的轮次不出现条目', () => {
    insertChatRoundSteps(db, [
      row({ stepId: 'a', roundId: 'r1', roundSeq: 1 }),
      row({ stepId: 'b', roundId: 'r2', roundSeq: 2, kind: 'read', detail: 'README.md' }),
    ]);
    const counts = countChatRoundSteps(db, ['r1', 'r2', 'r3']);
    expect(counts.get('r1')?.steps).toBe(1);
    expect(counts.get('r2')?.steps).toBe(1);
    expect(counts.has('r3')).toBe(false);
  });

  it('空 id 列表直接返回空表，不拼出非法 SQL', () => {
    expect(countChatRoundSteps(db, []).size).toBe(0);
  });
});

describe('chat_round_step 清理', () => {
  it('按轮删除只删指定轮次', () => {
    insertChatRoundSteps(db, [
      row({ stepId: 'a', roundId: 'r1' }),
      row({ stepId: 'b', roundId: 'r2' }),
    ]);
    expect(deleteChatRoundStepsByRounds(db, ['r1'])).toBe(1);
    expect(listChatRoundSteps(db, 'r1')).toHaveLength(0);
    expect(listChatRoundSteps(db, 'r2')).toHaveLength(1);
  });

  it('按会话删除把该会话所有轮一次清掉', () => {
    insertChatRoundSteps(db, [
      row({ stepId: 'a', sessionId: 's1', roundId: 'r1' }),
      row({ stepId: 'b', sessionId: 's2', roundId: 'r2' }),
    ]);
    expect(deleteChatRoundStepsBySession(db, 's1')).toBe(1);
    expect(listChatRoundSteps(db, 'r1')).toHaveLength(0);
    expect(listChatRoundSteps(db, 'r2')).toHaveLength(1);
  });

  it('保留期按 round_seq 裁剪：只留最近 N 轮', () => {
    const rows: InsertChatRoundStepParams[] = [];
    for (let i = 1; i <= 5; i += 1) {
      rows.push(row({ stepId: `s${i}`, roundId: `r${i}`, roundSeq: i }));
    }
    insertChatRoundSteps(db, rows);
    const removed = trimChatRoundSteps(db, 's1', 5, 3);
    expect(removed).toBe(2);
    expect(listChatRoundSteps(db, 'r1')).toHaveLength(0);
    expect(listChatRoundSteps(db, 'r3')).toHaveLength(1);
    expect(listChatRoundSteps(db, 'r5')).toHaveLength(1);
  });
});
