/**
 * 轮内步骤写入器（27 号稿 M2）：把 `tool-progress` / `tool-result` 收进
 * `chat_round_step`，并负责保留期裁剪。
 *
 * ## 为什么单独一个模块
 *
 * 写入纪律（批量、吞错、脱敏已在解析层做过）与轮次调度是两件事；
 * `chat-round.ts` 已 678 行，不能再往里塞 SQL 与定时器。
 *
 * ## 为什么按 250ms 合并写
 *
 * better-sqlite3 是同步的：一轮 200 步若逐条 INSERT，会频繁打断主进程
 * 事件循环（IPC 推送、流式合并都在同一条线程上）。合并成小事务后，
 * 每 4 次 flush 才碰一次盘，界面线程的抖动明显减少。
 *
 * ## 为什么写入失败不重试到死
 *
 * 与摘要、账本同一纪律：写不进去时这一轮照常收尾，只是少一段过程。
 * 失败的脏行留在内存里等下一次 flush；`close()` 再试最后一次，
 * 仍失败就丢弃 —— 为了附属表无限重试会拖住已经结束的轮次。
 */
import {
  insertChatRoundSteps,
  trimChatRoundSteps,
  type ChatRoundStepKind,
  type InsertChatRoundStepParams,
} from '@zh/db';
import type { ToolCall, ToolCallResult } from '../agent-channels/types';

/** 每轮步骤上限：与渲染层 `PROGRESS_CAP` 的「一轮 200 步」口径一致 */
export const STEP_CAP_PER_ROUND = 200;

/** 会话保留轮数：与迁移 028 文件头的估算一致 */
export const STEP_KEEP_ROUNDS = 30;

type Db = NonNullable<Parameters<typeof insertChatRoundSteps>[0]>;

export interface StepWriter {
  /** 开始态：分配序号并排队写入（重复 stepId 直接忽略） */
  step: (agentKey: string, call: ToolCall) => void;
  /** 结果态：按 stepId 合并；找不到开始态时忽略（与界面同一容错） */
  result: (agentKey: string, result: ToolCallResult) => void;
  /** 关轮：清定时器、最后 flush 一次、裁剪超期轮次 */
  close: () => void;
}

interface Entry extends InsertChatRoundStepParams {
  /** 自上次成功写入后是否又变了 */
  dirty: boolean;
}

export interface StepWriterOpts {
  db: Db;
  sessionId: string;
  roundId: string;
  /** 第几轮（与摘要同口径） */
  round: number;
  /** agentKey → provider；查不到记空串（界面仍能显示名字，DB 只用于排查） */
  providers: ReadonlyMap<string, string>;
}

/** 归一化动作类型落在联合类型内；脏值退回 other（解析层理论上不会给脏值） */
function kindOf(kind: string): ChatRoundStepKind {
  return kind === 'read' || kind === 'edit' || kind === 'run' || kind === 'search'
    ? kind
    : 'other';
}

/** 把脏行一次性写成一个小事务；失败留脏等下一次 */
function flushDirty(db: Db, entries: Map<string, Entry>): void {
  const dirty = [...entries.values()].filter((e) => e.dirty);
  if (dirty.length === 0) return;
  const rows = dirty.map(({ dirty: _dirty, ...row }) => row);
  // 成败一致：整批写成功才清脏标记；失败留着下次再试（close 时放弃）
  if (!insertChatRoundSteps(db, rows)) return;
  for (const e of dirty) e.dirty = false;
}

/** 250ms 合并 flush：定时器已在就复用，避免每步都排一个 */
function scheduleFlush(
  clock: { timer: ReturnType<typeof setTimeout> | null },
  flush: () => void,
): void {
  if (clock.timer !== null) return;
  clock.timer = setTimeout(() => {
    clock.timer = null;
    flush();
  }, 250);
  // 定时器不应把应用「吊住」：窗口全关后进程理应能退出
  if (typeof clock.timer.unref === 'function') clock.timer.unref();
}

/** 开始态 → 一条待写的行 */
function stepEntry(input: {
  opts: StepWriterOpts;
  seq: number;
  agentKey: string;
  call: ToolCall;
  stepId: string;
}): Entry {
  const { opts, seq, agentKey, call, stepId } = input;
  return {
    stepId,
    roundId: opts.roundId,
    sessionId: opts.sessionId,
    roundSeq: opts.round,
    seq,
    agentKey,
    provider: opts.providers.get(agentKey) ?? '',
    kind: kindOf(call.kind),
    toolRaw: call.raw ?? null,
    detail: call.detail,
    status: 'unknown',
    exitCode: null,
    durationMs: null,
    addedLines: call.addedLines ?? null,
    removedLines: call.removedLines ?? null,
    fileCount: call.fileCount ?? null,
    outputTail: '',
    diffExcerpt: call.diffExcerpt ?? '',
    dirty: true,
  };
}

/** 结果态合并到同一行；缺省字段不覆盖已有值 */
function applyResult(e: Entry, result: ToolCallResult): void {
  e.status = result.status;
  e.exitCode = result.exitCode ?? e.exitCode;
  e.durationMs = result.durationMs ?? e.durationMs;
  e.addedLines = result.addedLines ?? e.addedLines;
  e.removedLines = result.removedLines ?? e.removedLines;
  e.outputTail = result.outputTail ?? e.outputTail;
  e.diffExcerpt = result.diffExcerpt ?? e.diffExcerpt;
  e.dirty = true;
}

export function createStepWriter(opts: StepWriterOpts): StepWriter {
  const { db, sessionId, round } = opts;
  const entries = new Map<string, Entry>();
  const clock: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
  let seq = 0;
  const flush = (): void => flushDirty(db, entries);
  const schedule = (): void => scheduleFlush(clock, flush);

  return {
    step: (agentKey, call) => {
      const stepId = call.stepId ?? `${agentKey}:${seq + 1}`;
      if (entries.has(stepId) || entries.size >= STEP_CAP_PER_ROUND) return;
      seq += 1;
      entries.set(stepId, stepEntry({ opts, seq, agentKey, call, stepId }));
      schedule();
    },
    result: (_agentKey, result) => {
      const e = entries.get(result.stepId);
      // 没有开始态就没有「它做了什么」，一条无主结果行对历史没有价值
      if (!e) return;
      applyResult(e, result);
      schedule();
    },
    close: () => {
      if (clock.timer !== null) {
        clearTimeout(clock.timer);
        clock.timer = null;
      }
      flush();
      try {
        // 保留期裁剪放在关轮：每轮一次，不必为它单开定时任务
        trimChatRoundSteps(db, sessionId, round, STEP_KEEP_ROUNDS);
      } catch {
        // 裁剪失败只是历史长一点，不影响这一轮的任何结论
      }
    },
  };
}
