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
 * A1 检索已接入 `injection.maxEntries` / `maxTokens`；S1.5 起 `situation.enabled`
 * 也已生效（26 号稿 §四）；S3 起 `intervention.enabled` 生效（谏言开关）。
 * 其余字段仍只登记、不读取。处置纪律不变：
 * **只读真正会生效的字段**，读进来但不生效，等于换一种方式制造假象。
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
import {
  clampInt,
  MAX_MAX_ENTRIES,
  MAX_MAX_TOKENS,
  MIN_MAX_ENTRIES,
  MIN_MAX_TOKENS,
} from '../../src/agent-chat/staff-retrieval';

/** 索引注入的默认行数上限 */
export const DEFAULT_INDEX_MAX_LINES = 200;
/** 正文注入的默认条数上限（16 号稿 §7.1） */
export const DEFAULT_MAX_ENTRIES = 5;
/** 正文注入的默认 token 估算上限（16 号稿 §7.1） */
export const DEFAULT_MAX_TOKENS = 1200;
/** 项目态势卡默认开启（26 号稿 S1.5：缺省 true，可关） */
export const DEFAULT_SITUATION_ENABLED = true;
/** 矛盾主动提示默认开启（26 号稿 S3 谏言：缺省 true，可关） */
export const DEFAULT_INTERVENTION_ENABLED = true;

export interface StaffConfig {
  /** `ledger.indexMaxLines`：每轮注入的索引行数上限 */
  indexMaxLines: number;
  /** `injection.maxEntries`：每轮最多注入几条正文 */
  maxEntries: number;
  /** `injection.maxTokens`：每轮正文 token 估算上限 */
  maxTokens: number;
  /**
   * `situation.enabled`：是否把项目态势卡注入给参谋（26 号稿 S1.5）。
   *
   * 缺省 true：态势卡是 S1 的主交付，默认关等于功能没上。
   * 关掉之后行为与 S1 之前逐字一致（`situationBlock` 为空串）。
   */
  situationEnabled: boolean;
  /**
   * `intervention.enabled`：检出的改判 / 矛盾条目是否主动提示（26 号稿 S3 谏言）。
   *
   * 缺省 true。注意它与注入本身是两件事：关掉后冲突条目的**正文照旧注入**
   * （模型仍看得到），只是界面不再弹「档案里有一条与当前话题相关的改判」。
   * 拆开的理由：注入是数据通路，提示是注意力管理，用户想静音通知不应
   * 连带失去依据。
   */
  interventionEnabled: boolean;
}

/**
 * 尚未被任何代码消费的字段（**登记在案，不是遗漏**）。
 *
 * | 字段 | 归属条款 | 计划 |
 * |---|---|---|
 * | `injection.order` / `hardExclusions` | A1 检索排序 | 当前排序写死在 `staff-retrieval`；这两项接入前不得宣称可调 |
 * | `provider.reviewer` / `sameOriginCheck` | C1/C4 | 二审通道接入时移入；未接前不得对外宣称 |
 * | `output.tiers` | 待产品裁决 | 接线或从 config 删除，二选一，不允许长期悬空 |
 *
 * 本模块**刻意不读取**它们：读了却不生效，比不读更难排查（T-R1-4）。
 * 上线任何一项时，把它从本注释移进 `StaffConfig` 并补测试。
 */
export const UNCONSUMED_FIELDS =
  'injection.order/hardExclusions→待接入；provider.reviewer/sameOriginCheck→C1/C4；output.tiers→待产品裁决；均未消费，接入时移入 StaffConfig 并补测试';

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
    return {
      indexMaxLines: DEFAULT_INDEX_MAX_LINES,
      maxEntries: DEFAULT_MAX_ENTRIES,
      maxTokens: DEFAULT_MAX_TOKENS,
      situationEnabled: DEFAULT_SITUATION_ENABLED,
      interventionEnabled: DEFAULT_INTERVENTION_ENABLED,
    };
  }
  const cfg = parsed as {
    ledger?: { indexMaxLines?: unknown };
    injection?: { maxEntries?: unknown; maxTokens?: unknown };
    situation?: { enabled?: unknown };
    intervention?: { enabled?: unknown };
  } | null;
  return {
    indexMaxLines: clampInt(
      cfg?.ledger?.indexMaxLines,
      DEFAULT_INDEX_MAX_LINES,
      MIN_INDEX_LINES,
      MAX_INDEX_LINES,
    ),
    maxEntries: clampInt(
      cfg?.injection?.maxEntries,
      DEFAULT_MAX_ENTRIES,
      MIN_MAX_ENTRIES,
      MAX_MAX_ENTRIES,
    ),
    maxTokens: clampInt(
      cfg?.injection?.maxTokens,
      DEFAULT_MAX_TOKENS,
      MIN_MAX_TOKENS,
      MAX_MAX_TOKENS,
    ),
    // 只认布尔：字符串 "false" 当成脏值回落 true——`Boolean("false") === true`
    // 是这类开关最经典的静默失效，宁可忽略脏值也不反着来
    situationEnabled:
      typeof cfg?.situation?.enabled === 'boolean'
        ? cfg.situation.enabled
        : DEFAULT_SITUATION_ENABLED,
    interventionEnabled:
      typeof cfg?.intervention?.enabled === 'boolean'
        ? cfg.intervention.enabled
        : DEFAULT_INTERVENTION_ENABLED,
  };
}
