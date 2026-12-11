/**
 * 各厂商的「本家模型」清单（编辑表单 / 群成员行的模型选择器共用同一份真源）。
 *
 * ## 规则（2026-12-01 用户明确要求）
 *
 * 「各家展示各家的最新几个版本就行，不要所有模型混在一起」：
 *
 * | 通道 | 菜单里出现什么 |
 * |---|---|
 * | Claude | 只有 Anthropic 自家档位（opus / sonnet / haiku / fable 这些 alias） |
 * | Codex | 只有 OpenAI 自家档位 |
 * | Gemini | 只有 Google 自家档位 |
 * | Cursor | 只有 Cursor 自家档位（Composer） |
 * | OpenCode | **只有免费档**（`opencode models` 里名字带 `-free` 的与 `big-pickle`） |
 * | WorkBuddy | CLI 实测支持的国产档位（hy4 / DeepSeek / GLM / Kimi / MiniMax 的真实 ID，免费档优先） |
 * | DeepSeek | 只有它自己（`dsh headless` 没有 `--model`，只给「自动（由 CLI 决定）」） |
 *
 * 之前那版把「本家 → 免费 → 其他厂商」三段全铺开，于是 Claude 的菜单里能看到
 * GPT、Gemini、Nemotron —— 用户看到的就是「一锅烩」。跨厂商段整段删掉：
 * 想看别家的模型，就换一个别家的 Agent。
 *
 * ## 首项是「自动」，不是「默认」（2026-12-08 用户明确要求）
 *
 * 用户原话：不要写「默认」两个字 —— 用户不知道实际用的是哪个模型，
 * 而且每出一代新旗舰都要手动改动一遍，「每次改的好烦」。
 *
 * 于是空值（首项）的语义改成 **自动跟随该家最新最强的模型**：
 * - 菜单首项标签直接写出解析结果（`自动 · Opus 5.5 High`），重开菜单即为新答案；
 * - 角标 / 触发器显示解析到的具体模型名（不再是「默认」两个字）；
 * - 发言时主进程用同一份 {@link resolveAutoModel} 结果显式传 `--model`
 *   （见 `electron/ipc/chat-round-speak.ts`），界面看到的 = 实际调用的。
 *
 * 「最新最强」的排序口径（代际号为主、max / pro / codex 与 mini / flash / fast
 * 为次）在 `model-vendor.ts` 的 `modelStrength` 里，单测直接钉那里。
 *
 * ## 静态清单只是兜底，真源是本机 CLI
 *
 * 静态项的取舍：
 * 1. 首项恒为空值（自动档），最安全；
 * 2. Claude 只放官方 alias（不带版本号）—— alias 本身永远指向最新版，
 *    这是唯一不会过期的写法；
 * 3. 其余各家只放**当前公开的族名**做快捷入口，具体版本靠运行时发现补齐。
 *
 * 运行时那一半在 `electron/model-local-discovery.ts` 里：它去读本机各家的
 * 真实清单（`opencode models`、各家配置文件里的 model 字段…），
 * 有新版本时自动出现在菜单顶部，不需要改代码。静态清单只为
 * 「CLI 不在 / 读不到」时兜底，两者由 {@link modelOptionsFor} 合并。
 *
 * 判「哪条算本家」「哪条免费」「哪个更新」「哪个最强」的口径全在 `model-vendor.ts`，
 * 单测直接钉那里，本文件不重复实现一遍正则。
 *
 * ## 菜单只列档位，不写说明、不放自定义输入（2026-12-01 再次删减）
 *
 * 用户原话：「底部的自定义模型名 / 选用 / 那两行说明，这些也要删除」。
 * 菜单因此只剩「本家的几个档位」这一件事 —— 点开、选一个、收起。
 * 清单外的模型名不再从这里输入（要换档位就去改该 CLI 自己的配置，
 * 那才是模型的真源；我们只负责把读到的名字摆出来）。
 */
import {
  isFreeModel,
  latestFirst,
  modelDisplayName,
  modelStrength,
  narrowToOwnVendor,
} from './model-vendor';
import { providerDisplayName } from './provider-catalog';

export interface ModelOption {
  /** 写进 CLI 的 model 字符串；'' 表示「自动」——发言时解析为该家最新最强的模型 */
  value: string;
  /** 菜单显示名 */
  label: string;
  /** 一行说明，帮用户判断该选哪个档位 */
  hint: string;
  /** 归属厂商 id；只有免费档会标（本家段不再逐条标厂商名） */
  vendor?: string;
  /** 免费档位：调用成本恒为 0，菜单里带「免费」角标 */
  free?: boolean;
  /** 本机 CLI 读到的真实模型名（不是内置静态清单） */
  local?: boolean;
}

/** 菜单里已经没有「段」的概念了：只剩本家的这几个档位（见文件头） */

/** 没有 `--model` 参数的通道：解析不出档位，只能如实说「模型由 CLI 自己决定」 */
const AUTO_CLI_FALLBACK_LABEL = '自动（由 CLI 决定）';

/** 兜底的首项（通道不支持指定模型 / 候选为空时用它） */
const CLI_DEFAULT: ModelOption = {
  value: '',
  label: AUTO_CLI_FALLBACK_LABEL,
  hint: '该通道没有 --model 参数，模型随 CLI 自己的配置走',
};

/**
 * 内置兜底清单（= 每家的「本家」段）。
 *
 * 每一家只出现**自己厂商**的档位 —— 这条约束由 `model-vendor.ts` 的单测守着，
 * 谁往别家段里塞模型都会红。
 */
const BUILTIN_MODELS: Readonly<Record<string, readonly ModelOption[]>> = {
  claude: [
    { value: 'opus', label: 'Opus', hint: '复杂推理与长链条拆解' },
    { value: 'sonnet', label: 'Sonnet', hint: '日常编码，速度与质量均衡' },
    { value: 'haiku', label: 'Haiku', hint: '简单任务，最快最省' },
    { value: 'fable', label: 'Fable', hint: '最难、运行时间最长的任务' },
  ],
  codex: [
    { value: 'gpt-5-codex', label: 'GPT-5 Codex', hint: '面向工程任务的档位' },
    { value: 'gpt-5', label: 'GPT-5', hint: 'OpenAI 旗舰档；具体版本由 CLI 解析' },
    { value: 'gpt-5-mini', label: 'GPT-5 mini', hint: '轻量快速，适合批量小任务' },
  ],
  gemini: [
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', hint: '复杂推理与多角度权衡' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', hint: '快速响应，日常任务' },
    { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', hint: '最快最省' },
  ],
  // OpenCode 只给免费档：名字带 -free 的与 big-pickle（成本恒为 0，实测口径见 model-vendor.ts）。
  // 未列的那部分都是付费档，混进来会让「只显示免费的」名不副实。
  opencode: [
    { value: 'opencode/big-pickle', label: 'Big Pickle', hint: '免费档；成本恒为 0', free: true },
    {
      value: 'opencode/deepseek-v4.1-flash-free',
      label: 'DeepSeek V4.1 Flash Free',
      hint: '免费档；成本恒为 0，中文场景常用',
      free: true,
    },
    {
      value: 'opencode/hy4-flash-free',
      label: 'Hy4 Flash Free',
      hint: '免费档；实测最常用的免费默认档',
      free: true,
    },
    { value: 'opencode/flint-40b-free', label: 'Flint 40B Free', hint: '免费档；40B 小模型', free: true },
    {
      value: 'opencode/mimo-v2.6-flash-free',
      label: 'MiMo-V2.6-Flash Free',
      hint: '免费档；成本恒为 0',
      free: true,
    },
    {
      value: 'opencode/nemotron-3.5-lightning-free',
      label: 'Nemotron 3.5 Lightning Free',
      hint: '免费档；成本恒为 0',
      free: true,
    },
  ],
  // Cursor 自家的四个档位（2026-12-01 按用户提供的 Cursor 模型列表截图对齐）：
  //   Grok 4.7（NEW）／ Grok 4.6 Fast ／ Composer 2.5 Fast ／ Composer 2.5
  // Cursor 直接提供 Grok 与 Composer 两族，故两族都算「Cursor 自己那几个」；
  // 不列它背后接的 Anthropic / OpenAI 模型 —— 那些属于「别家」，想用就换别家的 Agent。
  cursor: [
    { value: 'grok-4.7', label: 'Grok 4.7', hint: 'Cursor 当前最新档（列表里标 NEW）' },
    { value: 'grok-4.6-fast', label: 'Grok 4.6 Fast', hint: '快速响应；日常改码与问答' },
    { value: 'composer-2.5-fast', label: 'Composer 2.5 Fast', hint: 'Composer 快速档' },
    { value: 'composer-2.5', label: 'Composer 2.5', hint: 'Composer 标准档；长任务更稳' },
  ],
  // WorkBuddy（腾讯 CodeBuddy Code CLI）：必须放 CLI 真正接受的**精确 ID**，
  // 不能放族名（hunyuan / deepseek / qwen / glm / kimi 这类）。
  // 2026-12-11 实机事故：族名被「自动」档选中后原样传给 `--model hunyuan`，
  // CLI 直接报 `400 model [hunyuan] service info not found`（支持列表见该文件头
  // 与 workbuddy.ts 注释：hy4std / hy4flash-free / hy4flash / minimax-m4 /
  // deepseek-v4.1-flash / glm-5.4 / kimi-k3.1-pro …）。族名只用于「本机读到的
  // 模型」归类（model-vendor.ts 的 DOMESTIC_FAMILIES），绝不作为可执行 ID。
  // 免费档 hy4flash-free 排首位，确保「自动」档解析到免费且合法的模型。
  workbuddy: [
    {
      value: 'hy4flash-free',
      label: 'Hy4 Flash Free',
      hint: '腾讯混元 Hy4 Flash 免费档；成本恒为 0，实测默认可跑',
      free: true,
    },
    { value: 'hy4std', label: 'Hy4 Std', hint: '腾讯混元 Hy4 标准档' },
    { value: 'hy4flash', label: 'Hy4 Flash', hint: '腾讯混元 Hy4 Flash' },
    { value: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', hint: 'DeepSeek 快速档' },
    { value: 'glm-5.4', label: 'GLM 5.4', hint: '智谱 GLM 最新档' },
    { value: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro', hint: '月之暗面 Kimi 旗舰档' },
    { value: 'minimax-m4', label: 'MiniMax M4', hint: 'MiniMax 旗舰档' },
  ],
  // DeepSeek 只有「自动（由 CLI 决定）」：`dsh headless` 没有 `--model` 参数
  // （实测直接报 unknown option），模型属于 profile 里的 agent-default-model。
  // 列出档位等于给一个按下去必然无效的按钮。
  deepseek: [],
  // GLM（智谱）：直连官方 open.bigmodel.cn 的**永久免费**档（2026-12-12 实测）。
  // 旧清单里的 glm-5p3-max / glm-5p3-high / glm-5.2-max 是本地 9182 网关编造的
  // 模型名，真端点一律 400「模型不存在」；新建群走「自动」档挑中它们就发言失败。
  // 现在换成官方定价页标注免费的真实 id，并显式标 free —— 智谱免费档名不带
  // `-free` 后缀，isFreeModel() 认不出来，必须靠 option.free 让自动档优先免费。
  // 免费清单随官方调整（2026-12-01 刚变过），改这里前先核定价页：
  // https://open.bigmodel.cn/pricing
  glm: [
    { value: 'glm-4.7-flash', label: 'GLM 4.7 Flash', hint: '永久免费；200K 上下文、输入输出 ¥0', free: true },
    { value: 'glm-4-flash-250414', label: 'GLM 4 Flash', hint: '永久免费；高频轻任务最稳', free: true },
    { value: 'glm-z1-flash', label: 'GLM Z1 Flash', hint: '永久免费；推理档，多步思考', free: true },
  ],
};

/**
 * 菜单里最多几个档位（不含「自动」首项）。
 *
 * 「最新几个」的「几个」就是它：`opencode models` 一次能吐出几十条，
 * 全铺开又回到靠滚动找模型的老问题。取 8 是 2026-12-01 调整后的口径 ——
 * 菜单里已经去掉了段标题与自定义输入，多留两条不会把面板撑长，
 * 但足以覆盖「最快 / 均衡 / 旗舰」三档 ×2~3 代。
 */
const NATIVE_CAP = 8;

/**
 * 没有 `--model` 参数的通道：给什么模型名都是必然无效的按钮，只能给默认项。
 * 新增通道时若不在这里、也不在 `BUILTIN_MODELS` 里，走 `BUILTIN_MODELS` 的兜底。
 */
const NO_MODEL_FLAG: ReadonlySet<string> = new Set(['deepseek']);

/** 该通道能不能指定模型（决定菜单是否还有「档位」而不是只有默认项） */
export function providerSupportsModel(provider: string): boolean {
  return !NO_MODEL_FLAG.has(provider);
}

/** 同 value 只收第一次出现的（动态项排在前面时，静态同名项不该再出现一遍） */
function takeFresh(list: readonly ModelOption[], seen: Set<string>): ModelOption[] {
  const out: ModelOption[] = [];
  for (const option of list) {
    if (seen.has(option.value)) continue;
    seen.add(option.value);
    out.push(option);
  }
  return out;
}

/**
 * 本机读到的模型名 → 菜单项。
 *
 * 收窄口径交给 `model-vendor.ts`（只留自己家的 / 免费 / 国产），
 * 这里只负责排序与取「最新几个」。
 */
function discoveredOptions(provider: string, discovered: readonly string[]): ModelOption[] {
  const own = latestFirst(narrowToOwnVendor(provider, discovered).map((id) => ({ id })));
  // 显示名去掉与本家重复的前缀：`claude-opus-5-5-low` → 「Opus 5.5 LOW」（见 model-vendor.ts）
  const vendorLabel = providerDisplayName(provider);
  return own.map(({ id }) => ({
    value: id,
    label: modelDisplayName(id, vendorLabel),
    hint: '本机 CLI 读到，可直接选用',
    local: true,
    ...(isFreeModel(id) ? { free: true } : {}),
  }));
}

/**
 * 「自动」档位解析到的模型：该家**最新最强**的那一个。
 *
 * 候选 = 本机读到的（排前面，是这台机器上真实存在的名字）+ 内置兜底（CLI
 * 没装 / 读不到时仍有个答案）。排序口径见 `model-vendor.ts` 的 `modelStrength`：
 * 代际号为主、`max / pro / codex` 与 `mini / flash / fast` 为次。
 *
 * 解析不出时返回 `null` —— 调用方据此显示「自动（由 CLI 决定）」，
 * 发言时也不传 `--model`（与升级前的行为一致，绝不因为探测失败而乱传模型名）。
 */
export function resolveAutoModel(
  provider: string,
  discovered: readonly string[] = [],
): ModelOption | null {
  if (!providerSupportsModel(provider)) return null;
  const seen = new Set<string>(['']);
  const candidates = takeFresh(
    [...discoveredOptions(provider, discovered), ...(BUILTIN_MODELS[provider] ?? [])],
    seen,
  );
  if (candidates.length === 0) return null;
  // 免费档优先（2026-12-11 用户明确要求 WorkBuddy 走免费 hy4flash）：
  // 有免费档时「自动」只在免费档里挑，否则 WorkBuddy 会按 modelStrength 落到
  // 收费的 glm-5.4。Claude / Codex / Gemini / Cursor / GLM 没有免费档，行为不变；
  // OpenCode 全是免费档，过滤后等价。
  const pool = candidates.filter((option) => option.free === true);
  const ranking = pool.length > 0 ? pool : candidates;
  let best = ranking[0]!;
  for (const option of ranking.slice(1)) {
    if (modelStrength(option.value) > modelStrength(best.value)) best = option;
  }
  return best;
}

/**
 * 菜单首项的「自动」档：值恒为空串，**语义是自动跟随该家最新最强的模型**。
 *
 * 2026-12-08 用户明确要求：不要再写成「默认」两个字 —— 用户看不到实际用的
 * 是哪一个模型，而且每出一代新旗舰都要手动改一遍。现在这一项会把解析结果
 * 直接写进标签（`自动 · Opus 5.5 High`），重开菜单就是新的答案；
 * 发言时由主进程按同一份解析结果传给 CLI，选它不需要用户再动一根手指。
 */
function autoOption(provider: string, discovered: readonly string[]): ModelOption {
  const best = resolveAutoModel(provider, discovered);
  if (!best) return CLI_DEFAULT;
  return {
    value: '',
    label: `自动 · ${best.label}`,
    hint: `自动跟随该家最新最强的模型；当前解析为 ${best.label}，有更新时自动切换`,
  };
}

/**
 * 某厂商的菜单项：首项是「自动」档，其后本机读到的（新→旧）在前、
 * 内置兜底在后，总共不超过 {@link NATIVE_CAP} 条。
 *
 * `discovered` 为空（CLI 没装 / 读不到 / 尚未探测）时，菜单就是内置清单 ——
 * 界面永远不会因为「探测还没回来」而空白。
 */
export function modelOptionsFor(
  provider: string,
  discovered: readonly string[] = [],
): readonly ModelOption[] {
  const builtin = BUILTIN_MODELS[provider] ?? [];
  if (!providerSupportsModel(provider)) return [CLI_DEFAULT];

  const seen = new Set<string>(['']);
  const merged = [
    ...takeFresh(discoveredOptions(provider, discovered), seen),
    ...takeFresh(builtin, seen),
  ];
  return [autoOption(provider, discovered), ...merged.slice(0, NATIVE_CAP)];
}

/**
 * 触发按钮上显示的文字：
 * - 空值（「自动」档）→ 解析到的**具体模型名**；解析不出才退回「自动（由 CLI 决定）」
 * - 命中清单（本机读到的 / 内置兜底）→ 用清单里的中文 label
 * - 清单外的值（历史配置 / 用户在 CLI 里配的）→ 原样回显，不能吞掉
 */
export function displayModelName(
  provider: string,
  value: string,
  discovered: readonly string[] = [],
): string {
  if (value.trim() === '') return resolveAutoModel(provider, discovered)?.label ?? CLI_DEFAULT.label;
  return modelOptionsFor(provider, discovered).find((option) => option.value === value)?.label ?? value;
}
