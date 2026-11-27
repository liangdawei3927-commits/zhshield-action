/**
 * 写权限档位的「事后范围核对」（2026-11-25 晚）。
 *
 * ## 为什么必须有这一层
 *
 * `docs` / `code` / `all` 三档在五家 CLI 层面共用同一套「解除只读」参数 ——
 * **CLI 没有按文件类型限权的开关**，这是客观限制，不能靠界面文案假装存在。
 * 档位差异落在两处：提示词里的授权范围（模型收到的指令逐档不同），
 * 以及本文件的一轮前后工作区对比：把越出该档范围的改动明确报给用户。
 *
 * 因此这是**检测**而不是**拦截**：它不能阻止 Agent 写文件，但能让「选了改文档
 * 却被改了源码」立刻可见。文案里绝不写「系统已阻止」，见 {@link auditWarning}。
 *
 * ## 实现取舍
 *
 * - 用 `git status --porcelain -uall` 取脏文件，再对轮前已脏的文件记
 *   `size + mtimeMs`：**只取差集会漏掉「本来就脏、本轮又被改」的文件**。
 * - 不读文件内容：大仓库里逐文件 hash 太贵，mtime+size 足以发现绝大多数改动。
 * - 不是 git 仓库、git 不可用、改动文件过多时明确返回「无法核对」，
 *   绝不静默跳过假装核对过了。
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runChild } from '../agent-spawn';
import {
  chatPermissionLabel,
  isPathAllowed,
  normalizeAuditPath,
  type ChatPermission,
} from '../../src/agent-chat/chat-permission';

/** 单个改动文件的轻量指纹；-1 表示文件当时不存在（被删除 / 新建前的状态） */
export interface FileStamp {
  path: string;
  size: number;
  mtimeMs: number;
}

export type WorkspaceSnapshot = { ok: true; stamps: FileStamp[] } | { ok: false; reason: string };

const GIT_TIMEOUT_MS = 8_000;
/** 脏文件过多时不做逐文件 stat，避免一轮结束卡住界面 */
const MAX_AUDIT_FILES = 2_000;

/**
 * 解析 `git status --porcelain=v1 -uall` 的路径。
 *
 * 每行前两字符是 XY 状态码、第三字符是空格；rename 形如 `R  old -> new`，
 * 取箭头右侧（当前工作区里的名字）。纯函数，可直接喂假输出做单测。
 */
export function parsePorcelain(stdout: string): string[] {
  return stdout
    .split('\n')
    .filter((line) => line.length > 3)
    .map((line) => normalizeAuditPath(line.slice(3)))
    .filter((p) => p !== '');
}

/** 轮前 → 轮后之间真正发生变化（新增或内容变动）的路径 */
export function findChangedPaths(
  before: readonly FileStamp[],
  after: readonly FileStamp[],
): string[] {
  const prior = new Map(before.map((f) => [f.path, f]));
  return after
    .filter((f) => {
      const old = prior.get(f.path);
      return !old || old.size !== f.size || old.mtimeMs !== f.mtimeMs;
    })
    .map((f) => f.path)
    .sort();
}

/** 越出该档授权范围的改动路径；纯函数，提示词与核对共用 isPathAllowed */
export function outOfScopePaths(
  permission: ChatPermission | undefined,
  before: readonly FileStamp[],
  after: readonly FileStamp[],
): string[] {
  return findChangedPaths(before, after).filter((p) => !isPathAllowed(permission, p));
}

/** 取一次工作区快照。失败时给出可读原因，由调用方决定是否提示用户。 */
export async function snapshotWorkspace(projectPath: string): Promise<WorkspaceSnapshot> {
  const raw = await runChild({
    bin: 'git',
    // 关掉路径转义：中文文件名否则会变成 \344\270\255 导致 stat 找不到
    args: ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-uall'],
    cwd: projectPath,
    timeoutMs: GIT_TIMEOUT_MS,
  });

  if (raw.spawnError || raw.timedOut || raw.code !== 0) {
    return { ok: false, reason: '当前目录不是可用的 Git 仓库（或 git 未就绪）' };
  }

  const paths = parsePorcelain(raw.stdout);
  if (paths.length > MAX_AUDIT_FILES) {
    return { ok: false, reason: `本轮改动文件超过 ${MAX_AUDIT_FILES} 个` };
  }

  const stamps = await Promise.all(
    paths.map(async (path): Promise<FileStamp> => {
      try {
        const s = await stat(join(projectPath, path));
        return { path, size: s.size, mtimeMs: s.mtimeMs };
      } catch {
        return { path, size: -1, mtimeMs: -1 };
      }
    }),
  );
  return { ok: true, stamps };
}

/**
 * 一轮结束后生成核对结论。
 *
 * `before` 为 null 表示这一轮不需要核对（只讨论档 / 没有项目目录）。
 */
export async function finishWriteAudit(
  projectPath: string | null,
  permission: ChatPermission | undefined,
  before: WorkspaceSnapshot | null,
): Promise<string | null> {
  if (!before) return null;
  if (!before.ok) return auditWarning(permission, [], before.reason);
  if (!projectPath) return auditWarning(permission, [], '没有绑定项目目录');

  const after = await snapshotWorkspace(projectPath);
  if (!after.ok) return auditWarning(permission, [], after.reason);
  return auditWarning(permission, outOfScopePaths(permission, before.stamps, after.stamps));
}

/**
 * 生成给用户的告警文案。
 *
 * 措辞必须是「检测到 / 请检查」，不能是「已阻止」—— 本模块只做事后核对。
 * 干净一轮返回 null，不打扰用户。
 */
export function auditWarning(
  permission: ChatPermission | undefined,
  violations: readonly string[],
  unavailableReason?: string,
): string | null {
  const label = chatPermissionLabel(permission);
  if (unavailableReason) {
    return `【${label}】无法自动核对改动范围：${unavailableReason}；请自行用 git diff 核对本轮改动。`;
  }
  if (violations.length === 0) return null;

  const shown = violations.slice(0, 5).join('、');
  const more = violations.length > 5 ? ` 等 ${violations.length} 个文件` : '';
  return (
    `【${label}】检测到本轮有超出授权范围的改动：${shown}${more}。` +
    `范围由提示词约束并在本轮结束后核对，系统无法强制阻止写入；请用 git diff 检查并按需回退。`
  );
}
