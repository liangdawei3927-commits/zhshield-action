/**
 * 每轮改动的行数统计（迁移 027 的 `added_lines` / `removed_lines`）。
 *
 * ## 为什么不用 `git diff --numstat`
 *
 * 它给的是**相对 HEAD** 的差异，不是相对轮前状态的。轮前本来就脏的文件
 * （`dirty_before = 1`）会把它上一轮遗留的改动也算进这一轮 —— 用户看到的
 * 「+10 −35」里有一半不是这次任务干的。要纠正它就得先把工作区存一次再比，
 * 而本仓明令禁止 `git stash`（见 AGENTS.md 的 Git 安全红线）。
 *
 * 轮前备份目录（`.zhshield/chat-ledgers/<round>/files/`）是**轮前那一刻**
 * 的真实内容，语义正对，而且已经在磁盘上了 —— 不必再跑一次全仓遍历。
 *
 * ## 为什么用逐行 diff 而不是「行数差」
 *
 * 行数差会把「把整个文件重写一遍」显示成 `+0 −0`：那比不显示更糟 ——
 * 用户会以为这一轮什么都没改。逐行匹配（Myers）能如实反映「换了写法」。
 *
 * ## 测不出来就留空
 *
 * 二进制文件、超出备份上限、轮前没留备份（`backup_rel` 为 NULL）——
 * 这三种情况两列都写 NULL，卡片上不显示行数。显示 `+0 −0` 是在声称
 * 「一行都没改」，与「测不出来」是两件完全不同的事。
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LEDGER_ROOT, type LedgerEntry, type RoundCapture } from './chat-write-ledger';

/** 单文件读取上限：与备份上限一致，超过的本来就没备份 */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** 单轮读取总量上限：防止一次收尾读几百 MB 把主进程卡住 */
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;

/** 一个文件的逐行差异；`null` = 测不出来 */
export interface LineDiff {
  added: number;
  removed: number;
}

/**
 * 逐行 diff（Myers 简化版）。
 *
 * ## 为什么自己写而不引入库
 *
 * AGENTS.md：不引入任何新的 npm 包。而这个算法在这里的需求极窄 ——
 * 只要求出「加了/删了多少行」，不要求最小编辑脚本。用最长公共子序列的
 * 长度就能精确算出：`added = b.length - lcs`，`removed = a.length - lcs`。
 *
 * ## 为什么按行取 LCS，且带上「一行内文本完全相等」的判据
 *
 * 它保证 `+3 −3` 与「真改了 3 行」对应，而不是「行数一样就算没变」。
 *
 * ## 复杂度
 *
 * 经典 LCS 是 O(n·m) 空间。大文件（几千行）会吃几百 MB，故超过行数阈值
 * 直接返回 null（测不出来），而不是把主进程拖垮。阈值见 `MAX_DIFF_LINES`。
 */
const MAX_DIFF_LINES = 20_000;

export function countLineDiff(before: string, after: string): LineDiff | null {
  const a = splitLines(before);
  const b = splitLines(after);
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;
  const lcs = longestCommonSubsequenceLength(a, b);
  return { added: b.length - lcs, removed: a.length - lcs };
}

/**
 * 把文本切成行。
 *
 * **末尾换行不算多一行**：`"a\nb\n"` 是 2 行（编辑器与 `wc -l` 都是这个口径）。
 * 少了这一步，「本轮新建一个 3 行文件」会被算成 4 行、把 `+3 −3` 报成 `+4 −4`。
 *
 * 两个入口（`countLineDiff` 与 `countLines`）必须共用它 —— 各切一套的话，
 * 「新增 3 行」在创建与修改两条路径上会给出不同的数。
 */
function splitLines(text: string): string[] {
  if (text === '') return [];
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text;
  return normalized.split('\n');
}

/**
 * 两行的最长公共子序列长度。
 *
 * 用滚动数组：只需保留上一行，空间从 O(n·m) 降到 O(m)。时间仍是 O(n·m)，
 * 所以调用方先用 `MAX_DIFF_LINES` 挡住太大的输入。
 */
function longestCommonSubsequenceLength(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  // 让 b 成为较短的一边：滚动数组按 b 的长度分配
  const [short, long] = b.length <= a.length ? [b, a] : [a, b];
  const width = short.length;
  let prev = new Array<number>(width + 1).fill(0);
  let cur = new Array<number>(width + 1).fill(0);

  for (let i = 1; i <= long.length; i += 1) {
    const row = long[i - 1];
    for (let j = 1; j <= width; j += 1) {
      cur[j] = row === short[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, cur[j - 1]!);
    }
    // 交换缓冲：cur 成为下一轮的 prev，避免每行重新分配
    const tmp = prev;
    prev = cur;
    cur = tmp;
    cur.fill(0);
  }
  return prev[width]!;
}

/** 含 NUL 字节即视为二进制：逐行切分对它没有意义 */
function looksBinary(buf: Buffer): boolean {
  return buf.includes(0);
}

async function readTextOrNull(path: string): Promise<string | null> {
  try {
    const buf = await readFile(path);
    if (buf.byteLength > MAX_FILE_BYTES) return null;
    if (looksBinary(buf)) return null;
    return buf.toString('utf-8');
  } catch {
    // 读不到（已被删除 / 权限 / 路径不存在）就是「测不出来」，不猜
    return null;
  }
}

/**
 * 给一批账本条目补上行数。
 *
 * 返回新的数组，不修改入参 —— 入参是 `collectLedgerEntries` 的产物，
 * 那个函数在别处也会被调用，就地改写会让「同一份 entries 两处结果不同」。
 *
 * 任何一步测不出来，就把那个文件的 `addedLines` / `removedLines` 置
 * `undefined`（`@zh/db` 写库时落成 NULL），而不是跳过整批：
 * 一个二进制文件不该让其余 7 个文件的统计也消失。
 */
export async function attachLineCounts(
  capture: RoundCapture,
  entries: readonly LedgerEntry[],
): Promise<LedgerEntry[]> {
  if (entries.length === 0) return [];

  const backupDir = join(capture.projectPath, LEDGER_ROOT, capture.roundId, 'files');
  let totalBytes = 0;
  const out: LedgerEntry[] = [];

  for (const entry of entries) {
    const diff = await diffOf(entry, backupDir, capture.projectPath, totalBytes);
    if (diff !== null) totalBytes += diff.bytes;
    out.push({
      ...entry,
      addedLines: diff?.value.added ?? undefined,
      removedLines: diff?.value.removed ?? undefined,
    });
  }

  return out;
}

/** 单个文件的行数差；同时回传这次读了多少字节，供总闸累计 */
async function diffOf(
  entry: LedgerEntry,
  backupDir: string,
  projectPath: string,
  consumedBytes: number,
): Promise<{ value: LineDiff; bytes: number } | null> {
  const currentPath = join(projectPath, entry.path);

  // 本轮新建：没有「之前」，全部算新增；本轮删除：没有「之后」，全部算删除。
  // 这两种都不需要备份（新文件本来就没备份），只看当前/备份一侧即可
  if (entry.changeKind === 'created') {
    const now = await readTextOrNull(currentPath);
    if (now === null) return null;
    return bounded(now, consumedBytes, () => ({ added: countLines(now), removed: 0 }));
  }
  if (entry.changeKind === 'deleted') {
    // 删除的文件只能从备份读；没备份就测不出来
    if (entry.backupRel === null) return null;
    const old = await readTextOrNull(join(backupDir, entry.backupRel));
    if (old === null) return null;
    return bounded(old, consumedBytes, () => ({ added: 0, removed: countLines(old) }));
  }

  // 修改：需要「轮前」与「轮后」两边，缺任一边都测不出来
  if (entry.backupRel === null) return null;
  const [old, now] = await Promise.all([
    readTextOrNull(join(backupDir, entry.backupRel)),
    readTextOrNull(currentPath),
  ]);
  if (old === null || now === null) return null;
  const bytes = Buffer.byteLength(old) + Buffer.byteLength(now);
  if (consumedBytes + bytes > MAX_TOTAL_BYTES) return null;
  const value = countLineDiff(old, now);
  return value === null ? null : { value, bytes };
}

/** 总量闸：单文件内容加上已读总量超限就放弃测量 */
function bounded(
  text: string,
  consumedBytes: number,
  compute: () => LineDiff,
): { value: LineDiff; bytes: number } | null {
  const bytes = Buffer.byteLength(text);
  if (consumedBytes + bytes > MAX_TOTAL_BYTES) return null;
  return { value: compute(), bytes };
}

/** 数一个文件有多少行（口径与 `countLineDiff` 共用 `splitLines`） */
function countLines(text: string): number {
  return splitLines(text).length;
}
