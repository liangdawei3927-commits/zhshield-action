/**
 * 撤回一轮时连带清理轮次记录（摘要 + 账本 + 备份目录）。
 *
 * ## 为什么要清
 *
 * 撤回删的是**消息区间**（用户发言 → 下一条用户发言之前）。摘要与账本是
 * 另外两张表，不跟着删就会留下两张错位的证据：
 *
 * - 界面上有一张卡，而它描述的那几条发言已经不在了；
 * - `.zhshield/chat-ledgers/<round>/files/` 里的备份永远留着，
 *   而用户已经把这轮撤了 —— 磁盘上多出一份他不知道的副本。
 *
 * ## 为什么清理失败不能拖垮撤回
 *
 * 用户的心智是「把这句话收回来」。消息已经删掉了，此时因为一张附属表写不进去
 * 就把整个动作判成失败，会让他看到「撤回失败」而消息其实没了 —— 比留着
 * 一张孤儿卡更糟。所以每步各自吞掉异常，只留日志。
 *
 * ## 为什么单独一个文件
 *
 * `chat-session-ipc.ts` 已经贴着 400 行门禁，而这段含三条不同表的清理 +
 * 一次磁盘删除，与「会话增删读改」不是一回事。
 */
import { deleteChatRoundStepsByRounds, deleteChatRoundStepsBySession, listChatWriteRounds } from '@zh/db';
import { removeRoundBackup } from './chat-write-ledger';

/**
 * 库句柄类型从 `@zh/db` 的入参反推：desktop 不直接依赖 better-sqlite3
 * （与 `chat-round-summary.ts` 同一口径）。
 */
type Db = NonNullable<Parameters<typeof listChatWriteRounds>[0]>;

/**
 * 按锚点清掉一轮的全部记录。
 *
 * `roundIds` 必须在删消息**之前**取（`listRoundIdsByAnchor`）——
 * 删完之后摘要行就没了，也就查不到该清哪几个备份目录。
 *
 * 非摘要表的入口（`chat:deleteSession`）走另一条路：那边按 session_id 清，
 * 见 `deleteChatRoundSummaries` 的注释。
 */
export function purgeRoundRecords(
  db: Db,
  roundIds: readonly string[],
  deleteSummaries: (db: Db, anchor: number) => number,
  anchor: number,
): void {
  if (roundIds.length === 0) {
    // 没有摘要行（迁移前的旧轮次）也要按锚点删一遍：万一有孤儿行
    safe(() => deleteSummaries(db, anchor));
    return;
  }

  // 备份目录要先查 projectPath —— 它只存在于账本行里，摘要行没存
  const projectPaths = projectPathOfRounds(db, roundIds);

  safe(() => deleteSummaries(db, anchor));

  // 步骤流与摘要同生命周期（27 号稿 M2）：撤回之后界面上不能再回看
  // 一轮已经不存在的「施工过程」，否则它就成了一段无主的证据
  safe(() => deleteChatRoundStepsByRounds(db, roundIds));

  for (const [roundId, projectPath] of projectPaths) {
    // 账本行与备份目录一起清：只删行会让备份变成「没人认识的文件」
    safe(() => db.prepare('DELETE FROM chat_write_round WHERE id = ?').run(roundId));
    if (projectPath !== null) {
      void removeRoundBackup(projectPath, roundId);
    }
  }
}

/** 这批轮次各自的 projectPath；没有账本的轮次不在结果里 */
function projectPathOfRounds(db: Db, roundIds: readonly string[]): Array<[string, string | null]> {
  return (
    db
      .prepare(
        `SELECT id, project_path FROM chat_write_round
          WHERE id IN (${roundIds.map(() => '?').join(',')})`,
      )
      .all(...roundIds) as Array<{ id: string; project_path: string }>
  ).map((r) => [r.id, r.project_path]);
}

/** 清理是附属动作：失败只留日志，绝不冒到撤回流程上去 */
function safe(fn: () => unknown): void {
  try {
    fn();
  } catch (e) {
    console.warn('[chat] 撤回时清理轮次记录失败：', e instanceof Error ? e.message : e);
  }
}

/**
 * 会话被删时清该会话的全部轮次记录。
 *
 * 与撤回不同，这里按 session_id 一次清干净：会话没了，它下面的每一轮
 * 都没有留着的意义。备份目录同理由磁盘上移除。
 */
export function purgeSessionRoundRecords(db: Db, sessionId: string): void {
  const rounds = safeValue(() => listChatWriteRounds(db, sessionId, Number.MAX_SAFE_INTEGER)) ?? [];
  safe(() => db.prepare('DELETE FROM chat_write_round WHERE session_id = ?').run(sessionId));
  // 会话都没了，它的步骤流没有留着的意义（27 号稿 M2）
  safe(() => deleteChatRoundStepsBySession(db, sessionId));
  for (const r of rounds) {
    void removeRoundBackup(r.project_path, r.id);
  }
}

/** 读一次，失败返回 undefined（清理路径上「读不到」等于「没什么要清的」） */
function safeValue<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
