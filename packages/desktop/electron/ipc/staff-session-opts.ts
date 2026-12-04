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
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { getStaffGroup } from '@zh/db';
import {
  coldStartPromptFor,
  coldStartStateSkipped,
  isColdStartSkip,
  type ColdStartHooks,
  type ColdStartPrompt,
} from '../../src/agent-chat/chat-cold-start';
import { selectStaffEntries } from '../../src/agent-chat/staff-retrieval';
import { loadStaffConfig, pathExists } from './staff-config';
import {
  markStaffOnboardingAsked,
  markStaffOnboardingSkipped,
  readStaffOnboarding,
} from './staff-onboarding';

type Db = NonNullable<Parameters<typeof getStaffGroup>[0]>;

/**
 * 参谋与专家同源检测（16 号稿 §8.1 的代码校验）。
 *
 * ## 为什么只比 provider，不比 model
 *
 * 设计规则定的是「不同厂商」：同厂的两个模型仍共享同一批训练习性与盲区，
 * 换一个模型名不等于换了一双眼睛。大小写与空白归一，避免 `DeepSeek`
 * 与 `deepseek` 被当成两家，让提示永远不出现。
 *
 * 返回命中的 provider（去重、小写）；空数组表示不同源。
 */
export function sameOriginProviders(
  staffProvider: string,
  memberProviders: readonly string[],
): string[] {
  const staff = staffProvider.trim().toLowerCase();
  if (staff === '') return [];
  const hits = new Set<string>();
  for (const raw of memberProviders) {
    const provider = raw.trim().toLowerCase();
    if (provider !== '' && provider === staff) hits.add(provider);
  }
  return [...hits];
}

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
export async function chiefOfStaffDir(): Promise<string> {
  const current = join(app.getPath('userData'), 'chief-of-staff');
  const legacy = join(app.getPath('appData'), '@zh', 'desktop', 'chief-of-staff');
  // 旧位置有档案就以它为准：档案是用户长期积累的东西，
  // 宁可继续用旧路径，也不能让打包版从空白开始。
  // 这两次探测是启动/每轮路径上的小 stat，异步即可（no-fs-sync 门禁）；
  // 两者互不依赖，并行判。
  const [legacyHas, currentHas] = await Promise.all([
    pathExists(join(legacy, 'index.md')),
    pathExists(join(current, 'index.md')),
  ]);
  return legacyHas && !currentHas ? legacy : current;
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
export async function archivePaths(): Promise<{
  /** 档案根。也是参谋的 `workDir`——它据此读 `profile/` 里的正文 */
  root: string;
  /** 索引层：每轮注入的检索入口 */
  index: string;
  /** 注入留痕 */
  injectionLog: string;
  /** 档案正文（judgment-log / identity / stance / bias-tags）所在目录 */
  profileDir: string;
  /** 正文条目：A1 按当前问题从这里检索 */
  judgmentLog: string;
}> {
  const root = await chiefOfStaffDir();
  const profileDir = join(root, 'profile');
  return {
    root,
    index: join(root, 'index.md'),
    injectionLog: join(root, 'injection.log'),
    profileDir,
    judgmentLog: join(profileDir, 'judgment-log.md'),
  };
}

/**
 * 本轮要注入的档案片段 **及其状态**（24 号稿 R1 / R2）。
 *
 * ## 为什么返回状态而不只是字符串
 *
 * 读不到档案时参谋会一本正经地答「档案里没有依据」——这句话本身是对的，
 * 但用户无从分辨「档案里确实没这条」与「档案压根没被读到」。前者是参谋在
 * 如实回答，后者是功能坏了，界面却完全一样（21 号稿缺口 2a）。
 *
 * 状态里只放**用户能据此行动**的三项：缺失、截断、字节数。不放路径——
 * 路径是排障信息，塞进对话只会让用户更困惑。
 *
 * ## 截断
 *
 * `config.json` 的 `ledger.indexMaxLines` 在此生效（R1）。超限时保留前 N 行
 * 并追加一行说明，让模型知道「你看到的不是全量」，而不是把残缺索引当成全部。
 */
export interface StaffMemory {
  /** 本轮注入的正文（可为空串，表示本轮没有档案） */
  content: string;
  /** 档案缺失或索引为空 —— 与「有档案但没这条」是两件事，必须能区分 */
  missing: boolean;
  /**
   * 档案里是否有**真实判断条目**（不是索引模板）。
   *
   * 冷启动必须看它，不能看 `content` 是否为空：全新安装会写一份索引模板，
   * 内容非空但一条判断都没有；跳过后档案仍然为空，按内容判空会重复第一问。
   */
  hasEntries: boolean;
  /** 是否按 `indexMaxLines` 截断过 */
  truncated: boolean;
  /** 生效的行数上限（提示文案里要写出来） */
  maxLines: number;
  /** 本轮注入的正文条目数（0 = 只有索引） */
  bodyEntries: number;
  /** 正文估算 token 数（不含索引） */
  bodyTokens: number;
}

/**
 * 索引里的真实条目行：`- MM-DD ... 【亲口】/【回溯】`。
 *
 * 模板里的 `- **【亲口】**：...` 不以日期开头，因此不会被误判成条目。
 */
const INDEX_ENTRY_LINE = /^- \d{2}-\d{2}\s+.*【(?:亲口|回溯)】/m;
/** 正文条目的稳定标记；有 ID 才算一条真正写过的判断 */
const LOG_ENTRY_ID = /^- ID：/m;
/** 旧档案可能还没有稳定 ID；`###` 条目本身也证明正文非空 */
const LOG_ENTRY_HEADING = /^###\s+/m;

function textHasEntries(text: string): boolean {
  return INDEX_ENTRY_LINE.test(text) || LOG_ENTRY_ID.test(text) || LOG_ENTRY_HEADING.test(text);
}

export async function readStaffMemory(query?: string): Promise<StaffMemory> {
  const paths = await archivePaths();
  const { indexMaxLines: maxLines, maxEntries, maxTokens } = await loadStaffConfig(paths.root);
  let raw: string;
  try {
    // 异步读：主进程同步 IO 会阻塞主线程（no-fs-sync 门禁）
    raw = (await readFile(paths.index, 'utf8')).trim();
  } catch {
    // 档案目录被用户挪走时，参谋还能当普通顾问用（不抛错打断整轮）
    return {
      content: '',
      missing: true,
      hasEntries: false,
      truncated: false,
      maxLines,
      bodyEntries: 0,
      bodyTokens: 0,
    };
  }
  if (raw === '') {
    return {
      content: '',
      missing: true,
      hasEntries: false,
      truncated: false,
      maxLines,
      bodyEntries: 0,
      bodyTokens: 0,
    };
  }

  const lines = raw.split('\n');
  const indexContent =
    lines.length <= maxLines
      ? raw
      : `${lines.slice(0, maxLines).join('\n')}\n（索引已截断：本轮只注入前 ${maxLines} 行，完整档案在 index.md）`;

  // A1：只有拿到当前问题才检索正文；无问题时保持旧的「只注入索引」行为，
  // 避免测试与既有调用方在无意中吃进一份随机的正文。
  let body = '';
  let bodyEntries = 0;
  let bodyTokens = 0;
  let log = '';
  const q = (query ?? '').trim();
  if (q !== '') {
    try {
      log = (await readFile(paths.judgmentLog, 'utf8')).trim();
      if (log !== '') {
        const result = selectStaffEntries(raw, log, { query: q, maxEntries, maxTokens });
        body = result.body;
        bodyEntries = result.entries.length;
        bodyTokens = result.tokens;
      }
    } catch {
      // 正文缺失不影响索引；参谋仍能按索引回答
    }
  }

  // 索引里有真实条目就直接判非空；否则再看正文。全新安装只有索引模板，
  // 这一步会读到 false，冷启动才不会被模板“骗”成已有档案。
  let hasEntries = textHasEntries(raw);
  if (!hasEntries && log === '') {
    try {
      log = (await readFile(paths.judgmentLog, 'utf8')).trim();
    } catch {
      // 正文不存在时保持 false
    }
  }
  if (!hasEntries) hasEntries = textHasEntries(log);

  return {
    content: body === '' ? indexContent : `${indexContent}\n\n${body}`,
    missing: false,
    hasEntries,
    truncated: lines.length > maxLines,
    maxLines,
    bodyEntries,
    bodyTokens,
  };
}

/**
 * 本轮要注入的档案片段（保留旧签名，供既有调用方与测试逐字不变）。
 *
 * 只送**索引层**（`index.md`）而不是全量：档案会一直变厚，全量注入会让每轮
 * 都贵且模糊；索引是手工维护、≤200 行、每条一句话的检索入口。具体条目由
 * 参谋在会话内按需自己读（它有这个目录的读权限）。
 *
 * 读不到时返回空串——空串让提示词逐字不变，等于「本轮没有档案」。
 * 需要状态的地方用 `readStaffMemory`。
 */
export async function staffMemoryBlock(query?: string): Promise<string> {
  return (await readStaffMemory(query)).content;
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
export async function logInjection(
  content: string,
  meta: { sessionId?: string } = {},
): Promise<void> {
  try {
    const paths = await archivePaths();
    // 档案目录可能还不存在（全新安装、用户从未建过档案）。不先建目录的话
    // 追加会失败，而失败又会被下面的 catch 吞掉——日志看起来在写，
    // 实际一条没有。这正是「审计设施静默失效」，比不写更糟。
    await mkdir(paths.root, { recursive: true });
    const file = paths.injectionLog;
    try {
      const info = await stat(file);
      if (info.size > INJECTION_LOG_MAX) await rename(file, `${file}.1`);
    } catch {
      // 文件还不存在，或改名失败：都不影响本次写入
    }
    const head = content === '' ? '(空：档案缺失或索引为空)' : content;
    const entry =
      `\n=== ${new Date().toISOString()} session=${meta.sessionId ?? '-'} ` +
      `bytes=${Buffer.byteLength(content, 'utf8')} ===\n${head}\n`;
    await appendFile(file, entry, 'utf8');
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
 *
 * ## 为什么不拦 debate / rebut（24 号稿 R4 的裁定）
 *
 * 17 号稿 §C.6 的表格写过「这两档一律拒绝」，同一节的逐档说明却标它们可跑——
 * 规格自相矛盾。裁定是**回落而不拒绝**：这两档不是危险动作，参谋会话里出现
 * 通常只是渲染层带上了项目群的残留偏好（见 `staff-round-cap-exemption`
 * 那条用例的现场）。报错会让用户在参谋里莫名被拦，而参谋界面没有切档入口，
 * 他连「改回交流档」都做不到。回落路径在 `chat.ts`（`mode` 置 undefined）。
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
 *
 * `staffMemory` 是只读的状态回执，**不进提示词**：它给 `chat.ts` 判断要不要
 * 发降级提示用（24 号稿 R2）。群聊侧仍然只有空对象，语义不变。
 *
 * `sessionId` 只进留痕、不进返回值：没有它，`injection.log` 每行都是
 * `session=-`，事后只能凭时间猜「这条注入属于哪次会话」（17 号稿 §C.5
 * 要求留痕能回答「参谋当时为什么这么判」）。群聊侧不写日志，故无此项。
 */
export interface StaffRoundOpts extends ColdStartHooks {
  workDir?: string;
  memoryBlock?: string;
  staffMemory?: StaffMemory;
}

export async function staffRoundOpts(
  db: Db,
  isStaff: boolean,
  sessionId?: string,
  query?: string,
): Promise<StaffRoundOpts> {
  if (!isStaff) return {};
  const memory = await readStaffMemory(query);
  // 留痕只写不读，返回值与不写日志时**完全一致**——群聊侧的空对象语义
  // 也不能被这条副作用改变。await 是让「本轮已开始」与「留痕已落盘」同序；
  // 写失败已在 logInjection 内部吞掉，不会打断业务。
  await logInjection(memory.content, { sessionId });

  // 冷启动只看“有没有真实条目”，不看注入字符串是否为空：全新安装的索引
  // 模板内容非空，按字符串判空会让冷启动永远不触发；跳过后档案仍为空，
  // 再按字符串判空又会重复第一问。状态持久化见 `staff-onboarding.ts`。
  let profileColdStart: ColdStartPrompt = { kind: 'off' };
  let onProfileColdStartAsked: StaffRoundOpts['onProfileColdStartAsked'];
  if (!memory.hasEntries) {
    const paths = await archivePaths();
    let state = await readStaffOnboarding(paths.root);
    if (isColdStartSkip(query ?? '') && !state.completed) {
      await markStaffOnboardingSkipped(paths.root);
      state = coldStartStateSkipped(state);
    }
    profileColdStart = coldStartPromptFor(state, {
      archiveEmpty: true,
      userText: query,
    });
    if (profileColdStart.kind !== 'off') {
      const prompt = profileColdStart;
      onProfileColdStartAsked = async () => {
        await markStaffOnboardingAsked(paths.root, prompt);
      };
    }
  }

  return {
    workDir: await chiefOfStaffDir(),
    memoryBlock: memory.content,
    staffMemory: memory,
    profileColdStart,
    ...(onProfileColdStartAsked === undefined
      ? {}
      : { onProfileColdStartAsked }),
  };
}
