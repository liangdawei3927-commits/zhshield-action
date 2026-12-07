/**
 * 轮次任务卡的读取侧 IPC（25 号稿 §4.1）。
 *
 * ## 为什么要单独一个模块
 *
 * `chat-ledger.ts` 已经有 `chat:listWriteRounds` / `chat:undoWriteRound`，
 * 但它只讲「改动账本」这一件事（文件清单 + 撤销）。任务卡还要拼上轮次摘要
 * （状态 / 结论 / 待办 / 花费），那是迁移 027 才有的东西。塞进那个文件会让
 * 它同时背「账本」与「摘要」两条线，而两者的读者与变更频率不同。
 *
 * ## 为什么在主进程 join，而不是给渲染层两个 IPC
 *
 * 「这一轮能不能撤销」的判据依赖账本的 `status` 与 `unavailable_reason`。
 * 渲染层各写一遍必然与 `chat:undoWriteRound` 的拒绝条件漂移，
 * 症状是「按钮亮着，点下去才被告知不能撤销」。
 */
import { ipcMain } from 'electron';
import {
  countChatRoundSteps,
  getChatWriteRound,
  listChatRoundSteps,
  listChatRoundSummaries,
  listChatWriteFiles,
  listChatWriteRounds,
  parseRoundTodos,
  type ChatRoundStatus,
  type ChatRoundStepCounts,
  type ChatRoundStepRow,
  type ChatRoundSummaryRow,
  type ChatWriteFileRow,
  type ChatWriteRoundRow,
} from '@zh/db';
import { requireDbReady } from '../ipc-context';
import type {
  RoundCardFile,
  RoundCardView,
  RoundStepView,
} from '../../src/agent-chat/chat-contract';
import { normalizeSessionMode, type ChatSessionMode } from '../../src/agent-chat/chat-session-mode';

/** 一次最多回多少轮：与 `listChatWriteRounds` 同值，避免一个长会话撑大 IPC 载荷 */
const CARD_LIMIT = 20;

/** 库里那一列的字符串 → 契约里的四态；认不出来一律按 done（不制造假故障） */
function normalizeStatus(raw: string): ChatRoundStatus {
  return raw === 'aborted' || raw === 'all_failed' || raw === 'unavailable' ? raw : 'done';
}

/** 结论列的字符串 → 契约里的五态；认不出来当「没结论」 */
function normalizeSignal(raw: string | null): RoundCardView['signal'] {
  if (
    raw === 'task_done' ||
    raw === 'task_continue' ||
    raw === 'verdict_pass' ||
    raw === 'verdict_fail'
  ) {
    return raw;
  }
  return null;
}

/**
 * 账本的一行文件 → 卡片里的一行。
 *
 * `agentName` 在主进程查不到人名（账本只存 key）—— 调用方传进来一张
 * key → name 的表，由它决定显示什么。查不到就缺省，不猜。
 */
function toCardFile(
  row: ChatWriteFileRow,
  round: ChatWriteRoundRow,
  nameOf: (key: string) => string | undefined,
): RoundCardFile {
  return {
    path: row.path,
    changeKind: row.change_kind,
    agentName: row.agent_key ? nameOf(row.agent_key) : undefined,
    addedLines: row.added_lines ?? undefined,
    removedLines: row.removed_lines ?? undefined,
    // 轮次已撤销才算「退回原状」：单个文件的 restored_at 只在撤销成功时写，
    // 而没退成的那些也留着 NULL —— 正是界面要区分的那一类
    restored: round.status === 'undone' && row.restored_at !== null,
  };
}

/**
 * 整轮能不能撤销 + 为什么不能。
 *
 * 判据与 `chat:undoWriteRound` 的拒绝顺序逐条对齐（那边先查存在、再查已撤销、
 * 再查 unavailable、最后查有没有文件）。改这一处就要同步改那一处。
 */
function undoabilityOf(
  round: ChatWriteRoundRow | undefined,
  files: readonly ChatWriteFileRow[],
): { undoable: boolean; reason?: string } {
  if (!round) return { undoable: false, reason: '这一轮没有改动账本（未修改任何文件）' };
  if (round.status === 'undone') return { undoable: false, reason: '这一轮已经撤销过' };
  if (round.unavailable_reason !== null) {
    return { undoable: false, reason: `这一轮开始时没能留下备份：${round.unavailable_reason}` };
  }
  if (files.length === 0) return { undoable: false, reason: '这一轮没有记录任何改动' };
  return { undoable: true };
}

/** 把摘要行 + 账本行拼成一张卡 */
function toCard(
  summary: ChatRoundSummaryRow,
  parts: {
    round: ChatWriteRoundRow | undefined;
    files: readonly ChatWriteFileRow[];
    counts: ChatRoundStepCounts;
  },
  nameOf: (key: string) => string | undefined,
): RoundCardView {
  const { round, files, counts } = parts;
  const cardFiles = files.map((f) => toCardFile(f, round ?? emptyRound(summary.round_id), nameOf));
  // 合计行数：只要有**一个**文件测不出来，合计就不显示 —— 否则会让用户
  // 以为「合计比实际少」是这一轮改得少，而真实原因是某个文件是二进制
  const measurable = cardFiles.filter(
    (f) => f.addedLines !== undefined && f.removedLines !== undefined,
  );
  const allMeasurable = measurable.length === cardFiles.length && cardFiles.length > 0;
  const { undoable, reason } = undoabilityOf(round, files);

  return {
    roundId: summary.round_id,
    round: summary.round_seq,
    mode: normalizeSessionMode(summary.mode) as ChatSessionMode,
    status: normalizeStatus(summary.status),
    signal: normalizeSignal(summary.signal),
    signalNote: summary.signal_note ?? undefined,
    todos: parseRoundTodos(summary.todos),
    changedFiles: summary.changed_files,
    addedLines: allMeasurable ? measurable.reduce((n, f) => n + (f.addedLines ?? 0), 0) : undefined,
    removedLines: allMeasurable
      ? measurable.reduce((n, f) => n + (f.removedLines ?? 0), 0)
      : undefined,
    costUsd: summary.cost_usd,
    tokens: summary.tokens,
    createdAt: summary.started_at,
    endedAt: summary.ended_at ?? undefined,
    userMessageId: summary.user_message_id ?? undefined,
    files: cardFiles,
    // 步骤计数来自迁移 028；旧库没有这张表时 counts 为 0，卡片不显示该段
    stepCount: counts.steps,
    commandCount: counts.commands,
    undoable,
    undoBlockedReason: reason,
  };
}

/**
 * 没有账本时的占位轮次行。
 *
 * 只读轮次（规划档、或没绑项目目录）有摘要但没有账本，而 `toCardFile`
 * 需要 `round.status` 判「是否已撤销」。造一行 status='done' 是安全的：
 * 那种轮次本来就没有文件可撤销。
 */
function emptyRound(roundId: string): ChatWriteRoundRow {
  return {
    id: roundId,
    session_id: '',
    project_path: '',
    base_commit: null,
    status: 'done',
    unavailable_reason: null,
    file_count: 0,
    created_at: '',
    undone_at: null,
  };
}

/**
 * 组装某会话的轮次任务卡（新→旧）。
 *
 * ## 为什么两套数据分开查再按 id 对齐
 *
 * 摘要表与账本表没有外键（它们各自演进，见迁移 027 文件头），所以两边
 * 各查一次、再按 `round_id` 对齐，比 LEFT JOIN 更好读也更好测。
 * 摘要表是「有一张卡」的唯一依据：账本里有一行但摘要缺了（迁移前的旧轮次）
 * 不该冒出一张讲不清「干了什么」的卡。
 */
export function buildRoundCards(
  db: NonNullable<Awaited<ReturnType<typeof requireDbReady>>>,
  sessionId: string,
  nameOf: (key: string) => string | undefined,
  limit = CARD_LIMIT,
): RoundCardView[] {
  const summaries = listChatRoundSummaries(db, sessionId, limit);
  // 账本按会话一次取全（同样有上限），再按 id 索引：逐轮各查一次会在
  // 20 轮时变成 20 次 SQL，而它们本来就都在同一张表里
  const ledgerById = new Map(listChatWriteRounds(db, sessionId, limit).map((r) => [r.id, r]));
  // 步骤计数同理一次查全：收起态只显示数字，明细在展开时另走 IPC
  const stepCounts = countChatRoundSteps(db, summaries.map((s) => s.round_id));

  return summaries.map((s) => {
    const round = ledgerById.get(s.round_id);
    const files = round ? listChatWriteFiles(db, round.id) : [];
    // 摘要里有、账本里没有时 `getChatWriteRound` 也是空的 —— 两条路一致
    return toCard(
      s,
      {
        round: round ?? getChatWriteRound(db, s.round_id),
        files,
        counts: stepCounts.get(s.round_id) ?? { steps: 0, commands: 0, files: 0 },
      },
      nameOf,
    );
  });
}

export function registerChatRoundCardsIpc(): void {
  ipcMain.handle('chat:listRoundCards', async (_event, payload: unknown) => {
    const db = await requireDbReady();
    if (!db) return { ok: false as const, error: '数据库不可用' };

    const p = payload as { sessionId?: unknown; limit?: unknown } | null;
    const sessionId = typeof p?.sessionId === 'string' ? p.sessionId.trim() : '';
    if (sessionId === '') return { ok: false as const, error: '会话 id 无效' };

    const limit =
      typeof p?.limit === 'number' && Number.isFinite(p.limit) && p.limit > 0
        ? Math.min(Math.floor(p.limit), CARD_LIMIT)
        : CARD_LIMIT;

    // 归属名字：账本只存 agent key，界面要显示人名
    const nameOf = agentNameResolver(db, sessionId);
    return { ok: true as const, cards: buildRoundCards(db, sessionId, nameOf, limit) };
  });

  // 展开某一张卡的「过程」时才拉明细（迁移 028）：收起态只需要计数
  ipcMain.handle('chat:listRoundSteps', async (_event, payload: unknown) => {
    const db = await requireDbReady();
    if (!db) return { ok: false as const, error: '数据库不可用' };

    const p = payload as { roundId?: unknown } | null;
    const roundId = typeof p?.roundId === 'string' ? p.roundId.trim() : '';
    if (roundId === '') return { ok: false as const, error: '轮次 id 无效' };

    const rows = listChatRoundSteps(db, roundId);
    // 显示名按行里的会话查；一行都没有时不必再为名字开一次查询
    const nameOf = rows[0]
      ? agentNameResolver(db, rows[0].session_id)
      : () => undefined as string | undefined;
    return { ok: true as const, steps: rows.map((r) => toStepView(r, nameOf)) };
  });
}

/** 库里的一步 → 契约里的一步；脏枚举按 other / unknown 归一 */
function toStepView(row: ChatRoundStepRow, nameOf: (key: string) => string | undefined): RoundStepView {
  const kind = row.kind;
  return {
    stepId: row.step_id,
    seq: row.seq,
    agentKey: row.agent_key,
    agentName: nameOf(row.agent_key),
    provider: row.provider,
    kind:
      kind === 'read' || kind === 'edit' || kind === 'run' || kind === 'search' ? kind : 'other',
    detail: row.detail,
    status: row.status === 'ok' || row.status === 'fail' ? row.status : 'unknown',
    exitCode: row.exit_code ?? undefined,
    durationMs: row.duration_ms ?? undefined,
    addedLines: row.added_lines ?? undefined,
    removedLines: row.removed_lines ?? undefined,
    fileCount: row.file_count ?? undefined,
    outputTail: row.output_tail === '' ? undefined : row.output_tail,
    diffExcerpt: row.diff_excerpt === '' ? undefined : row.diff_excerpt,
  };
}

/** 从会话的参与者表里查显示名；查不到返回 undefined（不猜） */
function agentNameResolver(
  db: NonNullable<Awaited<ReturnType<typeof requireDbReady>>>,
  sessionId: string,
): (key: string) => string | undefined {
  const rows = db
    .prepare('SELECT agent_key, name FROM chat_agent WHERE session_id = ?')
    .all(sessionId) as Array<{ agent_key: string; name: string }>;
  const byKey = new Map(rows.map((r) => [r.agent_key, r.name]));
  return (key) => byKey.get(key);
}
