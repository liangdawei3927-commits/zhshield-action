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
  /**
   * `git status --porcelain` 的两字符状态码（`??` 未追踪 / ` M` 已改 / ` D` 已删）。
   *
   * ## 为什么账本离不开它
   *
   * 快照只收**脏文件**。于是「轮前干净、本轮被改」的文件在轮前集合里**根本不存在**，
   * 光看存在性只能判成「新增」—— 撤销时就会把它**删掉**（本该恢复成 HEAD 版本）。
   * 同理「轮前干净、本轮被删」也完全看不见（轮前不在集合、轮后 size=-1），
   * 那是撤销时永远不会被建回来的一整类。
   *
   * 有了状态码，`??` 才能判新增、` D` 才能判删除。字段可选是为了让既有的
   * `FileStamp` 字面量（单测与范围核对的调用方）不必全改。
   */
  xy?: string;
}

/** 一条 porcelain 记录：路径 + 状态码 */
export interface PorcelainEntry {
  path: string;
  xy: string;
}

export type WorkspaceSnapshot = { ok: true; stamps: FileStamp[] } | { ok: false; reason: string };

const GIT_TIMEOUT_MS = 8_000;
/** 脏文件过多时不做逐文件 stat，避免一轮结束卡住界面 */
const MAX_AUDIT_FILES = 2_000;

/**
 * 解析 `git status --porcelain=v1 -uall` 的每一行。
 *
 * 每行前两字符是 XY 状态码、第三字符是空格；rename 形如 `R  old -> new`，
 * 取箭头右侧（当前工作区里的名字）。纯函数，可直接喂假输出做单测。
 *
 * 状态码必须一并保留 —— 账本靠 `??` / ` D` 区分「新增」与「删除」，
 * 只留路径的话，轮前干净的文件被改会被误判成新增（撤销时会把它删掉）。
 */
export function parsePorcelainEntries(stdout: string): PorcelainEntry[] {
  return stdout
    .split('\n')
    .filter((line) => line.length > 3)
    .map((line) => ({ path: normalizeAuditPath(line.slice(3)), xy: line.slice(0, 2) }))
    .filter((e) => e.path !== '');
}

/** 只要路径的版本（范围核对用；它不需要区分新增与删除） */
export function parsePorcelain(stdout: string): string[] {
  return parsePorcelainEntries(stdout).map((e) => e.path);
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

/** 改动账本里的一条：路径 + 变化类型 */
export interface LedgerChange {
  path: string;
  kind: 'created' | 'modified' | 'deleted';
}

/**
 * 轮前轮后的**完整**变化集，含删除 —— 供给改动账本用。
 *
 * ## 为什么不能复用 `findChangedPaths`
 *
 * 那个函数只看轮后集合（`after.filter(...)`），它的用途是「核对有没有越界改动」，
 * 而删掉的文件不在轮后集合里，所以对帐本来说会**整类漏掉** ——
 * 撤销时那些被删的文件就永远不会被建回来，用户以为撤回了，实际少了几篇。
 *
 * ## 两种「轮前没有记录」必须分开判
 *
 * 快照只收脏文件，所以轮前集合里没有某个路径有**两种完全不同的原因**：
 *
 * | 轮前状态 | 轮后状态码 | 正确判定 | 判错的后果 |
 * |---|---|---|---|
 * | 干净、与 HEAD 一致 | ` M` | modified | 判成 created → 撤销时**删掉用户的文件** |
 * | 干净、与 HEAD 一致 | ` D` | deleted | 判漏 → 撤销时永远建不回来 |
 * | 根本不存在 | `??` | created | —— |
 *
 * 只看「在不在集合里」无法区分这三行，必须用 git 的状态码。这是本函数的全部要点。
 *
 * ## `size === -1` 的含义
 *
 * `snapshotWorkspace` 对 `stat` 失败的文件记 `-1`（典型是被删除、或路径里的
 * 文件在快照瞬间不存在）。所以「存在」必须判 `size >= 0`，不能用「在集合里」。
 */
/**
 * 单条路径在本轮的**变化类型**；`null` 表示这一轮它没变。
 *
 * 从 {@link findLedgerChanges} 里抽出来，是因为原先三个分支全挤在循环体里，
 * 圈复杂度 18、嵌套 6 层 —— 那个函数要说的其实是两件事：「逐条判定」与
 * 「汇总排序」。分开之后每个分支都能一句话说清，也不必再靠注释解释缩进。
 *
 * ## 判定表（轮前是否存在 × 轮后是否存在的四种组合都要有归宿）
 *
 * | 轮前 | 轮后 | 结论 |
 * |---|---|---|
 * | 不存在 | 存在 | created（`??` 未追踪，或 ` D` 后又被建回） |
 * | 存在 | 消失 | deleted（stat 失败）／ modified（只是变回干净） |
 * | 存在 | 存在 | 比 size+mtime，不同则 modified |
 * | 不存在 | 不存在 | 没变 |
 */
export function classifyLedgerChange(
  before: FileStamp | undefined,
  after: FileStamp | undefined,
): LedgerChange['kind'] | null {
  if (before !== undefined) {
    const existedBefore = before.size >= 0;
    const existsAfter = after !== undefined && after.size >= 0;

    if (!existedBefore) return existsAfter ? 'created' : null;
    // 轮后没有 stat 结果 = 磁盘上真的没了 → 删除；
    // 轮后压根不在脏集合里 = 变回干净（文件还在）→ 内容变了
    if (!existsAfter) return after !== undefined ? 'deleted' : 'modified';
    return before.size !== after.size || before.mtimeMs !== after.mtimeMs ? 'modified' : null;
  }

  // 轮前不在脏集合里：干净文件或根本不存在，只能靠状态码区分
  if (after === undefined) return null; // 理论上不可达（路径来自并集）
  const xy = after.xy ?? '';
  if (xy.includes('D')) return 'deleted';
  return xy === '??' ? 'created' : 'modified';
}

/**
 * 轮前轮后的**完整**变化集，含删除 —— 供给改动账本用。
 *
 * 本函数只管「逐条判定 + 按路径排序」，判定规则见 {@link classifyLedgerChange}。
 */
export function findLedgerChanges(
  before: readonly FileStamp[],
  after: readonly FileStamp[],
): LedgerChange[] {
  const beforeMap = new Map(before.map((f) => [f.path, f]));
  const afterMap = new Map(after.map((f) => [f.path, f]));
  const out: LedgerChange[] = [];

  for (const path of new Set([...beforeMap.keys(), ...afterMap.keys()])) {
    const kind = classifyLedgerChange(beforeMap.get(path), afterMap.get(path));
    if (kind !== null) out.push({ path, kind });
  }

  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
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

  const entries = parsePorcelainEntries(raw.stdout);
  if (entries.length > MAX_AUDIT_FILES) {
    return { ok: false, reason: `本轮改动文件超过 ${MAX_AUDIT_FILES} 个` };
  }

  const stamps = await Promise.all(
    entries.map(async (entry): Promise<FileStamp> => {
      try {
        const s = await stat(join(projectPath, entry.path));
        // 状态码必须带上：账本靠 `??` / ` D` 区分新增与删除
        return { path: entry.path, size: s.size, mtimeMs: s.mtimeMs, xy: entry.xy };
      } catch {
        return { path: entry.path, size: -1, mtimeMs: -1, xy: entry.xy };
      }
    }),
  );
  return { ok: true, stamps };
}

/**
 * 一轮结束后生成核对结论。
 *
 * `before` 为 null 表示这一轮不需要核对（只讨论档 / 没有项目目录）。
 * `after` 可由调用方传入已取好的轮后快照 —— 写档收尾时同一份快照还要喂给
 * 改动账本，各自跑一次 `git status` 等于白付一次全仓遍历。
 */
export async function finishWriteAudit(
  projectPath: string | null,
  permission: ChatPermission | undefined,
  before: WorkspaceSnapshot | null,
  after?: WorkspaceSnapshot | null,
): Promise<string | null> {
  if (!before) return null;
  if (!before.ok) return auditWarning(permission, [], before.reason);
  if (!projectPath) return auditWarning(permission, [], '没有绑定项目目录');

  const snap = after ?? (await snapshotWorkspace(projectPath));
  if (!snap.ok) return auditWarning(permission, [], snap.reason);
  return auditWarning(permission, outOfScopePaths(permission, before.stamps, snap.stamps));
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
