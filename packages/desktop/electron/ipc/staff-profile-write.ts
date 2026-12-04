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
    judgmentLog: paths.judgmentLog,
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

/** 备份结果：`existed` 区分「文件不存在」与「备份失败」，回滚时据此删或还原 */
interface Backup {
  existed: boolean;
  path: string | null;
}

/**
 * 备份一个已存在的文件。
 *
 * ENOENT = 首次写入，没有可备份的内容；其它错误必须抛给调用方。
 * 旧实现把所有错误都当成「没备份」，然后在备份失败时照样写盘——那等于
 * 用户档案既没有备份、又被改了，正是这里最不能接受的组合。
 */
async function backupFile(file: string): Promise<Backup> {
  const backup = `${file}.bak-${stamp()}`;
  try {
    await copyFile(file, backup);
    return { existed: true, path: backup };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { existed: false, path: null };
    }
    throw err;
  }
}

/** 回滚到备份；原本不存在就删掉本次新建的文件，不留空壳 */
async function restoreBackup(file: string, backup: Backup): Promise<void> {
  if (backup.existed && backup.path !== null) {
    await copyFile(backup.path, file).catch(() => undefined);
    return;
  }
  await unlink(file).catch(() => undefined);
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

/**
 * 读文件；不存在时返回内存里的 fallback，但**不写盘**。
 *
 * 旧实现在真正写入前就 `writeAtomic` 创建空日志/空索引：后续第二步失败时，
 * 这个“从未存在过”的空文件会留下来。先不创建，回滚才有「原本不存在」可依。
 */
async function readOrFallback(file: string, fallback: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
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
    const log = await readOrFallback(target.judgmentLog, '# 判断日志\n');
    if (hasEntryId(log, proposal.entryId)) {
      return { ok: false, error: `条目 ID 已存在：${proposal.entryId}，请换一个 tag` };
    }
    const index = await readOrFallback(target.index, '# 判断日志索引\n');
    const nextLog = `${ensureTrailing(log, '\n\n')}${formatProfileEntry(proposal)}\n`;
    const nextIndex = insertIndexLine(index, proposal.date, formatIndexLine(proposal));

    let logBackup: Backup;
    let indexBackup: Backup;
    try {
      logBackup = await backupFile(target.judgmentLog);
      indexBackup = await backupFile(target.index);
    } catch (err) {
      // 备份失败就不要开始写：宁可这一条没写，也不能在没有退路时改用户档案
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `备份档案失败，已取消写入：${message}` };
    }
    try {
      await writeAtomic(target.judgmentLog, nextLog);
      await writeAtomic(target.index, nextIndex);
    } catch (err) {
      // 第二步失败时回滚第一步：原本不存在的文件删掉，存在的用备份还原
      await restoreBackup(target.judgmentLog, logBackup);
      await restoreBackup(target.index, indexBackup);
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
    const log = await readOrFallback(target.judgmentLog, '# 判断日志\n');
    const applied = applyResultToLog(log, proposal);
    if (!applied.ok) return applied;

    let logBackup: Backup;
    try {
      logBackup = await backupFile(target.judgmentLog);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `备份档案失败，已取消回填：${message}` };
    }
    try {
      await writeAtomic(target.judgmentLog, applied.content);
    } catch (err) {
      await restoreBackup(target.judgmentLog, logBackup);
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
