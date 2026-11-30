/**
 * 群聊写档的「改动账本」——一轮开始前留底，结束后记账，事后可整轮撤回。
 *
 * ## 与 `chat-write-audit.ts` 的关系
 *
 * 那个模块只做**事后检测**：轮前轮后 `git status` 差集，把越出该档范围的改动
 * 报给用户。措辞刻意是「检测到 / 请检查」而不是「已阻止」—— 因为 CLI 层面
 * 没有按文件类型限权的开关，系统确实拦不住写入。
 *
 * 本模块补的是下半句：**既然拦不住，至少要退得回去**。用户唯一的退路本来是
 * 自己在终端敲 `git checkout`，而他未必记得轮前那些文件本来是什么状态 ——
 * 有些文件**本来就脏**，HEAD 版本并不是他想要的那个。
 *
 * ## 为什么需要两个来源才够还原
 *
 * | 文件在轮前的状态 | 原文到哪里取 |
 * |---|---|
 * | 干净（与 HEAD 一致） | `git show <base_commit>:<path>` |
 * | 已脏（有未提交改动） | 只能是轮前**复制下来**的那份 |
 * | 轮前不存在 | 没有原文，撤销 = 删除 |
 *
 * 第二条是整套设计的核心约束：`git stash` 一类手段也能拍下工作区，但它不进
 * 未追踪文件；而「用户手写过、还没 add 的文件」恰恰最常见。所以轮前把脏文件的
 * **内容**复制到 `.zhshield/chat-ledgers/<round>/files/`，与
 * `refactor-autofix-backup.ts` 同一范式（`.zhshield/` 已在 gitignore 里）。
 *
 * ## 三个诚实的边界
 *
 * 1. **不是 git 仓库 / 没有提交** → 干净文件取不到原文；
 * 2. **脏文件过多或体积过大** → 不做备份；
 * 3. **轮中被外部改过的文件** → 撤销前复核 mtime+size，不一致就跳过并报告。
 *
 * 前两条一律体现为 round 的 `unavailable_reason`：宁可提前说「这一轮退不回」，
 * 也不要等用户点了撤销才失败 —— 那正是本仓反复拒绝的假开关。
 *
 * ## 本模块只碰磁盘，不碰数据库
 *
 * 落库在调用方（`chat-round.ts` → `insertChatWriteRound`）。分开的理由与
 * `docs-scan` / `docs-files` 一致：本文件被单测直接 import，顶层碰
 * better-sqlite3 会把测试拖进真实建库。
 */

import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { InsertChatWriteFileParams } from '@zh/db';
import { runChild } from '../agent-spawn';
import { normalizeAuditPath } from '../../src/agent-chat/chat-permission';
import {
  findLedgerChanges,
  snapshotWorkspace,
  type FileStamp,
  type WorkspaceSnapshot,
} from './chat-write-audit';

/** 账本根目录（项目内；`.zhshield/` 已在 gitignore 里，不会污染 `git status`） */
export const LEDGER_ROOT = '.zhshield/chat-ledgers';

/** 单轮最多备份多少个脏文件；超过则整轮不可撤销 */
export const MAX_BACKUP_FILES = 200;
/** 单轮备份总体积上限，超过则整轮不可撤销（避免把仓库塞满） */
const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
/** 单文件备份上限（大文件复制一轮就可能卡住界面） */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

const GIT_TIMEOUT_MS = 8_000;

// ───────────────────────── 路径安全 ─────────────────────────

/**
 * 账本只接受项目内的相对路径。
 *
 * 撤销是**会写盘**的动作，路径来自数据库（可能被手改过）。这里与
 * `isPathAllowed` 的 `isAlwaysForbidden` 同口径，且不提供任何「跳过校验」的开关。
 */
export function isSafeLedgerPath(raw: string): boolean {
  const p = normalizeAuditPath(raw);
  if (p === '' || isAbsolute(p)) return false;
  if (p === '..' || p.startsWith('../') || p.includes('/../')) return false;
  if (p === '.git' || p.startsWith('.git/') || p.includes('/.git/')) return false;
  if (p.startsWith('node_modules/') || p.includes('/node_modules/')) return false;
  // 账本自身目录不参与撤销：否则撤销能把备份一起删掉
  if (p === LEDGER_ROOT || p.startsWith(`${LEDGER_ROOT}/`)) return false;
  return true;
}

/** 备份文件名：整条相对路径转义成扁平名，天然不含分隔符与 `..` */
export function backupNameOf(relPath: string): string {
  return encodeURIComponent(normalizeAuditPath(relPath));
}

function ledgerDirOf(projectPath: string, roundId: string): string {
  return join(projectPath, LEDGER_ROOT, roundId);
}

// ───────────────────────── 轮前留底 ─────────────────────────

/** 轮前留底结果；`unavailableReason` 非空表示这一轮已确定退不回去 */
export interface RoundCapture {
  roundId: string;
  projectPath: string;
  /** 轮前 HEAD sha；null = 仓库无提交或不可读 */
  baseCommit: string | null;
  /** 轮前 `git status` 的脏文件集合（含被删除的，size 记 -1） */
  before: readonly FileStamp[];
  /** 已备份原文的脏文件：路径 → 备份文件名 */
  backups: Readonly<Record<string, string>>;
  unavailableReason: string | null;
}

async function readHeadCommit(projectPath: string): Promise<string | null> {
  const raw = await runChild({
    bin: 'git',
    args: ['rev-parse', 'HEAD'],
    cwd: projectPath,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (raw.spawnError || raw.timedOut || raw.code !== 0) return null;
  const sha = raw.stdout.trim();
  return sha === '' ? null : sha;
}

/**
 * 轮前留底。
 *
 * **必须在任何一家开跑之前**调用：等 Agent 动过文件再备份，备份到的就是它改完
 * 之后的样子，那个账本毫无意义。
 */
export async function beginWriteRound(opts: {
  projectPath: string;
  roundId: string;
  /**
   * 轮前快照；缺省时本函数自己取一次。
   *
   * 调用方（`chat-round.ts`）手里已经有一份 —— 同一轮里 `finishWriteAudit`
   * 也要用它做范围核对。各自跑一次 `git status -uall` 等于白付一次全仓遍历，
   * 大仓库上这是几百毫秒到数秒的差别。
   */
  snapshot?: WorkspaceSnapshot;
}): Promise<RoundCapture> {
  const { projectPath, roundId } = opts;
  const baseCommit = await readHeadCommit(projectPath);
  const snap = opts.snapshot ?? (await snapshotWorkspace(projectPath));

  if (!snap.ok) {
    return {
      roundId,
      projectPath,
      baseCommit,
      before: [],
      backups: {},
      unavailableReason: snap.reason,
    };
  }

  const files = snap.stamps;
  if (files.length > MAX_BACKUP_FILES) {
    return {
      roundId,
      projectPath,
      baseCommit,
      before: files,
      backups: {},
      unavailableReason: `轮前已有 ${files.length} 个未提交改动，超过 ${MAX_BACKUP_FILES} 个的备份上限`,
    };
  }

  const dir = join(ledgerDirOf(projectPath, roundId), 'files');
  const backups: Record<string, string> = {};
  let totalBytes = 0;

  try {
    await mkdir(dir, { recursive: true });
    for (const f of files) {
      // size < 0：轮前就已被删掉，没有原文可备份（撤销时从 base_commit 建回来）
      if (f.size < 0 || f.size > MAX_FILE_BYTES) continue;
      totalBytes += f.size;
      if (totalBytes > MAX_BACKUP_BYTES) {
        return {
          roundId,
          projectPath,
          baseCommit,
          before: files,
          backups: {},
          unavailableReason: `轮前未提交改动合计超过 ${MAX_BACKUP_BYTES / 1024 / 1024} MB，未做备份`,
        };
      }
      const name = backupNameOf(f.path);
      await copyFile(join(projectPath, f.path), join(dir, name));
      backups[f.path] = name;
    }
  } catch (e) {
    // 备份写失败不污染轮次本身：群聊照常跑，只是这一轮退不回去
    return {
      roundId,
      projectPath,
      baseCommit,
      before: files,
      backups: {},
      unavailableReason: `备份写入失败：${errText(e)}`,
    };
  }

  return { roundId, projectPath, baseCommit, before: files, backups, unavailableReason: null };
}

// ───────────────────────── 轮后记账 ─────────────────────────

/**
 * 账本里一条文件改动（落库用）。
 *
 * 直接复用持久层 {@link InsertChatWriteFileParams}，而不是在这里再写一遍
 * 同形的四个字段：两处各写一份时，给字段改名或加字段必然只改一处，
 * 表现是「记账时写进去的字段，撤销时读出来是 undefined」—— 而这中间
 * 没有任何类型错误可依赖，因为两边的形状碰巧还兼容。
 *
 * `import type` 在编译后完全消失，本模块仍然不在运行时碰 better-sqlite3
 * （文件头那条「被单测直接 import 也不能拖进真实建库」的约束依然成立）。
 */
export type LedgerEntry = InsertChatWriteFileParams;

/**
 * 一轮的改动归属。
 *
 * - `sole`：本轮只有一个能写的人 —— 全部改动直接归它，不必逐人快照；
 * - `byAgent`：多个能写的人时，每跑完一位取一次快照，把这段时间变化的文件
 *   记到它名下（写档强制串行，所以「这段时间」等于「这一位在跑」）。
 *
 * 两者都没有时，条目落 `agent_key = NULL`：旧账本与算不出归属的轮次
 * 宁可留空，也不能猜一个名字。
 */
export interface RoundAttribution {
  byAgent: Map<string, string>;
  sole?: string;
  /** 逐人快照的基准；每跑完一位前移到最新 */
  stamps?: readonly FileStamp[];
}

/**
 * 轮后记账：把「本轮真正改了哪些文件」算出来。
 *
 * `after` 由调用方传入（与 `finishWriteAudit` 共用一次快照，避免重复跑 git status）。
 * 返回空数组表示这一轮没动文件 —— 调用方据此不写空账本。
 */
export function collectLedgerEntries(
  capture: RoundCapture,
  after: readonly FileStamp[],
  /** 改动归属：路径 → 参与者 key；单人轮次用 `sole` 兜底 */
  attribution?: { byAgent: ReadonlyMap<string, string>; sole?: string },
): LedgerEntry[] {
  return findLedgerChanges(capture.before, after)
    // 账本自己的备份目录必须自己排除，不能指望用户的 .gitignore 恰好写了
    // `.zhshield/` —— 少了这一条，轮前那份备份会被当成「本轮新建的文件」记进
    // 账本，界面里多出一行用户从没见过的路径，撤销时还会尝试删掉它。
    // 判据与撤销侧的路径校验共用 isSafeLedgerPath，两侧不会漂移。
    .filter((c) => isSafeLedgerPath(c.path))
    .map((c) => ({
      path: c.path,
      changeKind: c.kind,
      dirtyBefore: capture.before.some((f) => f.path === c.path && f.size >= 0),
      backupRel: capture.backups[c.path] ?? null,
      // 宁可留空也不猜：归错人比没有归属更糟（账本是审计记录）
      agentKey: attribution?.byAgent.get(c.path) ?? attribution?.sole ?? null,
    }));
}

/**
 * 这一轮是否值得记一笔。
 *
 * 干净的一轮（没动任何文件）不写账本：历史上会积一堆点不动的空轮次，
 * 用户点撤销时得到「没有可撤销的改动」，反而怀疑功能坏了。
 */
export function shouldRecordRound(
  capture: RoundCapture,
  entries: readonly LedgerEntry[],
): boolean {
  return entries.length > 0 || capture.unavailableReason !== null;
}

// ───────────────────────── 撤销 ─────────────────────────

export interface UndoRoundResult {
  ok: boolean;
  /** 已按备份或 HEAD 恢复的文件 */
  restored: string[];
  /** 本轮新建、已被删除的文件 */
  removed: string[];
  /** 撤不回来的文件（附原因）；界面必须显示，不能静默跳过 */
  skipped: Array<{ path: string; reason: string }>;
  /** 整轮层面的失败原因 */
  error?: string;
}

async function readBackup(dir: string, name: string): Promise<string | null> {
  try {
    return await readFile(join(dir, 'files', name), 'utf-8');
  } catch {
    return null;
  }
}

/** 从轮前 HEAD 取一篇的原文；该提交里不存在时返回 null */
async function readFromCommit(
  projectPath: string,
  commit: string,
  relPath: string,
): Promise<string | null> {
  const raw = await runChild({
    bin: 'git',
    args: ['-c', 'core.quotePath=false', 'show', `${commit}:${relPath}`],
    cwd: projectPath,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (raw.spawnError || raw.timedOut || raw.code !== 0) return null;
  return raw.stdout;
}

/** 写回一篇；父目录缺失时补建（撤销要恢复的可能是被删掉的整层新目录） */
async function writeBack(projectPath: string, relPath: string, content: string): Promise<void> {
  const abs = resolve(projectPath, relPath);
  // 二次确认：即使前面校验过，也不允许结果落到项目目录之外
  const rel = relative(projectPath, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`路径越界：${relPath}`);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, 'utf-8');
}

/**
 * 整轮撤回。
 *
 * ## 为什么逐个文件判定，而不是整体 `git checkout`
 *
 * 整体回滚会把**轮前本来就脏**的文件也一起退到 HEAD，等于顺手抹掉用户开工前
 * 手写的东西 —— 一次撤销把他一整天的活弄没了，是最坏的失败模式。所以脏文件
 * 只从备份恢复，绝不用 git。
 *
 * ## 为什么恢复前要复核 mtime+size
 *
 * 撤销是一次**写盘覆盖**。若文件在轮后又被别的程序（用户自己的编辑器、另一个
 * Agent）改过，直接覆盖会静默吃掉那份改动。复核不一致就跳过并报告，
 * 把决定权交回用户。`after` 为 null 表示调用方不做复核（单测路径）。
 */
export async function undoWriteRound(opts: {
  capture: RoundCapture;
  entries: readonly LedgerEntry[];
  after: readonly FileStamp[] | null;
}): Promise<UndoRoundResult> {
  const { capture, entries } = opts;
  const result: UndoRoundResult = { ok: true, restored: [], removed: [], skipped: [] };
  const dir = ledgerDirOf(capture.projectPath, capture.roundId);

  for (const entry of entries) {
    if (!isSafeLedgerPath(entry.path)) {
      result.skipped.push({ path: entry.path, reason: '路径越界，未做任何改动' });
      continue;
    }

    // 必须 await：这个判据是异步的（要 stat 一次）。漏掉 await 时
    // `!Promise` 恒为 false，冲突检查永远不生效 —— 表现是「测试里一切正常、
    // 线上静默覆盖掉别人刚写的改动」，且没有任何报错。
    if (opts.after && !(await unchangedSinceSnapshot(capture.projectPath, entry.path, opts.after))) {
      result.skipped.push({ path: entry.path, reason: '轮后被再次修改，未覆盖' });
      continue;
    }

    if (entry.changeKind === 'created') {
      try {
        await rm(join(capture.projectPath, entry.path), { force: true });
        result.removed.push(entry.path);
      } catch (e) {
        result.skipped.push({ path: entry.path, reason: `删除失败：${errText(e)}` });
      }
      continue;
    }

    let content: string | null = null;
    if (entry.dirtyBefore && entry.backupRel) content = await readBackup(dir, entry.backupRel);
    if (content === null && capture.baseCommit) {
      content = await readFromCommit(capture.projectPath, capture.baseCommit, entry.path);
    }
    if (content === null) {
      result.skipped.push({
        path: entry.path,
        reason: entry.dirtyBefore ? '备份已缺失，且无 HEAD 版本可依' : '轮前 HEAD 中不存在该文件',
      });
      continue;
    }

    try {
      await writeBack(capture.projectPath, entry.path, content);
      result.restored.push(entry.path);
    } catch (e) {
      result.skipped.push({ path: entry.path, reason: `写回失败：${errText(e)}` });
    }
  }

  // 有任何一个没退回去就不能报「全部成功」——那正是本仓反复拒绝的假开关
  if (result.skipped.length > 0) {
    result.ok = result.restored.length + result.removed.length > 0;
  }
  return result;
}

/**
 * 磁盘现状是否仍与记账时一致。
 *
 * 文件已被删掉也算「不一致」：那种情况下再写回去等于凭空造一个文件，
 * 而用户可能在轮后自己删的。两侧都记录「不存在」（size === -1）时算一致 ——
 * 那是本轮自己删掉的，撤销本就该把它建回来。
 */
async function unchangedSinceSnapshot(
  projectPath: string,
  relPath: string,
  after: readonly FileStamp[],
): Promise<boolean> {
  const recorded = after.find((f) => f.path === relPath);
  if (!recorded) return true; // 快照没覆盖到它（轮前脏但未被扫到），不阻断撤销

  let size = -1;
  let mtimeMs = -1;
  try {
    const s = await stat(join(projectPath, relPath));
    size = s.size;
    mtimeMs = s.mtimeMs;
  } catch {
    // 读不到就当作「文件不存在」：size/mtimeMs 保持 -1，与 snapshots 里的记法一致
  }
  if (size < 0 && recorded.size < 0) return true;
  return size === recorded.size && mtimeMs === recorded.mtimeMs;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 清掉某一轮的备份目录（会话删除 / 账本过期时调用） */
export async function removeRoundBackup(projectPath: string, roundId: string): Promise<void> {
  try {
    await rm(ledgerDirOf(projectPath, roundId), { recursive: true, force: true });
  } catch {
    // 清不掉不算失败：目录留在 `.zhshield` 下不污染仓库，用户可手动清
  }
}
