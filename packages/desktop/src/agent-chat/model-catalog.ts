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
 * | WorkBuddy | 国产档位全部显示（混元 / DeepSeek / 通义 / 智谱 / Kimi …） |
 * | DeepSeek | 只有它自己（`dsh headless` 没有 `--model`，只给「跟随 CLI 默认」） |
 *
 * 之前那版把「本家 → 免费 → 其他厂商」三段全铺开，于是 Claude 的菜单里能看到
 * GPT、Gemini、Nemotron —— 用户看到的就是「一锅烩」。跨厂商段整段删掉：
 * 想看别家的模型，就换一个别家的 Agent。
 *
 * ## 静态清单只是兜底，真源是本机 CLI
 *
 * 静态项的取舍：
 * 1. 首项恒为「跟随 CLI 默认」（空值 → null，不传 `--model`），最安全；
 * 2. Claude 只放官方 alias（不带版本号）—— alias 本身永远指向最新版，
 *    这是唯一不会过期的写法；
 * 3. 其余各家只放**当前公开的族名**做快捷入口，具体版本靠运行时发现补齐。
 *
 * 运行时那一半在 `electron/model-local-discovery.ts` 里：它去读本机各家的
 * 真实清单（`opencode models`、各家配置文件里的 model 字段…），
 * 有新版本时自动出现在菜单顶部，不需要改代码。静态清单只为
 * 「CLI 不在 / 读不到」时兜底，两者由 {@link modelOptionsFor} 合并。
 *
 * 判「哪条算本家」「哪条免费」「哪个更新」的口径全在 `model-vendor.ts`，
 * 单测直接钉那里，本文件不重复实现一遍正则。
 *
 * ## 菜单只列档位，不写说明、不放自定义输入（2026-12-01 再次删减）
 *
 * 用户原话：「底部的自定义模型名 / 选用 / 那两行说明，这些也要删除」。
 * 菜单因此只剩「本家的几个档位」这一件事 —— 点开、选一个、收起。
 * 清单外的模型名不再从这里输入（要换档位就去改该 CLI 自己的配置，
 * 那才是模型的真源；我们只负责把读到的名字摆出来）。
 */
import { isFreeModel, latestFirst, modelDisplayName, narrowToOwnVendor } from './model-vendor';
import { providerDisplayName } from './provider-catalog';

export interface ModelOption {
  /** 写进 CLI 的 model 字符串；'' 表示跟随 CLI 默认 */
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

/** 首项恒在：跟随 CLI 默认，不动用 --model */
const CLI_DEFAULT: ModelOption = {
  value: '',
  label: '跟随 CLI 默认',
  hint: '不指定模型，由该 CLI 当前配置决定（推荐）',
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
  // WorkBuddy（腾讯 CodeBuddy）：国产族全部显示。这里放的是族名做快捷入口，
  // 精确型号（如 deepseek-v3.2、hunyuan-turbos）由运行时发现从本机配置补齐。
  workbuddy: [
    { value: 'hunyuan', label: '混元', hint: '腾讯混元；具体型号由 CLI 解析' },
    { value: 'deepseek', label: 'DeepSeek', hint: '国产档；具体型号由 CLI 解析' },
    { value: 'qwen', label: '通义千问', hint: '阿里通义；具体型号由 CLI 解析' },
    { value: 'glm', label: '智谱 GLM', hint: '智谱；具体型号由 CLI 解析' },
    { value: 'kimi', label: 'Kimi', hint: '月之暗面；具体型号由 CLI 解析' },
  ],
  // DeepSeek 只有「跟随 CLI 默认」：`dsh headless` 没有 `--model` 参数
  // （实测直接报 unknown option），模型属于 profile 里的 agent-default-model。
  // 列出档位等于给一个按下去必然无效的按钮。
  deepseek: [],
  // GLM（智谱）：本地 OpenAI 兼容代理实测可用的档位。真端点下换个真实 id 即可
  // （模型名务必取自端点 /models，别凭印象写 —— 不存在的名字会 200 静默回落）。
  glm: [
    { value: 'glm-5p3-max', label: 'GLM 5.3 Max', hint: '智谱最新最大档' },
    { value: 'glm-5p3-high', label: 'GLM 5.3 High', hint: '高配档' },
    { value: 'glm-5.2-max', label: 'GLM 5.2 Max', hint: '上一代旗舰' },
  ],
};

/**
 * 菜单里最多几个档位（不含「跟随 CLI 默认」）。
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
 * 某厂商的菜单项：本机读到的（新→旧）在前，内置兜底在后，总共不超过 {@link NATIVE_CAP} 条。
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
  return [CLI_DEFAULT, ...merged.slice(0, NATIVE_CAP)];
}

/**
 * 触发按钮上显示的文字：
 * - 空值 → 「跟随 CLI 默认」
 * - 命中清单（本机读到的 / 内置兜底）→ 用清单里的中文 label
 * - 清单外的值（历史配置 / 用户在 CLI 里配的）→ 原样回显，不能吞掉
 */
export function displayModelName(
  provider: string,
  value: string,
  discovered: readonly string[] = [],
): string {
  if (value.trim() === '') return CLI_DEFAULT.label;
  return modelOptionsFor(provider, discovered).find((option) => option.value === value)?.label ?? value;
}
