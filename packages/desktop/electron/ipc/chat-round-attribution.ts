/**
 * 本轮改动的「谁改的」——逐人归属（从 `chat-round.ts` 拆出，那是它超 700 行的时候）。
 *
 * ## 为什么要逐人快照，而不是让模型自报
 *
 * 执行者在正文里说「我改了 a.ts」并不可信：它可能记错、可能顺手多改了两个、
 * 也可能什么都没改却说自己改了。账本是审计记录，唯一可信的来源是磁盘。
 * 写档本来就强制串行，于是「这一位在跑的那段时间里变了哪些文件」就是它的改动。
 *
 * ## 为什么单人时不做快照
 *
 * 大仓库上一次 `git status -uall` 是几百毫秒。只有一个能写的人时，
 * 全部改动必然归它，再逐人快照纯属白花时间——直接静态归属（`sole`）。
 *
 * ## 为什么不把审查者算进「能写的人」
 *
 * 审查者 / 顾问被调度层强制只读（`chat-role.ts` `speakerPermission`），
 * 不可能产生改动。把它们排除在快照之外，既省钱，也让「账本里不该出现审查者」
 * 这条断言在数据层面自然成立——真出现了就是只读边界漏了。
 */
import { canWriteFiles } from '../../src/agent-chat/chat-permission';
import { speakerPermission } from '../../src/agent-chat/chat-role';
import type { ChatAgent, ChatPermission } from '../../src/agent-chat/chat-core';
import {
  findLedgerChanges,
  snapshotWorkspace,
  type WorkspaceSnapshot,
} from './chat-write-audit';
import type { RoundAttribution } from './chat-write-ledger';

/** 本轮可能写盘的发言人（流水线验收步的审查者 / 顾问已被排除） */
export function writersOf(
  speakers: readonly ChatAgent[],
  permission: ChatPermission | undefined,
  mode?: string | undefined,
): ChatAgent[] {
  return speakers.filter((a) => canWriteFiles(speakerPermission(a.role, permission, mode)));
}

/**
 * 归属的初值。
 *
 * 单人直接静态归属；多人则从**轮前快照**起算——那份快照已经被范围核对用掉了，
 * 复用它不必再跑一次 git。
 */
export function makeAttribution(
  speakers: readonly ChatAgent[],
  permission: ChatPermission | undefined,
  before: WorkspaceSnapshot | null,
  mode?: string | undefined,
): RoundAttribution | undefined {
  if (before === null || !before.ok) return undefined;
  const writers = writersOf(speakers, permission, mode);
  if (writers.length === 0) return undefined;
  // 不用非空断言：下标访问在 noUncheckedIndexedAccess 下仍是可选值，
  // 显式判空既让扫描器闭嘴，也让「正好一人」的前提在类型上站得住。
  const sole = writers.length === 1 ? writers[0] : undefined;
  if (sole !== undefined) return { byAgent: new Map(), sole: sole.key };
  return { byAgent: new Map(), stamps: before.stamps };
}

/**
 * 一位发言人跑完后登记它改动了哪些文件。
 *
 * 快照失败时**不登记**：读不到工作区就把这些改动算到下一个人头上，
 * 比没有归属更糟。基准也不前移，等下一次成功快照自然会补上。
 */
export async function trackSpeakerChanges(
  projectPath: string,
  attr: RoundAttribution,
  agentKey: string,
): Promise<void> {
  if (attr.stamps === undefined) return;
  const snap = await snapshotWorkspace(projectPath);
  if (!snap.ok) return;
  for (const c of findLedgerChanges(attr.stamps, snap.stamps)) {
    // 后一位把前一位的文件改回去时，归属记给最后动它的人
    attr.byAgent.set(c.path, agentKey);
  }
  attr.stamps = snap.stamps;
}
