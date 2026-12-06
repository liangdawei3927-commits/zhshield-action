/**
 * 改动账本的收尾：把「这一轮改了哪些文件、谁改的」落库并推给界面。
 *
 * 从 `chat-round.ts` 拆出，那个文件撞了 400 行门禁。拆在这里也顺理成章：
 * 它只依赖账本 capture、轮后快照与归属，与「怎么开一轮、怎么调度」无关。
 *
 * ## 为什么落库失败必须吞掉
 *
 * 账本是**附加价值**，不是讨论的必要环节。数据库写不进去（磁盘满、表锁）时，
 * 正确的行为是「这一轮照常结束，只是没有撤销入口」，而不是让整轮群聊以一条
 * 红色错误收场 —— 用户已经等了几十秒的讨论，不该因为一块附带功能丢掉。
 *
 * ## 为什么「算不出改动」时仍然要记
 *
 * `collectLedgerEntries` 只在 `after` 快照可用时能算出文件列表。但
 * `capture.unavailableReason` 非空（轮前脏文件过多 / 备份写失败）本身就是
 * 一条用户必须知道的事实：这一轮**退不回去**。把它记成 `unavailable` 状态，
 * 界面能明确说「本轮改动无法撤销」；不记的话用户点撤销才发现，正是本仓
 * 反复拒绝的假开关。
 */
import { insertChatWriteRound } from '@zh/db';
import type { BrowserWindow } from 'electron';
import type { ChatAgent } from '../../src/agent-chat/chat-core';
import type { WorkspaceSnapshot } from './chat-write-audit';
import type { ChatEvent } from './chat-events-type';
import {
  collectLedgerEntries,
  shouldRecordRound,
  type RoundAttribution,
  type RoundCapture,
} from './chat-write-ledger';
import { attachLineCounts } from './chat-round-lines';

export interface RecordLedgerOpts {
  db: NonNullable<Parameters<typeof insertChatWriteRound>[0]>;
  sessionId: string;
  capture: RoundCapture | null;
  after: WorkspaceSnapshot | null;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
  win: BrowserWindow;
  attribution?: RoundAttribution;
  /** 全员名单：把 agentKey 换成界面上的名字 */
  agents?: readonly ChatAgent[];
}

/** 落账本并推送；返回本轮改动的文件数（落库失败也照实返回，改动确实发生了） */
export async function recordWriteLedger(opts: RecordLedgerOpts): Promise<number> {
  const { capture, after } = opts;
  if (!capture) return 0;

  const collected = after?.ok
    ? collectLedgerEntries(capture, after.stamps, opts.attribution)
    : [];
  // 行数统计放在这里而不是 `collectLedgerEntries` 里：那个函数是**纯同步**的，
  // 被单测直接调用；读文件是异步 IO，混进去会让「算哪些文件变了」也变成
  // 需要 await 的事，而它对判据没有影响。
  const entries = await attachLineCounts(capture, collected);
  if (!shouldRecordRound(capture, entries)) return entries.length;

  try {
    insertChatWriteRound(
      opts.db,
      {
        id: capture.roundId,
        sessionId: opts.sessionId,
        projectPath: capture.projectPath,
        baseCommit: capture.baseCommit,
        status: capture.unavailableReason === null ? 'done' : 'unavailable',
        unavailableReason: capture.unavailableReason,
      },
      entries.map((e) => ({
        path: e.path,
        changeKind: e.changeKind,
        dirtyBefore: e.dirtyBefore,
        backupRel: e.backupRel,
        agentKey: e.agentKey ?? null,
        addedLines: e.addedLines ?? null,
        removedLines: e.removedLines ?? null,
      })),
    );
  } catch {
    // 见文件头：账本落不上不该拖垮一轮讨论；改动仍然发生了，条数照实返回
    return entries.length;
  }

  opts.emit(opts.win, {
    type: 'write-ledger',
    roundId: capture.roundId,
    files: entries.map((e) => ({
      path: e.path,
      changeKind: e.changeKind,
      // 界面上要能说「这个文件是 Codex 改的」：名字在这里换好，免得渲染层再查一趟
      agentName: e.agentKey
        ? (opts.agents?.find((a) => a.key === e.agentKey)?.name ?? e.agentKey)
        : undefined,
    })),
    // 文件级跳过与整轮级不可撤销是两件事：前者其余文件照常能退，
    // 合并成一句话会让用户以为整轮都退不回去
    skippedFiles: capture.skipped?.map((s) => ({ path: s.path, reason: s.reason })),
    unavailableReason: capture.unavailableReason ?? undefined,
  });
  return entries.length;
}
