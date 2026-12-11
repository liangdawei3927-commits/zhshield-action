/**
 * 模型名 → 厂商归属 / 免费档 / 新旧程度的纯函数判定。
 *
 * ## 为什么需要这一层
 *
 * 菜单要回答三个问题，而这三个问题都只能从**模型名本身**算出来：
 *
 * 1. 「这条是不是本家的？」—— 用户 2026-12-01 的原话是「各家展示各家的最新几个，
 *    别混在一起」。于是每个 Agent 的菜单只留自己厂商的那几个档位；
 * 判定不能靠一张手写清单（清单必然过期），只能靠名字前缀。
 * 2. 「这条是不是免费的？」—— OpenCode 的菜单只显示免费档（成本恒为 0）。
 * 3. 「哪几个是「最新的几个」？」—— 菜单只留最近几代，否则 `opencode models`
 *    一次能吐出几十条，用户又要滚着找。
 *
 * 判定全部基于**命名约定**（`claude-*` / `gpt-*` / `gemini-*` / `deepseek-*` /
 * `composer*` / 国产族名），因为各家 CLI 给的清单里没有厂商字段：
 * OpenCode 是 `provider/model` 形式，CodeBuddy 只给裸名字。
 *
 * ## 与动态发现的关系
 *
 * 本文件不碰 IO：主进程把本机读到的模型名丢进来，这里负责「筛成自己家的几个」。
 * 这样「筛选口径」可以被单测钉死，而「怎么读到名字」不会把它拖进磁盘依赖。
 */

/** 模型所属厂商；`domestic` 是一族（混元 / 通义 / 智谱 / Kimi …），不是一家 */
export type ModelVendor =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'deepseek'
  | 'cursor'
  | 'xai'
  | 'domestic'
  | 'unknown';

/**
 * 国产模型族名。
 *
 * 只收**厂商自有的模型名**（混元 / 通义 / 智谱 / Kimi / 文心 / 豆包 / 星火 / 百川 / 阶跃），
 * 不收「DeepSeek」这类已单独成厂商的（它在 `modelVendor` 里先行命中）。
 * WorkBuddy（腾讯 CodeBuddy）的菜单按这张表挑国产档位显示。
 */
const DOMESTIC_FAMILIES: readonly string[] = [
  'hunyuan',
  'qwen',
  'tongyi',
  'glm',
  'chatglm',
  'zhipu',
  'kimi',
  'moonshot',
  'ernie',
  'wenxin',
  'doubao',
  'seed',
  'spark',
  'baichuan',
  'minimax',
  'abab',
  'step',
  'yi-',
  'lingyi',
  'internlm',
  'tiangong',
];

/**
 * 去掉 OpenCode 风格的 `provider/` 前缀。
 *
 * OpenCode 的模型名一律是 `anthropic/claude-sonnet-4-5`、`opencode/big-pickle` 这种
 * 两段式；其余各家都是裸名字。判定只看「模型那一段」，前缀只是路由信息。
 */
export function bareModelName(id: string): string {
  const trimmed = id.trim().toLowerCase();
  const slash = trimmed.lastIndexOf('/');
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

/** name 是否以给定前缀之一开头 */
function startsWithAny(name: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => name.startsWith(prefix));
}

/** 一条命名约定规则：命中即归属该厂商 */
interface VendorRule {
  vendor: ModelVendor;
  matches: (name: string) => boolean;
}

/**
 * 按命名约定判厂商的有序表，先到先得。
 *
 * 抽成表而不是一长串 if：判定项再多也只是往表里加一行，`modelVendorOf`
 * 本身的圈复杂度不跟着涨。顺序即优先级（DeepSeek 要在国产族之前命中，故单列）。
 */
const VENDOR_RULES: readonly VendorRule[] = [
  // Anthropic：Claude 全家都以 claude 开头（旧版 alias 单独判，别名永远指向最新版）
  {
    vendor: 'anthropic',
    matches: (n) =>
      startsWithAny(n, ['claude']) || ['sonnet', 'opus', 'haiku', 'fable'].includes(n),
  },
  // OpenAI：gpt-* / o3 / o4 系列 / codex-* / chatgpt-*
  {
    vendor: 'openai',
    matches: (n) => startsWithAny(n, ['gpt', 'codex', 'chatgpt']) || /^o[1-9](-|$)/.test(n),
  },
  { vendor: 'google', matches: (n) => startsWithAny(n, ['gemini', 'gemma']) },
  { vendor: 'deepseek', matches: (n) => startsWithAny(n, ['deepseek']) },
  // Cursor 自家模型：composer / cursor-*
  { vendor: 'cursor', matches: (n) => startsWithAny(n, ['composer', 'cursor']) },
  // Cursor 菜单里那两条 Grok 档位：Cursor 直接提供，故算在 Cursor 那一侧（见 PROVIDER_VENDOR）
  { vendor: 'xai', matches: (n) => startsWithAny(n, ['grok']) },
  { vendor: 'domestic', matches: (n) => startsWithAny(n, DOMESTIC_FAMILIES) },
];

/** 模型归属哪一家（按命名约定判定，未知归 `unknown`） */
export function modelVendorOf(id: string): ModelVendor {
  const name = bareModelName(id);
  if (name === '') return 'unknown';
  return VENDOR_RULES.find((rule) => rule.matches(name))?.vendor ?? 'unknown';
}

/**
 * 每个厂商通道「本家」包含哪些模型厂商（一个通道可以有多族）。
 *
 * - `workbuddy` 对应 `domestic`：腾讯 CodeBuddy 在国内版里给的是混元 + 各家国产档位，
 *   用户要求「国产的都显示」，故它不按单一厂商收窄（判定函数里已含 DeepSeek）。
 * - `cursor` 对应 `cursor` + `xai`：Cursor 的模型列表里 Composer 与 Grok 并列
 *   （2026-12-01 用户截图：Grok 4.7 / Grok 4.6 Fast / Composer 2.5 Fast / Composer 2.5），
 *   两族都算「Cursor 自己那几个」，既不漏也不把别家的模型混进来。
 * - `opencode` 没有对应厂商值：它是多模型路由，菜单按「只显示免费」收窄（见 `isFreeModel`）。
 */
export const PROVIDER_VENDOR: Readonly<Record<string, readonly ModelVendor[]>> = {
  claude: ['anthropic'],
  codex: ['openai'],
  gemini: ['google'],
  deepseek: ['deepseek'],
  cursor: ['cursor', 'xai'],
  workbuddy: ['domestic'],
  // GLM 属国产族（`glm` / `chatglm` / `zhipu` 都归 domestic），判定见 VENDOR_RULES
  glm: ['domestic'],
};

/**
 * 是否免费档。
 *
 * 依据 `opencode models` 的实际输出：OpenCode Zen 的免费档一律带 `-free` 后缀，
 * 另有 `opencode/big-pickle` 这一条实测成本恒为 0 却没有后缀（2026-11-30 实测）。
 * 其余档位都是付费的，混进「免费」菜单会让这句话名不副实。
 */
export function isFreeModel(id: string): boolean {
  const name = bareModelName(id);
  return name.endsWith('-free') || name === 'big-pickle';
}

/** 是否国产档位（WorkBuddy 菜单的收窄口径） */
export function isDomesticModel(id: string): boolean {
  return modelVendorOf(id) === 'domestic' || modelVendorOf(id) === 'deepseek';
}

/**
 * 把小版本号抽成可比较的数组：`gemini-2.5-pro` → [2,5]，`claude-sonnet-4-5` → [4,5]。
 *
 * 「最新的几个」必须真的按新旧排，而不是按 CLI 的输出顺序（各家顺序不统一：
 * OpenCode 按 provider 字母序、CodeBuddy 按内置表顺序）。取第一段连续数字即可 ——
 * 模型名的代际号总在最靠前的位置，后面的数字多是尺寸 / 日期，混进来会让
 * `gemini-2.5-pro` 被 `gemini-2.5-flash-lite` 这种比下去。
 *
 * 日期式版本（`...-2025-08-07`）也走同一条路径：它的第一段数字是 2025，
 * 与代际号不可比，但不至于把顺序整个打乱（同类之间仍按原顺序）。
 */
function recencyKey(id: string): number[] {
  const match = bareModelName(id).match(/(\d+(?:\.\d+)*)/);
  if (!match) return [];
  return match[1].split('.').map((part) => Number.parseInt(part, 10));
}

/** 按新→旧排序（同代保持传入顺序，不引入随机性） */
export function latestFirst<T extends { id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const ka = recencyKey(a.id);
    const kb = recencyKey(b.id);
    const n = Math.max(ka.length, kb.length);
    for (let i = 0; i < n; i += 1) {
      const va = ka[i];
      const vb = kb[i];
      // 缺段按 -1：`gpt-5` 比 `gpt-5.1` 旧，`gemini-2.5` 比 `gemini-3` 旧
      const diff = (vb ?? -1) - (va ?? -1);
      if (diff !== 0) return diff;
    }
    return 0;
  });
}

/**
 * 档位强弱关键词（「自动」档位排序的第二权重，见 {@link modelStrength}）。
 *
 * 用户 2026-12-08 的要求是「默认就是自动读取各家最新、最强的那个模型」：
 * 代际号回答「最新」，这组词回答「同代里谁更强」。词表只收**广泛且稳定**的
 * 命名（各家新旗舰起名一时一变，漏掉的按 0 分处理即可，不会把排序弄错）。
 */
const STRENGTH_WORDS: readonly (readonly [string, number])[] = [
  ['fable', 60],
  ['opus', 50],
  ['max', 40],
  ['ultra', 40],
  ['pro', 30],
  ['high', 30],
  ['thinking', 15],
  ['reason', 15],
  ['codex', 15],
];

/** 轻量/快速档的减分：同代里它们永远不该被「自动」选中 */
const WEAK_WORDS: readonly (readonly [string, number])[] = [
  ['fast', -10],
  ['mini', -25],
  ['flash', -25],
  ['lite', -25],
  ['low', -25],
  ['haiku', -25],
  ['nano', -25],
  ['small', -20],
];

/**
 * 模型名的代际号：取第一个**独立的**版本段（`5` / `5.2` / `2.5`）。
 *
 * 与 {@link latestFirst} 的宽松取数不同，这里只认整段都是数字的 token：
 * `flint-40b-free` 的 `40b` 是参数规模、`hy4-flash` 的 `4` 是产品代号，
 * 都不是代际号 —— 混进来会让「自动」选中一个 40B 小模型。
 * `5p3`（「p 代替小数点」，GLM 家规）与 `v4.1`（OpenCode 的 v 前缀写法）
 * 先归一成标准写法再判定。
 */
function versionNumber(id: string): number {
  const parts = bareModelName(id)
    .split(/[-_]/)
    .filter((part) => part !== '')
    .map((part) => part.replace(/(\d)p(\d)/g, '$1.$2').replace(/^v(\d+(?:\.\d+)*)$/, '$1'));
  const token = mergeVersionParts(parts).find((part) => VERSION_TOKEN.test(part));
  if (!token) return 0;
  const [major, minor = '0'] = token.split('.');
  return Number.parseInt(major ?? '0', 10) * 100 + Number.parseInt(minor, 10);
}

/**
 * 「最新最强」排序分：代际号为主键，强弱词为次键。
 *
 * 代际差一步就压过任何关键词加减（1000 vs ±100）：`gpt-6.1-sol` 这种
 * 起名里没有历史关键词的新旗舰，也能稳稳压过上一代的 `gpt-5-codex`。
 * 同代之内再由 `max / pro / codex` 与 `mini / flash / fast` 分出旗舰与轻量。
 */
export function modelStrength(id: string): number {
  const parts = bareModelName(id)
    .split(/[-_]/)
    .filter((part) => part !== '');
  let words = 0;
  for (const [word, weight] of STRENGTH_WORDS) if (parts.includes(word)) words += weight;
  for (const [word, weight] of WEAK_WORDS) if (parts.includes(word)) words += weight;
  return versionNumber(id) * 1000 + words;
}

/**
 * 按该通道的口径收窄本机读到的模型名。
 *
 * - OpenCode → 只留免费档（用户明确要求「只显示免费的就行」）
 * - WorkBuddy → 只留国产族（用户要求「国产的都显示」）
 * - 其余 → 只留自己那一家的（Claude 只留 Anthropic、Codex 只留 OpenAI …）
 *
 * `unknown` 一律剔除：把判不出来源的模型塞进「本家」段，等于又把各家烩在一锅里，
 * 而这正是这次要消灭的东西。判不出来时用户仍有菜单底部的自定义输入可用。
 */
export function narrowToOwnVendor(provider: string, ids: readonly string[]): string[] {
  const ownVendors = PROVIDER_VENDOR[provider];
  return ids.filter((id) => {
    if (id.trim() === '') return false;
    if (provider === 'opencode') return isFreeModel(id);
    if (ownVendors === undefined) return false;
    // WorkBuddy 的「国产」是一族（含 DeepSeek），判定口径统一收在 isDomesticModel
    if (ownVendors.includes('domestic')) return isDomesticModel(id);
    return ownVendors.includes(modelVendorOf(id));
  });
}

/**
 * 把模型名变成菜单显示名。
 *
 * 两条规则都来自用户的实际反馈（2026-12-01）：
 *
 * 1. **去掉与本家重复的厂商前缀**：本机读到的 `claude-opus-5-5-low` 若直译，
 *    菜单里会写成「Claude Opus 5.5 LOW」—— 而菜单本来就只列 Claude 自己家的档位，
 *    前面那个 Claude 是纯粹的噪音。用户原话：「把前缀 Claude 删除，只要后面的
 *    Opus 5.5…」。故传了 `vendorLabel` 且首段与它同名时，这段直接丢掉
 *    （Codex 菜单里的 `gpt-5-2-codex` 不受影响：`gpt` ≠「Codex」，并不重复）。
 * 2. **把被连字符拆开的版本号拼回去**：`5-5` 是「5.5」而不是「5 5」。
 *    只有相邻两段都是短数字（≤3 位）时才拼，日期式尾巴（`...-4-20250514`）
 *    不会被拼成「4.20250514」。
 *
 * 其余部分照旧：`anthropic/claude-sonnet-4-5` 这类路由前缀在 `bareModelName` 里已剥掉，
 * 首字母大写，`gpt` 固定写成「GPT」，三字母以内的小写词（low / fast / pro）保持大写。
 */
export function modelDisplayName(id: string, vendorLabel?: string): string {
  const name = bareModelName(id);
  if (name === '') return id;

  let parts = name.split(/[-_]/).filter((part) => part !== '');
  const first = parts[0];
  if (vendorLabel && first && first.toLowerCase() === vendorLabel.trim().toLowerCase()) {
    parts = parts.slice(1);
  }
  if (parts.length === 0) return id;

  return mergeVersionParts(parts)
    .map((part) => {
      if (/^\d/.test(part)) return part;
      if (part.toLowerCase() === 'gpt') return 'GPT';
      if (part.length <= 3 && part === part.toLowerCase()) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/** 可参与版本号拼接的段：单段短数字，或已经拼成的两段短数字 */
const VERSION_TOKEN = /^\d{1,3}(\.[0-9]{1,3})?$/;

/** 相邻的短数字段合成版本号：`opus-5-5-low` → `opus`、`5.5`、`low` */
function mergeVersionParts(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const prev = out[out.length - 1];
    // 最多拼到三段（5.5.1）：再往后是构建号 / 日期，并进版本号只会更难读
    const joinable =
      prev !== undefined &&
      VERSION_TOKEN.test(prev) &&
      VERSION_TOKEN.test(part) &&
      prev.split('.').length < 3;
    if (joinable) out[out.length - 1] = `${prev}.${part}`;
    else out.push(part);
  }
  return out;
}
