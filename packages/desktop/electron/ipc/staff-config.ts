/**
 * 参谋档案目录里 `config.json` 的读取（24 号稿 R1）。
 *
 * ## 为什么需要「只读一部分」
 *
 * 2026-12-03 核对发现：`config.json` 里声明了 `injection.maxEntries` /
 * `maxTokens` / `order` / `hardExclusions`、`intervention.*` 等一整套参数，
 * 但没有任何代码读取它们。这在工程上是最危险的一种假象 —— 维护者会以为
 * 这些闸在生效，实际行为却是把整个 `index.md` 全文注入。
 *
 * 处置不是「把整份都读进来」，而是**只读真正会生效的字段**：
 *
 * - `ledger.indexMaxLines`：索引注入的行数上限，本轮即生效；
 * - 其余字段一律不读，并在下方登记「尚未消费、M3 检索落地时接入」。
 *
 * 读进来但不生效，等于换一种方式制造假象。
 *
 * ## 为什么传入 root 而不是自己调 `archivePaths()`
 *
 * `staff-session-opts.ts` 要 import 本模块，本模块若反向 import 它会成环。
 * 由调用方把根目录传进来，依赖方向单一：session-opts → config。
 *
 * ## 为什么是异步
 *
 * 主进程同步 IO 会阻塞主线程（`no-fs-sync` 门禁，CI 强制 0 处）。
 * 这里读的是每轮对话路径上的小文件，异步的代价可以忽略。
 *
 * ## 为什么失败静默
 *
 * 与 `readStaffMemory` 同一条纪律：配置读坏不该打断整轮对话，
 * 逐字段回落默认值即可。档案是用户长期积累的数据，配置文件只是调参。
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** 索引注入的默认行数上限 */
export const DEFAULT_INDEX_MAX_LINES = 200;

export interface StaffConfig {
  /** `ledger.indexMaxLines`：每轮注入的索引行数上限 */
  indexMaxLines: number;
}

/**
 * 尚未被任何代码消费的字段（**登记在案，不是遗漏**）。
 *
 * - `injection.maxEntries` / `maxTokens` / `order` / `hardExclusions`：M3 检索排序
 * - `intervention.*`：M3 主动干预
 * - `provider.reviewer` / `sameOriginCheck`：验收前沙盘的二审，尚未接
 * - `output.tiers`：档位切换，尚未由代码读取
 *
 * 本模块**刻意不读取**它们：读了却不生效，比不读更难排查。
 * 上线任何一项时，把它从本注释移进 `StaffConfig` 并补测试。
 */
export const UNCONSUMED_FIELDS =
  'injection.* / intervention.* / provider.* / output.tiers 尚未消费；接入时须同步移入 StaffConfig 并补测试';

/**
 * 路径是否存在；异常一律当「不存在」。
 *
 * 放在本模块是因为它是参谋档案侧最底层的依赖（`staff-config` 不 import 任何
 * 参谋模块，依赖方向单一），`staff-archive` 与 `staff-session-opts` 都要用它。
 * 两处各写一份曾被 zhcheck 判成 duplicated-code —— 这种「六行的 try/catch
 * 复制」最容易被当成无害，但它复制的是判据本身。
 */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** 合理区间：防止配置写成荒谬值把注入撑爆或截成 0 行 */
const MIN_INDEX_LINES = 1;
const MAX_INDEX_LINES = 2000;

function normalizeLines(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_INDEX_MAX_LINES;
  return Math.min(MAX_INDEX_LINES, Math.max(MIN_INDEX_LINES, n));
}

/**
 * 读 `config.json`；文件缺失、非法 JSON、字段类型不对一律回落默认。
 *
 * 不抛错：调用方在每轮对话的路径上，任何抛出都会变成「参谋突然不会说话」。
 */
export async function loadStaffConfig(root: string): Promise<StaffConfig> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
  } catch {
    // 缺文件 / 非法 JSON：整份回落默认。这里只吞「读+解析」，字段归一在下面
    return { indexMaxLines: DEFAULT_INDEX_MAX_LINES };
  }
  const ledger = (parsed as { ledger?: { indexMaxLines?: unknown } } | null)?.ledger;
  return { indexMaxLines: normalizeLines(ledger?.indexMaxLines) };
}
