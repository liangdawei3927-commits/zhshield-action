/**
 * 群聊写档的改动账本（迁移 018）——会话级可追溯与撤销的持久层。
 *
 * ## 与 `chat-write-audit.ts` 的分工
 *
 * 那个模块只做**事后检测**：轮前轮后 git 状态差集，把越界改动报给用户。
 * 它回答「有没有动不该动的」，但改不回去。本模块回答「怎么退回去」。
 *
 * ## 为什么落库而不是内存
 *
 * 与 `refactor-autofix-backup.ts` 同一条理由：用户关掉应用、隔天回来仍要能撤销。
 * 撤销入口必须是磁盘上可枚举的事实，不能是渲染层内存状态 —— 重启就消失的
 * 撤销按钮等于没有撤销。
 *
 * ## 为什么写入必须在一个事务里
 *
 * 一轮的「round 行 + N 个 file 行」是一个整体：只落了 round 行而 file 行缺一半，
 * 撤销时就会漏恢复文件；反过来只落 file 行则界面上找不到这一轮。
 * 单个 better-sqlite3 事务 + prepared insert，任一行失败整体回滚
 * （与 `batch.ts` 的批量写入同口径，也是 perf-gate 的 `no-serial-db-write` 要求）。
 */
import type Database from 'better-sqlite3';

/** 一轮写档的状态 */
export type ChatWriteRoundStatus = 'done' | 'undone' | 'unavailable';

/** 单个文件的改动类型 */
export type ChatWriteChangeKind = 'created' | 'modified' | 'deleted';

export interface ChatWriteRoundRow {
  id: string;
  session_id: string;
  project_path: string;
  /** 轮前 HEAD sha；NULL 表示仓库无提交或不可读 */
  base_commit: string | null;
  status: ChatWriteRoundStatus;
  unavailable_reason: string | null;
  file_count: number;
  created_at: string;
  undone_at: string | null;
}

export interface ChatWriteFileRow {
  id: number;
  round_id: string;
  path: string;
  change_kind: ChatWriteChangeKind;
  /** 0 / 1：轮前是否已有未提交改动 */
  dirty_before: number;
  backup_rel: string | null;
  /** 改动归属（迁移 024）；NULL = 旧账本或无法归属 */
  agent_key: string | null;
  /**
   * 这个文件加了几行 / 删了几行（迁移 027）。
   *
   * NULL = 测不出来：二进制、超出备份上限、或轮前没留备份（`backup_rel` 为 NULL
   * 时无从对比）。留空比猜一个数诚实 —— 卡片上不显示，而不是显示 `+0 −0`。
   */
  added_lines: number | null;
  removed_lines: number | null;
  restored_at: string | null;
}

export interface InsertChatWriteRoundParams {
  id: string;
  sessionId: string;
  projectPath: string;
  baseCommit: string | null;
  status: ChatWriteRoundStatus;
  unavailableReason?: string | null;
}

export interface InsertChatWriteFileParams {
  path: string;
  changeKind: ChatWriteChangeKind;
  dirtyBefore: boolean;
  /** 备份文件名；NULL 表示撤回原文要走 `base_commit` */
  backupRel: string | null;
  /**
   * 这个文件是哪位参与者改的；NULL = 无法归属（旧账本 / 多执行者未存逐人快照）。
   *
   * 宁可留空也不猜：账本是审计记录，猜错比留空更糟。
   */
  agentKey?: string | null;
  /**
   * 逐行 diff 的结果（迁移 027）。缺省 = 测不出来，写 NULL。
   *
   * 由 `chat-round-lines.ts` 拿轮前备份与当前文件算出；不给就留空 ——
   * 调用方（旧测试、跳过测量的路径）不必为了填满字段去跑一次 diff。
   */
  addedLines?: number | null;
  removedLines?: number | null;
}

/**
 * 落一轮账本：round 行 + 全部 file 行，单事务。
 *
 * 返回受影响行数，调用方据此判断「这一轮是否真的记上了」——
 * 干净的一轮（没有任何文件改动）不该写空账本，否则历史里会积一堆点不动的空轮次。
 */
export function insertChatWriteRound(
  db: Database.Database,
  round: InsertChatWriteRoundParams,
  files: readonly InsertChatWriteFileParams[],
): number {
  const insertRound = db.prepare(
    'INSERT INTO chat_write_round (id, session_id, project_path, base_commit, status, unavailable_reason, file_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insertFile = db.prepare(
    'INSERT INTO chat_write_file (round_id, path, change_kind, dirty_before, backup_rel, agent_key, added_lines, removed_lines) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );

  db.transaction(() => {
    insertRound.run(
      round.id,
      round.sessionId,
      round.projectPath,
      round.baseCommit,
      round.status,
      round.unavailableReason ?? null,
      files.length,
    );
    for (const f of files) {
      insertFile.run(
        round.id,
        f.path,
        f.changeKind,
        f.dirtyBefore ? 1 : 0,
        f.backupRel,
        f.agentKey ?? null,
        f.addedLines ?? null,
        f.removedLines ?? null,
      );
    }
  })();

  return files.length;
}

/** 列出某会话最近的账本（新→旧），供界面展示「可撤销的那几轮」 */
export function listChatWriteRounds(
  db: Database.Database,
  sessionId: string,
  limit = 20,
): ChatWriteRoundRow[] {
  return db
    .prepare(
      'SELECT * FROM chat_write_round WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    )
    .all(sessionId, limit) as ChatWriteRoundRow[];
}

/** 取一轮的文件明细（撤销时按此恢复） */
export function listChatWriteFiles(db: Database.Database, roundId: string): ChatWriteFileRow[] {
  return db
    .prepare('SELECT * FROM chat_write_file WHERE round_id = ? ORDER BY id ASC')
    .all(roundId) as ChatWriteFileRow[];
}

/** 取某一轮本身；不存在返回 undefined */
export function getChatWriteRound(
  db: Database.Database,
  roundId: string,
): ChatWriteRoundRow | undefined {
  return db.prepare('SELECT * FROM chat_write_round WHERE id = ?').get(roundId) as
    | ChatWriteRoundRow
    | undefined;
}

/**
 * 标记整轮已撤销，并把成功恢复的文件逐个打上时间戳。
 *
 * ## 为什么 `restored_at` 只落在真正恢复的那些
 *
 * 撤销可能部分成功（某个文件在轮中被外部删掉、或权限不足）。把整轮一刀
 * 标成 undone 会让界面显示「全部撤回了」，而用户再去 git diff 会发现还有残留 ——
 * 这正是本仓反复在注释里拒绝的那种「假开关」。
 *
 * 未恢复的文件保留 `restored_at = NULL`，界面据此列出「这几个没能退回去」。
 */
export function markChatWriteRoundUndone(
  db: Database.Database,
  roundId: string,
  restoredPaths: readonly string[],
): void {
  const markFile = db.prepare(
    'UPDATE chat_write_file SET restored_at = CURRENT_TIMESTAMP WHERE round_id = ? AND path = ?',
  );
  db.transaction(() => {
    for (const path of restoredPaths) markFile.run(roundId, path);
    db.prepare(
      'UPDATE chat_write_round SET status = ?, undone_at = CURRENT_TIMESTAMP WHERE id = ?',
    ).run('undone', roundId);
  })();
}

/** 会话被删时一并清账本（外键已 ON DELETE CASCADE 到 round，file 随 round 级联） */
export function deleteChatWriteRounds(db: Database.Database, sessionId: string): void {
  db.prepare('DELETE FROM chat_write_round WHERE session_id = ?').run(sessionId);
}
