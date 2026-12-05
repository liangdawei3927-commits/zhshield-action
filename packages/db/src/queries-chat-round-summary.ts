/**
 * 每一轮的「任务卡」摘要（迁移 027）——「这次会话干了什么」的持久层。
 *
 * ## 与改动账本的分工
 *
 * `queries-chat-ledger.ts` 只回答「改了什么、能不能退回去」。它不知道这一轮
 * 有没有结论、待办做到第几项、花了多少钱。本模块补上这三样，两者用同一个
 * `round_id` 对齐（迁移 027 文件头有完整理由）。
 *
 * ## 为什么写入失败不能抛
 *
 * 摘要是**附加价值**，不是讨论的必要环节。数据库写不进去（磁盘满 / 表锁）时
 * 正确的行为是「这一轮照常结束，只是界面上少一张卡」，而不是让用户已经等了
 * 几十秒的讨论以一条红色错误收场 —— 与 `chat-round-ledger.ts` 吞掉落库失败
 * 同一纪律。所以本模块的所有写入口都返回布尔，不抛。
 *
 * ## 待办为什么存 JSON 字符串
 *
 * 与 019 存附件同一取舍：待办是**全量快照**，只用于展示最后一版，不存在
 * 「查询所有待办」「跨轮复用」的用法。解析一律过 `parseRoundTodos`，腐坏的
 * JSON 按「没报过待办」处理 —— 一份读不出来的待办比没有更让人困惑。
 */
import type Database from 'better-sqlite3';
import { parseJsonArrayColumn, serializeJsonArrayColumn } from './json-column';

/** 一轮的结局四态（理由见迁移 027 文件头） */
export type ChatRoundStatus = 'done' | 'aborted' | 'all_failed' | 'unavailable';

/** 执行者的收尾结论 / 审查者的验收结论；NULL 表示这一轮没给出结论 */
export type ChatRoundSignal =
  | 'task_done'
  | 'task_continue'
  | 'verdict_pass'
  | 'verdict_fail';

/** 待办的一条（与 `chat-events-type.ts` 的 todo-list 载荷同形） */
export interface RoundTodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface ChatRoundSummaryRow {
  round_id: string;
  session_id: string;
  round_seq: number;
  mode: string;
  status: ChatRoundStatus;
  signal: ChatRoundSignal | null;
  signal_note: string | null;
  /** JSON 数组；`''` = 本轮没报过待办 */
  todos: string;
  changed_files: number;
  cost_usd: number;
  tokens: number;
  user_message_id: number | null;
  started_at: string;
  /** NULL = 没走完收尾（进程被杀 / 应用崩溃） */
  ended_at: string | null;
}

export interface InsertChatRoundSummaryParams {
  roundId: string;
  sessionId: string;
  /** 第几轮 / 第几步，口径同 `chat_session.round_seq` */
  roundSeq: number;
  mode: string;
  status: ChatRoundStatus;
  /** 撤回这一轮时的清理锚点（见迁移 027 文件头） */
  userMessageId?: number | null;
  startedAt?: string | null;
}

/** 收尾时要补的结论项；缺省字段不动（不是写成 NULL） */
export interface ChatRoundOutcomePatch {
  signal?: ChatRoundSignal | null;
  signalNote?: string | null;
  todos?: readonly RoundTodoItem[];
  changedFiles?: number;
  /** 累加：收敛判定者那一笔也要算进这一轮的花费 */
  extraCostUsd?: number;
  extraTokens?: number;
  status?: ChatRoundStatus;
}

/** 结论备注的长度上限：与 `parseTaskSignal` / `parseVerdict` 里截断的长度一致 */
const NOTE_MAX = 200;

/**
 * 落一行轮次摘要。
 *
 * 返回 false 表示没写进去（已吞掉异常，见文件头）。调用方据此决定「这张卡
 * 会不会出现」，但**不该**因为 false 而中止这一轮的任何后续动作。
 */
export function insertChatRoundSummary(
  db: Database.Database,
  p: InsertChatRoundSummaryParams,
): boolean {
  try {
    db.prepare(
      `INSERT OR REPLACE INTO chat_round_summary
         (round_id, session_id, round_seq, mode, status, user_message_id, started_at)
       VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
    ).run(
      p.roundId,
      p.sessionId,
      p.roundSeq,
      p.mode,
      p.status,
      p.userMessageId ?? null,
      p.startedAt ?? null,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 收尾：补结论、待办、花费，并把 `ended_at` 封上。
 *
 * 用「只更新给出的字段」而不是整行覆盖：策略层（`chat-autorounds.ts`）解析出
 * `TASK:` / `VERDICT:` 的时刻晚于执行器收尾，两处都要写同一行。整行覆盖会让
 * 后写的一方把前一方刚记下的待办与行数抹掉。
 */
export function updateChatRoundOutcome(
  db: Database.Database,
  roundId: string,
  patch: ChatRoundOutcomePatch,
): boolean {
  const sets: string[] = [];
  const args: Array<string | number | null> = [];

  // 显式判 undefined 而不是判真值：`null` 是「明确没有结论」，要能写进去
  if (patch.signal !== undefined) {
    sets.push('signal = ?');
    args.push(patch.signal);
  }
  if (patch.signalNote !== undefined) {
    sets.push('signal_note = ?');
    args.push(patch.signalNote === null ? null : patch.signalNote.slice(0, NOTE_MAX));
  }
  if (patch.todos !== undefined) {
    sets.push('todos = ?');
    args.push(serializeRoundTodos(patch.todos));
  }
  if (patch.changedFiles !== undefined) {
    sets.push('changed_files = ?');
    args.push(patch.changedFiles);
  }
  // 花费是累加语义：收敛判定者在策略层才算得出来，用赋值会把它冲掉
  if (patch.extraCostUsd !== undefined && patch.extraCostUsd !== 0) {
    sets.push('cost_usd = cost_usd + ?');
    args.push(patch.extraCostUsd);
  }
  if (patch.extraTokens !== undefined && patch.extraTokens !== 0) {
    sets.push('tokens = tokens + ?');
    args.push(patch.extraTokens);
  }
  if (patch.status !== undefined) {
    sets.push('status = ?');
    args.push(patch.status);
  }
  // 收尾封口：只有真的写了一项时才封，否则「什么都没改」的行也会被标成已结束
  if (sets.length > 0) {
    sets.push('ended_at = CURRENT_TIMESTAMP');
  } else {
    return false;
  }

  try {
    db.prepare(`UPDATE chat_round_summary SET ${sets.join(', ')} WHERE round_id = ?`).run(
      ...args,
      roundId,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 列出某会话的轮次摘要（新→旧）。
 *
 * `limit` 默认 20，与 `listChatWriteRounds` 同值：一个会话跑到 40 步时全量拉
 * 会让 IPC 载荷过大，而用户实际只会回看最近几轮。
 */
export function listChatRoundSummaries(
  db: Database.Database,
  sessionId: string,
  limit = 20,
): ChatRoundSummaryRow[] {
  return db
    .prepare(
      `SELECT * FROM chat_round_summary WHERE session_id = ?
        ORDER BY round_seq DESC, started_at DESC, round_id DESC LIMIT ?`,
    )
    .all(sessionId, limit) as ChatRoundSummaryRow[];
}

/**
 * 本会话最近一条用户发言的 id —— 轮次摘要的撤回锚点。
 *
 * ## 为什么由库里查，而不是一路传下来
 *
 * 一轮的「起点」在语义上就是**最近那条用户发言**：用户发起的轮次是它，
 * 之后每一个自动续跑的轮次也仍然是它（自动轮期间不会出现新的用户发言）。
 * 让调用方（`chat.ts` / 自动续跑 / 交接确认三条路径）各传一份，等于把同一个
 * 判据写三遍，而三条路径里漏一条，撤回时就会漏删一层摘要卡。
 *
 * 查一次的成本可以忽略：`chat_message` 按 `(session_id, seq)` 有序，这一条
 * 是索引上的倒序首行。
 *
 * 返回 null = 还没有任何用户发言（理论上不会发生：摘要是在一轮跑完后才写的），
 * 此时摘要不记锚点，撤回清理也就碰不到它 —— 宁可漏删也不能误删别的轮次。
 */
export function latestUserMessageId(
  db: Database.Database,
  sessionId: string,
): number | null {
  const row = db
    .prepare(
      `SELECT id FROM chat_message
        WHERE session_id = ? AND author_kind = 'user'
        ORDER BY seq DESC, id DESC LIMIT 1`,
    )
    .get(sessionId) as { id: number } | undefined;
  return row?.id ?? null;
}

/** 取某一轮的摘要（撤销后刷新单张卡时用） */
export function getChatRoundSummary(
  db: Database.Database,
  roundId: string,
): ChatRoundSummaryRow | undefined {
  return db.prepare('SELECT * FROM chat_round_summary WHERE round_id = ?').get(roundId) as
    | ChatRoundSummaryRow
    | undefined;
}

/**
 * 撤回一轮发言时，按锚点取出要连带清掉的 round_id。
 *
 * 必须先取再删：账本的备份目录清理（`removeRoundBackup`）需要这些 id，
 * 而删完之后就查不到了。
 */
export function listRoundIdsByAnchor(
  db: Database.Database,
  userMessageId: number,
): string[] {
  return (
    db
      .prepare('SELECT round_id FROM chat_round_summary WHERE user_message_id = ?')
      .all(userMessageId) as Array<{ round_id: string }>
  ).map((r) => r.round_id);
}

/** 撤回一轮发言后，按锚点删掉对应摘要（不删会话的其他轮次） */
export function deleteChatRoundSummariesByAnchor(
  db: Database.Database,
  userMessageId: number,
): number {
  return db
    .prepare('DELETE FROM chat_round_summary WHERE user_message_id = ?')
    .run(userMessageId).changes;
}

/**
 * 会话被删时一并清摘要。
 *
 * 与 `deleteChatSessionsByIds` 的显式清理同一模式：会话与摘要之间没有外键
 * （摘要不引用 `chat_session`，因为账本那套是独立于会话表演进的），
 * 所以必须显式删一遍，否则留下指向已消失会话的孤儿行。
 */
export function deleteChatRoundSummaries(db: Database.Database, sessionId: string): number {
  return db.prepare('DELETE FROM chat_round_summary WHERE session_id = ?').run(sessionId).changes;
}

/** 待办序列化成库里那一列的口径；空列表写成 `''`（与附件同一口径） */
export function serializeRoundTodos(todos: readonly RoundTodoItem[]): string {
  return serializeJsonArrayColumn(
    todos.map((t) => ({ content: t.content, status: t.status })),
  );
}

/**
 * 解析库里那一列；腐坏 / 形状不对一律按「没报过待办」处理。
 *
 * 与 `parseChatAttachments` 同一纪律（解析骨架在 `json-column.ts`）：
 * 读的时候一律过滤，绝不让 `JSON.parse` 的异常冒到渲染层 —— 一条脏数据
 * 不该让整张卡炸掉。
 */
export function parseRoundTodos(raw: string | null | undefined): RoundTodoItem[] {
  return parseJsonArrayColumn(raw, isRoundTodoItem).map((x) => ({
    content: x.content,
    status: x.status,
  }));
}

/** 逐条校验：状态必须是三个已知值之一，认不出来就整条丢弃 */
function isRoundTodoItem(x: unknown): x is RoundTodoItem {
  if (typeof x !== 'object' || x === null) return false;
  const t = x as RoundTodoItem;
  return (
    typeof t.content === 'string' &&
    (t.status === 'pending' || t.status === 'in_progress' || t.status === 'completed')
  );
}
