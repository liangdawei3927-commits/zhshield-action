/**
 * 参谋会话的参数装配（17 号稿 §C.4–§C.6）。
 *
 * ## 为什么单独一个文件
 *
 * 这段逻辑与群聊完全无关：它只在「这个会话属于参谋群」时生效，而群聊侧
 * 必须拿到完全相同的旧参数（提示词逐字不变）。混在 `chat.ts` 的
 * `handleSend` 里会让那个函数同时承担两条互斥的路径，也让文件越过 400 行。
 *
 * ## 三条参数各自防的是什么
 *
 * - `workDir`：不传就等于参谋能读到**全部项目源码**，而且它自己都不知道越界
 * - `memoryBlock`：不传则参谋是个没有档案的普通顾问，等于整个功能没做
 * - 档位拒绝：`execute` / `pipeline` 一旦放行，参谋就能改文件
 */
import { app } from 'electron';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import type { getStaffGroup } from '@zh/db';

type Db = NonNullable<Parameters<typeof getStaffGroup>[0]>;

/**
 * 参谋档案目录。
 *
 * 与项目库、数据库**完全分开**：不进 git、不进 `zh-codeshield.db`，
 * 清项目库、删项目、重置数据库都不影响它（16 号稿 §2.1 S1）。
 *
 * ## 为什么不能直接用 `app.getPath('userData')`
 *
 * 它**在开发模式和打包版之间不是同一个目录**：
 *
 * | 运行方式 | userData |
 * |---|---|
 * | `pnpm dev` | `…/Application Support/@zh/desktop`（取自 package.json `name`） |
 * | 打包后 | `…/Application Support/智汇码盾`（取自 `productName`） |
 *
 * 档案是在开发期建的，就在前者里。打包版直接取 userData 会**指向一个空目录**，
 * 参谋于是永远答「档案里没有依据」——不报错、不崩溃，只是突然变笨，
 * 而没有任何迹象指向路径。
 *
 * 故：优先用已有档案的旧位置；都没有时才落到当前 userData。
 * 这条兼容一旦发布版也建立了档案，就应该改成「迁移一次」而不是每次猜。
 *
 * 惰性取 `app.getPath`：单测直接 import 本模块时没有 Electron 上下文，
 * 顶层调用会让整个模块在测试里加载失败。
 */
export function chiefOfStaffDir(): string {
  const current = join(app.getPath('userData'), 'chief-of-staff');
  const legacy = join(app.getPath('appData'), '@zh', 'desktop', 'chief-of-staff');
  // 旧位置有档案就以它为准：档案是用户长期积累的东西，
  // 宁可继续用旧路径，也不能让打包版从空白开始。
  return existsSync(join(legacy, 'index.md')) && !existsSync(join(current, 'index.md'))
    ? legacy
    : current;
}

/**
 * 档案目录里的每一项，**只在这里拼一次**。
 *
 * ## 为什么值得单列一个函数
 *
 * 2026-12-01 排查时我自己在这个目录里迷路过：`index.md` 在根、档案正文在
 * `profile/`、回测副本 `kit-tmp/` 也在根。当时按 `chief-of-staff/judgment-log.md`
 * 去找，报「文件不存在」，一度以为档案丢了。
 *
 * 根因不是目录长得乱，而是**路径没有单一来源**：`index.md` 由 `staffMemoryBlock`
 * 拼、`injection.log` 由 `logInjection` 拼、`profile/` 只在注释里提过。三处各写
 * 各的，加第四个文件时必然再写第四处，而任何一处写错都不会报错——只会静默
 * 读不到、静默写不进。
 *
 * 这里不搬动任何用户文件：目录布局是既成事实，档案是用户长期积累的东西，
 * 为了「整洁」去挪它，收益远小于风险。要修的是代码，不是数据。
 */
export function archivePaths(): {
  /** 档案根。也是参谋的 `workDir`——它据此读 `profile/` 里的正文 */
  root: string;
  /** 索引层：每轮注入的就是这一份 */
  index: string;
  /** 注入留痕 */
  injectionLog: string;
  /** 档案正文（judgment-log / identity / stance / bias-tags）所在目录 */
  profileDir: string;
} {
  const root = chiefOfStaffDir();
  return {
    root,
    index: join(root, 'index.md'),
    injectionLog: join(root, 'injection.log'),
    profileDir: join(root, 'profile'),
  };
}

/**
 * 本轮要注入的档案片段。
 *
 * 只送**索引层**（`index.md`）而不是全量：档案会一直变厚，全量注入会让每轮
 * 都贵且模糊；索引是手工维护、≤200 行、每条一句话的检索入口。具体条目由
 * 参谋在会话内按需自己读（它有这个目录的读权限）。
 *
 * 读不到时返回空串——空串让提示词逐字不变，等于「本轮没有档案」。
 * 这比抛错打断整轮好：档案目录被用户挪走时，参谋还能当普通顾问用。
 */
export function staffMemoryBlock(): string {
  try {
    return readFileSync(archivePaths().index, 'utf8').trim();
  } catch {
    return '';
  }
}

/** 注入日志单文件上限。超过就轮转，只留上一份 */
const INJECTION_LOG_MAX = 2 * 1024 * 1024;

/**
 * 记一条注入留痕（17 号稿 §C.5「必须留痕」）。
 *
 * ## 为什么必须记内容本身，而不只是记「注入了几条」
 *
 * 事后要回答的问题是「参谋当时为什么这么判」。只记条数答不了这个——
 * 档案每天都在变，同一个条数对应的可能是完全不同的内容。
 *
 * ## 为什么要轮转
 *
 * 每一轮都写一份完整索引（约 2KB），长期使用会无限增长。超上限时把
 * 当前文件改名为 `.1`、新开一份：保留最近两份，够回答「刚才那次为什么」，
 * 又不至于吃满磁盘。
 *
 * ## 为什么失败静默
 *
 * 写日志失败不该打断整轮对话。日志是审计设施，不是业务前提——
 * 这与 `staffMemoryBlock` 读不到时返回空串是同一条原则。
 */
export function logInjection(content: string, meta: { sessionId?: string } = {}): void {
  try {
    const paths = archivePaths();
    // 档案目录可能还不存在（全新安装、用户从未建过档案）。不先建目录的话
    // appendFileSync 会失败，而失败又会被下面的 catch 吞掉——日志看起来
    // 在写，实际一条没有。这正是「审计设施静默失效」，比不写更糟。
    mkdirSync(paths.root, { recursive: true });
    const file = paths.injectionLog;
    try {
      if (statSync(file).size > INJECTION_LOG_MAX) renameSync(file, `${file}.1`);
    } catch {
      // 文件还不存在，或改名失败：都不影响本次写入
    }
    const head = content === '' ? '(空：档案缺失或索引为空)' : content;
    const entry =
      `\n=== ${new Date().toISOString()} session=${meta.sessionId ?? '-'} ` +
      `bytes=${Buffer.byteLength(content, 'utf8')} ===\n${head}\n`;
    appendFileSync(file, entry, 'utf8');
  } catch {
    // 审计设施失败不打断业务
  }
}

/** 参谋只做判断，不支持的两档 */
const REJECTED_MODES = new Set(['execute', 'pipeline']);

/**
 * 档位校验：返回拒绝原因，允许则返回 null。
 *
 * **必须显式拒绝，不能指望自然失败**：
 * - `execute`：参谋是无执行者的单成员群，`pickSpeakersForMode` 照样返回自己。
 *   真正拦住它的是「写档必须绑定 projectPath」，而参谋的 projectPath 恒为
 *   null——一旦哪天那条约束放宽，参谋就静默获得了改文件能力。
 * - `pipeline`：单成员跑流水线只会在「执行者 / 审查者」之间死循环。
 */
export function staffModeRejection(
  isStaff: boolean,
  mode: string | undefined,
): string | null {
  if (!isStaff || !mode || !REJECTED_MODES.has(mode)) return null;
  return '参谋只做判断，不支持执行档与流水线档。要改代码请到项目群聊里。';
}

/**
 * 参谋会话要追加的轮次参数；群聊返回空对象。
 *
 * 返回空对象是刻意的：展开它等于什么都没加，群聊的提示词与旧行为**逐字相同**。
 */
export function staffRoundOpts(db: Db, isStaff: boolean): {
  workDir?: string;
  memoryBlock?: string;
} {
  if (!isStaff) return {};
  const memoryBlock = staffMemoryBlock();
  // 留痕只写不读，返回值与不写日志时**完全一致**——群聊侧的空对象语义
  // 也不能被这条副作用改变。
  logInjection(memoryBlock);
  return { workDir: chiefOfStaffDir(), memoryBlock };
}
