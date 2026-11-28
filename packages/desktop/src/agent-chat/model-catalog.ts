/**
 * 各厂商的「配套模型」清单（编辑表单模型选择器的展示真源）。
 *
 * ## 为什么是静态清单，而不是运行时探测
 *
 * 曾想从各家 CLI 拉实时列表，但实测口径完全不一致：
 * - Claude Code 没有 list 子命令，只认 alias（2026-11 官方 help 核实）
 * - Gemini 有 `models list`，但本机未登录时返回空
 * - Codex 的模型名来自 `~/.codex/config.toml` 的 `model_catalog_url`，
 *   那是用户私有 gateway（本机返回 grok 系列），写进产品会污染所有其他人
 *
 * 所以这里只放**公开且相对稳定的模型族名 / alias**，并且：
 * 1. 第一项恒为「跟随 CLI 默认」（空值 → null，不传 --model），这是最安全的选择；
 * 2. 菜单底部永远有「自定义」输入，任何清单外的模型名都能手填 —— 模型名迭代快，
 *    清单会过期，但用户不会被卡死；
 * 3. 具体可用模型以各家 CLI 当前账号为准，界面上如实写明这一点。
 *
 * ## 与 `model` 字段的关系
 *
 * 写进 `ChatAgent.model` 的是 option.value 原样字符串；空串由 `AgentForm.submit`
 * 统一转成 null（= 不传 --model）。这里不碰 IPC / CLI 参数层。
 */

export interface ModelOption {
  /** 写进 CLI 的 model 字符串；'' 表示跟随 CLI 默认 */
  value: string;
  /** 菜单显示名 */
  label: string;
  /** 一行说明，帮用户判断该选哪个档位 */
  hint: string;
}

/** 首项恒在：跟随 CLI 默认，不动用 --model */
const CLI_DEFAULT: ModelOption = {
  value: '',
  label: '跟随 CLI 默认',
  hint: '不指定模型，由该 CLI 当前配置决定（推荐）',
};

/**
 * 内置厂商的配套模型。
 *
 * Claude 五项来自官方 model-config 文档的 alias（default/best/fable/sonnet/opus/haiku），
 * 用 alias 而非带版本号的完整名，就是为了躲开「模型名过期」这个老坑。
 * 其余各家公开资料里只有带版本号的模型名，故只列常见的族名做快捷入口，
 * 真正的兜底是菜单里的自定义输入。
 */
const BUILTIN_MODELS: Readonly<Record<string, readonly ModelOption[]>> = {
  claude: [
    CLI_DEFAULT,
    { value: 'sonnet', label: 'Sonnet', hint: '日常编码，速度与质量均衡' },
    { value: 'opus', label: 'Opus', hint: '复杂推理与长链条拆解' },
    { value: 'haiku', label: 'Haiku', hint: '简单任务，最快最省' },
    { value: 'fable', label: 'Fable', hint: '最难、运行时间最长的任务' },
  ],
  codex: [
    CLI_DEFAULT,
    { value: 'gpt-5', label: 'GPT-5', hint: 'OpenAI 旗舰档；具体版本由 CLI 解析' },
    { value: 'gpt-5-mini', label: 'GPT-5 mini', hint: '轻量快速，适合批量小任务' },
    { value: 'gpt-5-codex', label: 'GPT-5 Codex', hint: '面向工程任务的档位' },
  ],
  gemini: [
    CLI_DEFAULT,
    { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', hint: '复杂推理与多角度权衡' },
    { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', hint: '快速响应，日常任务' },
    { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', hint: '最快最省' },
  ],
  opencode: [
    CLI_DEFAULT,
    {
      value: 'anthropic/claude-sonnet-4-5',
      label: 'Claude Sonnet',
      hint: 'OpenCode 内用 provider/model 格式指定',
    },
    { value: 'google/gemini-2.5-flash', label: 'Gemini Flash', hint: '快速多模型路由' },
    { value: 'openai/gpt-5', label: 'GPT-5', hint: 'OpenAI 档位' },
  ],
  cursor: [
    CLI_DEFAULT,
    { value: 'claude-sonnet-4', label: 'Claude Sonnet', hint: 'Cursor Agent 常用档位' },
    { value: 'gpt-5', label: 'GPT-5', hint: 'OpenAI 档位' },
  ],
  workbuddy: [
    CLI_DEFAULT,
    { value: 'claude-sonnet-4', label: 'Claude Sonnet', hint: 'CodeBuddy 常用档位' },
    { value: 'gpt-5', label: 'GPT-5', hint: 'OpenAI 档位' },
  ],
  // DeepSeek 只有「跟随 CLI 默认」：`dsh headless` 没有 `--model` 参数
  // （实测直接报 unknown option），模型属于 profile 里的 agent-default-model。
  // 列出其他档位等于给一个按下去必然无效的按钮。
  deepseek: [CLI_DEFAULT],
};

/** 取某厂商的配套模型；未知厂商至少给「跟随 CLI 默认」，不让菜单空白 */
export function modelOptionsFor(provider: string): readonly ModelOption[] {
  return BUILTIN_MODELS[provider] ?? [CLI_DEFAULT];
}

/**
 * 触发按钮上显示的文字：
 * - 空值 → 「跟随 CLI 默认」
 * - 命中清单 → 用清单里的中文 label（比裸 id 好认）
 * - 自定义值 → 原样回显（用户填什么就显示什么，不能吞掉）
 */
export function displayModelName(provider: string, value: string): string {
  if (value.trim() === '') return CLI_DEFAULT.label;
  const hit = modelOptionsFor(provider).find((o) => o.value === value);
  return hit?.label ?? value;
}

/** 给用户看的兜底说明：清单不是实时拉取，具体可用项以 CLI 为准 */
export const MODEL_MENU_NOTE = '以上为常用档位；实际可用模型以该 CLI 当前账号为准，可自定义。';
