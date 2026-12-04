/**
 * 参谋档案的写入层（PROFILE-PROPOSAL / RESULT 确认之后）。
 *
 * ## 为什么写盘要和解析分开
 *
 * 解析是纯函数，坏提案在进 IPC 时就被拒；这里只处理“已经合法、用户已确认”
 * 的写。分开之后，文件层的问题（备份、并发、部分写入）不会和解析错误混在
 * 一个栈里，测试也能用临时目录直接验证落盘结果。
 *
 * ## 为什么先备份、再原子写
 *
 * `judgment-log.md` 与 `index.md` 是用户长期积累的档案。一次写坏不是“重跑
 * 一下就好”：模型可以再提案，但用户过去几个月的判断不会回来。故每次写前
 * 各留一份 `.bak-<时间>`，写入用临时文件 + rename，避免写到一半留下半截文件。
 * 两步写（先日志后索引）若第二步失败，按备份回滚，不留下“日志有、索引没有”
 * 的半截状态。
 *
 * ## 为什么同目录串行
 *
 * 用户可能连点两次确认，或两个会话同时确认。读-改-写若并发，后写的会覆盖
 * 前写的索引插入。按档案根串行是代价最小、也最容易解释的边界。
 */
import {
  appendFile,
  copyFile,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  applyResultToLog,
  formatIndexLine,
  formatProfileEntry,
  hasEntryId,
  insertIndexLine,
  type ProfileEntryProposal,
  type ProfileProposal,
  type ResultProposal,
} from '../../src/agent-chat/chat-profile';
import { archivePaths } from './staff-session-opts';

/** 档案写入涉及的三个路径；测试可显式传入临时目录 */
export interface ProfileWritePaths {
  root: string;
  index: string;
  judgmentLog: string;
}

/** 审计日志单文件上限；超过轮转，只留上一份 */
const AUDIT_MAX_BYTES = 2 * 1024 * 1024;

/** 默认路径来自档案目录；`profile/judgment-log.md` 是既有布局 */
export async function profileWritePaths(): Promise<ProfileWritePaths> {
  const paths = await archivePaths();
  return {
    root: paths.root,
    index: paths.index,
    judgmentLog: join(paths.profileDir, 'judgment-log.md'),
  };
}

/** 一次确认的审计记录；提案/确认/写入/回填各记一条 */
export interface ProfileAuditRecord {
  at: string;
  action: 'proposal' | 'confirm' | 'profile.write' | 'result.write';
  entryId: string;
  messageId: string;
  sessionId?: string;
}

/** 追加审计；失败不阻断业务（审计设施不该成为写入前提） */
export async function appendProfileAudit(
  root: string,
  record: Omit<ProfileAuditRecord, 'at'>,
): Promise<void> {
  try {
    await mkdir(root, { recursive: true });
    const file = join(root, 'audit.log');
    try {
      const info = await stat(file);
      if (info.size > AUDIT_MAX_BYTES) await rename(file, `${file}.1`);
    } catch {
      // 文件还不存在，或轮转失败：都不影响本次追加
    }
    await appendFile(
      file,
      `${JSON.stringify({ ...record, at: new Date().toISOString() })}\n`,
      'utf8',
    );
  } catch {
    // 审计失败不阻断档案写入
  }
}

/**
 * 记一条“提案出现过”的审计。
 *
 * 提案本身只挂在会话消息上；这条审计回答的是“它什么时候被展示过、用户
 * 当时有没有看到”，不改变档案内容。失败静默，与写入审计同一条原则。
 */
export async function auditProfileProposal(proposal: ProfileProposal): Promise<void> {
  try {
    const paths = await profileWritePaths();
    await appendProfileAudit(paths.root, {
      action: 'proposal',
      entryId: proposal.entryId,
      messageId: proposal.messageId,
    });
  } catch {
    // 审计设施失败不阻断业务
  }
}

/** 同档案根的写队列：读-改-写不能并发 */
const writeQueues = new Map<string, Promise<unknown>>();

async function withArchiveLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(root) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(fn);
  writeQueues.set(root, run);
  try {
    return await run;
  } finally {
    if (writeQueues.get(root) === run) writeQueues.delete(root);
  }
}

function stamp(): string {
  // 2026-12-04T21:16:28.123Z → 20261204T211628123，够细且文件名安全
  return new Date().toISOString().replace(/[-:.]/g, '').replace('Z', '').slice(0, 17);
}

/** 备份一个已存在的文件；不存在时返回 null（首次写入没有可备份的内容） */
async function backupFile(file: string): Promise<string | null> {
  const backup = `${file}.bak-${stamp()}`;
  try {
    await copyFile(file, backup);
    return backup;
  } catch {
    return null;
  }
}

/** 临时文件 + rename：避免写到一半留下半截档案 */
async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

function ensureTrailing(content: string, suffix: string): string {
  if (content.endsWith(suffix)) return content;
  if (content.endsWith('\n')) return `${content}${suffix.slice(1)}`;
  return `${content}${suffix}`;
}

async function readOrCreate(file: string, fallback: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    await writeAtomic(file, fallback);
    return fallback;
  }
}

export type WriteResult = { ok: true; entryId: string } | { ok: false; error: string };

/**
 * 写入一条已确认的档案条目，并同步索引。
 *
 * 调用前提：提案已通过 `parseProfileSignal`，且来自参谋、用户已点确认。
 * 这里再查一次 ID 重复：同日同 tag 不能覆盖已有条目。
 */
export async function writeProfileProposal(
  proposal: ProfileEntryProposal,
  paths?: ProfileWritePaths,
): Promise<WriteResult> {
  const target = paths ?? (await profileWritePaths());
  return withArchiveLock(target.root, async () => {
    const log = await readOrCreate(target.judgmentLog, '# 判断日志\n');
    if (hasEntryId(log, proposal.entryId)) {
      return { ok: false, error: `条目 ID 已存在：${proposal.entryId}，请换一个 tag` };
    }
    const index = await readOrCreate(target.index, '# 判断日志索引\n');
    const nextLog = `${ensureTrailing(log, '\n\n')}${formatProfileEntry(proposal)}\n`;
    const nextIndex = insertIndexLine(index, proposal.date, formatIndexLine(proposal));

    const logBackup = await backupFile(target.judgmentLog);
    const indexBackup = await backupFile(target.index);
    try {
      await writeAtomic(target.judgmentLog, nextLog);
      await writeAtomic(target.index, nextIndex);
    } catch (err) {
      // 第二步失败时回滚第一步：宁可这一条没写，也不留下半截档案
      if (logBackup) await copyFile(logBackup, target.judgmentLog).catch(() => undefined);
      if (indexBackup) await copyFile(indexBackup, target.index).catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `写入档案失败：${message}` };
    }

    await appendProfileAudit(target.root, {
      action: 'profile.write',
      entryId: proposal.entryId,
      messageId: proposal.messageId,
    });
    return { ok: true, entryId: proposal.entryId };
  });
}

/**
 * 回填一条已有条目的结果。
 *
 * 只改“待回填”的条目；已有结果的条目拒绝覆盖（重复点击或想篡改历史）。
 */
export async function writeResultProposal(
  proposal: ResultProposal,
  paths?: ProfileWritePaths,
): Promise<WriteResult> {
  const target = paths ?? (await profileWritePaths());
  return withArchiveLock(target.root, async () => {
    const log = await readOrCreate(target.judgmentLog, '# 判断日志\n');
    const applied = applyResultToLog(log, proposal);
    if (!applied.ok) return applied;

    const logBackup = await backupFile(target.judgmentLog);
    try {
      await writeAtomic(target.judgmentLog, applied.content);
    } catch (err) {
      if (logBackup) await copyFile(logBackup, target.judgmentLog).catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `回填失败：${message}` };
    }

    await appendProfileAudit(target.root, {
      action: 'result.write',
      entryId: proposal.entryId,
      messageId: proposal.messageId,
    });
    return { ok: true, entryId: proposal.entryId };
  });
}
