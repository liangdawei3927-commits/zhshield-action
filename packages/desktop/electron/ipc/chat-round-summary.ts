/**
 * 轮次任务卡摘要的写入侧（25 号稿 §三）。
 *
 * ## 为什么单独一个文件
 *
 * `chat-round.ts` 已经 678 行（门禁阈值 400）。摘要是「附加价值」，
 * 不该让那个文件再长一截 —— 与 `chat-round-ledger.ts` 从它里面拆出来是同一
 * 理由：这一层只依赖 db 与轮次 id，与「怎么开一轮、怎么调度」无关。
 *
 * ## 为什么写入失败一律吞掉
 *
 * 与 `chat-round-ledger.ts` 同一纪律：数据库写不进去（磁盘满 / 表锁）时，
 * 正确的行为是「这一轮照常结束，只是界面上少一张卡」，而不是让用户已经等了
 * 几十秒的讨论以一条红色错误收场。`@zh/db` 的写入口本身已经返回布尔、不抛；
 * 本层再兜一层 `try`，是为了防「库里没建表」这类会让 prepare 直接抛的形态。
 *
 * ## 为什么结论要分两次写
 *
 * `TASK:` / `VERDICT:` 的解析发生在**策略层**（要不要再跑一轮是策略，
 * 不是执行器的事实），时刻晚于执行器收尾。所以执行器先把状态、待办、花费
 * 写进去，策略层随后只补结论 —— `updateChatRoundOutcome` 只更新给出的字段，
 * 正是为这条时序设计的。
 */
import {
  insertChatRoundSummary,
  latestUserMessageId,
  updateChatRoundOutcome,
  type ChatRoundSignal,
  type ChatRoundStatus,
  type RoundTodoItem,
} from '@zh/db';
import type { ChatSessionMode } from '../../src/agent-chat/chat-session-mode';
import { parseTaskSignal, type TaskSignal } from '../../src/agent-chat/chat-task';
import { parseVerdict, type VerdictSignal } from '../../src/agent-chat/chat-pipeline';

/**
 * 库句柄的类型从 `@zh/db` 的入参反推。
 *
 * desktop 不直接依赖 `better-sqlite3`（它是 db 包的内部实现），直接
 * `import type Database from 'better-sqlite3'` 会报 TS2307 —— 与
 * `chat-round-ledger.ts` 取 `insertChatWriteRound` 入参的做法同一口径。
 */
type Db = NonNullable<Parameters<typeof insertChatRoundSummary>[0]>;

/** 一轮开始的入参：只要求「能定位这一轮」的最小集合 */
export interface BeginRoundSummaryArgs {
  db: Db;
  roundId: string;
  sessionId: string;
  round: number;
  mode: ChatSessionMode;
}

/**
 * 开轮时就落一行摘要。
 *
 * ## 为什么在开轮时写，而不是收尾时一次性写
 *
 * 应用崩溃 / 进程被杀时，这一轮就完全没有记录 —— 用户看到的是「我发了句话，
 * 界面上什么都没有」。开轮先写一行 `status='done'`、`ended_at` 为 NULL，
 * 收尾时再封口；没有封口的那一行就是「这一轮没走完」的凭证，卡片能如实
 * 说「未收尾」，而不是凭空消失。
 *
 * 失败静默返回 false（见文件头）。
 */
export function beginRoundSummary(args: BeginRoundSummaryArgs): boolean {
  const { db, roundId, sessionId, round, mode } = args;
  try {
    return insertChatRoundSummary(db, {
      roundId,
      sessionId,
      roundSeq: round,
      mode,
      status: 'done',
      // 锚点在这里查一次：撤回时按它连带清理（见 `latestUserMessageId` 的注释）
      userMessageId: latestUserMessageId(db, sessionId),
    });
  } catch {
    return false;
  }
}

/** 收尾时要写进去的东西 */
export interface FinishRoundSummaryArgs {
  db: Db;
  roundId: string;
  status: ChatRoundStatus;
  costUsd: number;
  tokens: number;
  changedFiles: number;
  /** 最后一份待办快照；缺省 = 本轮没报过待办（不写，保持库里的空串） */
  todos?: readonly RoundTodoItem[];
}

/** 收尾封口：状态、花费、改动数、待办。结论由策略层随后补（见文件头） */
export function finishRoundSummary(args: FinishRoundSummaryArgs): boolean {
  const { db, roundId, status, costUsd, tokens, changedFiles, todos } = args;
  try {
    return updateChatRoundOutcome(db, roundId, {
      status,
      extraCostUsd: costUsd,
      extraTokens: tokens,
      changedFiles,
      ...(todos === undefined ? {} : { todos }),
    });
  } catch {
    return false;
  }
}

/**
 * 把执行者自报的任务信号翻成库里的结论。
 *
 * `unknown` → `null`：解析失败不写一个「未知」枚举值。对用户来说
 * 「没有结论」和「结论未知」是同一件事，多一个值只会让界面多一个分支。
 */
export function taskSignalToOutcome(task: TaskSignal): {
  signal: ChatRoundSignal | null;
  signalNote: string | null;
} {
  if (task.status === 'done') return { signal: 'task_done', signalNote: null };
  if (task.status === 'continue') {
    return { signal: 'task_continue', signalNote: task.nextStep ?? null };
  }
  return { signal: null, signalNote: null };
}

/** 把审查者的验收结论翻成库里的结论；`unknown` → `null`（同上） */
export function verdictSignalToOutcome(v: VerdictSignal): {
  signal: ChatRoundSignal | null;
  signalNote: string | null;
} {
  if (v.kind === 'pass') return { signal: 'verdict_pass', signalNote: null };
  if (v.kind === 'fail') return { signal: 'verdict_fail', signalNote: v.reason ?? null };
  return { signal: null, signalNote: null };
}

/**
 * 策略层的一次回写：解析 `TASK:` / `VERDICT:` 并落库。
 *
 * ## 为什么按模式二选一，而不是两个都试着解析
 *
 * 执行档读 `TASK:`，流水线读 `VERDICT:` —— 同一条发言里两者不会同时出现
 * （提示词里明确要求「不要两个都写」）。两个都试，会让执行者正文里偶然
 * 出现 `VERDICT:` 时被当成验收结论。
 *
 * ## 为什么讨论三档什么都不写
 *
 * 它们没有「结论标记」这回事，`round-phase` 的 `note` 已经承载了收敛判定。
 * 硬塞一个 signal 只会让卡片上出现一句模型没说过的话。
 *
 * 收在这里而不是留在 `chat-autorounds.ts`：那个文件要管循环、预算、交接、
 * 收敛四条线，再挂一段「怎么把结论翻译成库里的枚举」就吞掉了卡片以外的东西。
 */
export function recordRoundOutcomeFromMarks(args: {
  db: Db;
  roundId: string;
  mode: ChatSessionMode | undefined;
  /** 本轮最后一段有效发言（标记在它末尾） */
  lastStatement: string;
  aborted: boolean;
  extraCostUsd?: number;
}): boolean {
  const { db, roundId, mode, lastStatement, aborted, extraCostUsd } = args;
  // 被中止的轮次没有可信的结论：发言可能只落了一半，末尾那句标记未必是最终自评
  if (aborted) return false;
  const outcome =
    mode === 'execute'
      ? taskSignalToOutcome(parseTaskSignal(lastStatement))
      : mode === 'pipeline'
        ? verdictSignalToOutcome(parseVerdict(lastStatement))
        : { signal: null, signalNote: null };
  return recordRoundOutcome({
    db,
    roundId,
    signal: outcome.signal,
    signalNote: outcome.signalNote,
    extraCostUsd,
  });
}

/** 策略层回写结论；`extraCostUsd` 用来把收敛判定者那一笔算进这一轮 */
export function recordRoundOutcome(args: {
  db: Db;
  roundId: string;
  signal: ChatRoundSignal | null;
  signalNote: string | null;
  extraCostUsd?: number;
  extraTokens?: number;
}): boolean {
  const { db, roundId, signal, signalNote, extraCostUsd, extraTokens } = args;
  try {
    return updateChatRoundOutcome(db, roundId, {
      signal,
      signalNote,
      extraCostUsd,
      extraTokens,
    });
  } catch {
    return false;
  }
}
