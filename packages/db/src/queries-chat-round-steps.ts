/**
 * 每轮工具步骤（迁移 028）——「它每一步做了什么」的持久层（27 号稿 M2）。
 *
 * ## 与轮次摘要的分工
 *
 * `chat_round_summary` 回答「这一轮成没成、改了几个文件、花了多少」；
 * 本模块回答「这一轮的每一步是什么、成没成、输出了什么」。两者共用
 * `round_id` 对齐，撤回时一起清（见 `chat-round-purge.ts`）。
 *
 * ## 为什么写入失败不抛
 *
 * 步骤流是**附加价值**：库写不进去时这一轮照常收尾，只是界面上少一段
 * 过程。与 027 摘要、018 账本吞掉落库失败同一纪律 —— 已经等了半分钟的
 * 一轮不该因为一张附属表写失败而以红字收场。
 *
 * ## 为什么批量写
 *
 * 一轮最多 200 步，逐条 INSERT 会让主进程事件循环被挤占（better-sqlite3
 * 是同步的）。调用方（`chat-round-steps.ts`）按 250ms 合并 flush，一次
 * 事务写多行；这里只提供「批量入口 + 尽力而为」。
 */
import type Database from 'better-sqlite3';

/** 五类归一化动作（与主进程 `ToolCall.kind` 同形） */
export type ChatRoundStepKind = 'read' | 'edit' | 'run' | 'search' | 'other';

/** 结果三态：unknown = 通道不回报，界面画灰点（见迁移 028 文件头） */
export type ChatRoundStepStatus = 'ok' | 'fail' | 'unknown';

export interface ChatRoundStepRow {
  step_id: string;
  round_id: string;
  session_id: string;
  round_seq: number;
  seq: number;
  agent_key: string;
  provider: string;
  kind: ChatRoundStepKind;
  tool_raw: string | null;
  detail: string;
  status: ChatRoundStepStatus;
  exit_code: number | null;
  duration_ms: number | null;
  added_lines: number | null;
  removed_lines: number | null;
  file_count: number | null;
  output_tail: string;
  diff_excerpt: string;
  created_at: string;
}

/** 写入一行的「身份」部分（camelCase；列名留在这里，调用方不碰 SQL） */
export interface ChatRoundStepIdentity {
  stepId: string;
  roundId: string;
  sessionId: string;
  roundSeq: number;
  seq: number;
  agentKey: string;
  provider: string;
  kind: ChatRoundStepKind;
  toolRaw?: string | null;
  detail: string;
}

/**
 * 写入一行的「结果」部分。
 *
 * 与身份拆成两段：两者来源不同（身份来自开始事件，结果来自结束事件），
 * 拆开后写入器可以先落身份、后补结果，也让跨包类型镜像的重复窗口断开。
 */
export interface ChatRoundStepOutcome {
  status?: ChatRoundStepStatus;
  exitCode?: number | null;
  outputTail?: string;
  addedLines?: number | null;
  removedLines?: number | null;
  durationMs?: number | null;
  diffExcerpt?: string;
  fileCount?: number | null;
}

export type InsertChatRoundStepParams = ChatRoundStepIdentity & ChatRoundStepOutcome;

/** 批量写入：整批成败一致（事务），失败返回 false（理由见文件头） */
export function insertChatRoundSteps(
  db: Database.Database,
  rows: readonly InsertChatRoundStepParams[],
): boolean {
  if (rows.length === 0) return true;
  try {
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO chat_round_step
         (step_id, round_id, session_id, round_seq, seq, agent_key, provider,
          kind, tool_raw, detail, status, exit_code, duration_ms,
          added_lines, removed_lines, file_count, output_tail, diff_excerpt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const write = db.transaction((items: readonly InsertChatRoundStepParams[]) => {
      for (const p of items) {
        stmt.run(
          p.stepId,
          p.roundId,
          p.sessionId,
          p.roundSeq,
          p.seq,
          p.agentKey,
          p.provider,
          p.kind,
          p.toolRaw ?? null,
          p.detail,
          p.status ?? 'unknown',
          p.exitCode ?? null,
          p.durationMs ?? null,
          p.addedLines ?? null,
          p.removedLines ?? null,
          p.fileCount ?? null,
          p.outputTail ?? '',
          p.diffExcerpt ?? '',
        );
      }
    });
    write(rows);
    return true;
  } catch {
    return false;
  }
}

/** 读一轮的全部步骤（按 seq 升序；界面自己决定怎么展示） */
export function listChatRoundSteps(
  db: Database.Database,
  roundId: string,
): ChatRoundStepRow[] {
  return db
    .prepare(
      `SELECT * FROM chat_round_step WHERE round_id = ? ORDER BY seq ASC`,
    )
    .all(roundId) as ChatRoundStepRow[];
}

/** 一轮的步骤计数：收起态只显示数字，不必把 200 条明细全塞进 IPC */
export interface ChatRoundStepCounts {
  steps: number;
  commands: number;
  files: number;
}

/**
 * 批量计数（一次查询覆盖多轮）。
 *
 * `files` 用 `COUNT(DISTINCT detail)` 估「改过几个文件」：同一文件被编辑
 * 多次只算一个；读 / 查的 detail 可能撞上同名路径，故只统计 edit 类。
 */
export function countChatRoundSteps(
  db: Database.Database,
  roundIds: readonly string[],
): Map<string, ChatRoundStepCounts> {
  const out = new Map<string, ChatRoundStepCounts>();
  if (roundIds.length === 0) return out;
  try {
    const rows = db
      .prepare(
        `SELECT round_id,
                COUNT(*) AS steps,
                SUM(CASE WHEN kind = 'run' THEN 1 ELSE 0 END) AS commands,
                COUNT(DISTINCT CASE WHEN kind = 'edit' THEN detail END) AS files
           FROM chat_round_step
          WHERE round_id IN (${roundIds.map(() => '?').join(',')})
          GROUP BY round_id`,
      )
      .all(...roundIds) as Array<{
      round_id: string;
      steps: number;
      commands: number;
      files: number;
    }>;
    for (const r of rows) {
      out.set(r.round_id, {
        steps: Number(r.steps) || 0,
        commands: Number(r.commands) || 0,
        files: Number(r.files) || 0,
      });
    }
  } catch {
    // 表不存在 / 查询失败：卡片上没有步数，不影响这一轮的任何结论
  }
  return out;
}

/** 撤回一轮时按 round_id 清（与摘要、账本同生命周期） */
export function deleteChatRoundStepsByRounds(
  db: Database.Database,
  roundIds: readonly string[],
): number {
  if (roundIds.length === 0) return 0;
  const stmt = db.prepare(
    `DELETE FROM chat_round_step WHERE round_id IN (${roundIds.map(() => '?').join(',')})`,
  );
  return stmt.run(...roundIds).changes;
}

/** 删除会话时按 session_id 一次清干净 */
export function deleteChatRoundStepsBySession(
  db: Database.Database,
  sessionId: string,
): number {
  return db.prepare('DELETE FROM chat_round_step WHERE session_id = ?').run(sessionId).changes;
}

/**
 * 保留期裁剪：只留最近 `keepRounds` 轮（含当前轮）。
 *
 * 在关轮时调用一次。用 `round_seq <= 当前轮 - 保留轮数` 而不是按时间：
 * 时间口径会让一个放了一周没动的会话在下次开轮时突然丢历史，
 * 用户看不出为什么。轮次口径与「最近 30 轮」的产品承诺一致。
 */
export function trimChatRoundSteps(
  db: Database.Database,
  sessionId: string,
  currentRound: number,
  keepRounds = 30,
): number {
  if (keepRounds <= 0) return 0;
  const cutoff = currentRound - keepRounds;
  if (cutoff <= 0) return 0;
  return db
    .prepare('DELETE FROM chat_round_step WHERE session_id = ? AND round_seq <= ?')
    .run(sessionId, cutoff).changes;
}
