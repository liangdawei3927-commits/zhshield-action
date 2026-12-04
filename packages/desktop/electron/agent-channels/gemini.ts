/**
 * Gemini 通道（Google Gemini CLI）。
 *
 * 实测依据（2026-11-26，gemini 0.71.1，本机 macOS）：
 *
 * - 新会话：`gemini -p "<prompt>" --session-id <uuid> --output-format stream-json`
 * - 续聊：`gemini -p "<prompt>" --resume <uuid>`（与 Claude 同为 flag 形式）
 * - 只读：`--approval-mode plan`（官方说明为 read-only mode）
 * - 信任：`--skip-trust`（headless 不信任工作区时会直接 Fatal，见下）
 *
 * ## stream-json 的真实事件结构（上一版猜错了，这里是实测）
 *
 * 旧版按「Claude 同构」猜成 `stream_event` / `content_block_delta`，
 * 实测发现 Gemini 用的是完全不同的四类事件：
 *
 * ```text
 * {"type":"init","session_id":"<uuid>","model":"auto"}
 * {"type":"message","role":"user","content":"<prompt>回显"}
 * {"type":"message","role":"assistant","content":"<增量片段>","delta":true}
 * {"type":"result","status":"success","stats":{"output_tokens":N,...}}
 * ```
 *
 * 猜错的后果是**双重静默失效**（真机上验过）：正文一个字都收不到，
 * 于是每轮都落库成「未给出回应」；`init` 行的 `session_id` 也没记下来，
 * 于是永远无法续聊 —— 用户看到的是「Gemini 装了但不会说话」。
 *
 * 三条判据必须守住：
 * 1. 只取 `role === 'assistant'` 的 message。`role: 'user'` 是本轮提示词回显，
 *    混进正文会让用户看到自己说的话被当成 AI 的回答。
 * 2. `content` 是**增量片段**（`delta: true`），按出现顺序拼接而不是覆盖。
 * 3. `result.status === 'error'` 必须判失败 —— 不能当成「正常但没说话」。
 *
 * ## 认证与工作区信任（两道都拦不住就白装）
 *
 * 1. **认证是硬前提**。未登录时直接打印
 *    `Please set an Auth method ... GEMINI_API_KEY / GOOGLE_GENAI_USE_VERTEXAI / ...`
 *    （退出码 41），必须识别成「去登录」而不是「装坏了」。
 * 2. **headless 必须显式信任工作区**。0.71.1 默认 `security.folderTrust.enabled = true`，
 *    且 `trustedFolders.json` 不存在时 `isTrusted` 是「未知」而非「信任」：
 *    headless 下直接抛 `FatalUntrustedWorkspaceError`（退出码 55），整轮跑挂。
 *    **副作用比报错更隐蔽**：不信任时 CLI 会把 `--approval-mode plan`
 *    静默降级成 `default`（源码里那句 "Approval mode overridden to default
 *    because the current folder is not trusted"），讨论环节就此失去了只读保证。
 *    所以 `--skip-trust` 不是「为了不报错」的将就，而是**只读纪律的前提**。
 *
 * 群聊的工作区是用户在界面上主动选中的项目目录（`cwd`），信任它就是用户的意图；
 * 且讨论档本来就用 `plan` 只读，写档也只用 `auto_edit`（不放开 yolo）。
 *
 * ## 花费与 token
 *
 * 不给美元金额（costUsd 恒为 0，不编数）；`result.stats.output_tokens` 给 token 数。
 */
import {
  canWriteFiles,
  buildPromptStyleArgs,
  type PromptStyleArgsOpts,
  defineAgentChannel,
  probeByVersion,
  tryParseJsonObject,
  type AgentChannel,
} from './types';
import {
  adapterArgs,
  adapterBinTargets,
  instructAgentEnv,
  instructProfileEnv,
  probeInstructAgent,
  resolveInstructAgentPath,
} from './instruct-agent';

/** 认证缺失的特征串：命中时给出可操作提示而非「装坏了」 */
const AUTH_HINTS = [
  'Please set an Auth method',
  'GEMINI_API_KEY',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_GENAI_USE_GCA',
];

export function looksLikeAuthError(text: string): boolean {
  return AUTH_HINTS.some((h) => text.includes(h));
}

/**
 * 工作区不受信任的特征串（实测原文，退出码 55）。
 *
 * 与认证分开判：两者都表现为「进程非零退出 + 一段英文」，但用户要做的事完全不同
 * —— 认证要去登录，信任要么让用户在自己的 gemini 里信任该目录，要么说明我们该带 `--skip-trust`。
 */
const TRUST_HINTS = ['not running in a trusted directory', 'GEMINI_CLI_TRUST_WORKSPACE'];

export function looksLikeTrustError(text: string): boolean {
  return TRUST_HINTS.some((h) => text.includes(h));
}

/** 构造 Gemini 参数（与 Claude 共用「Claude 风格」基座，外加只读模式） */
export function buildGeminiArgs(opts: PromptStyleArgsOpts): string[] {
  const args = buildPromptStyleArgs(opts);
  // 本机 `gemini --help` 确认 choices: default / auto_edit / yolo / plan。
  // plan 只读；auto_edit 只自动批准编辑工具，不放开全部工具（yolo）。
  args.push('--approval-mode', canWriteFiles(opts.permission) ? 'auto_edit' : 'plan');
  return args;
}

/**
 * headless 必须显式信任工作区，否则进程直接 Fatal（退出码 55）；
 * 且「不信任」会把上面的 `plan` 静默降级成 `default`，只读纪律就没了。
 *
 * ## 为什么用环境变量而不是 `--skip-trust`
 *
 * 两者等价（`--skip-trust` 的官方实现就是 `process.env.GEMINI_CLI_TRUST_WORKSPACE
 * = "true"`，见 0.71.1 的 yargs 处理），但环境变量对**所有版本**都安全：
 * 更老的 Gemini 用严格参数校验，不认 `--skip-trust` 会直接
 * `Unknown argument` 把整轮跑挂；而未知环境变量被任何版本无视。
 *
 * 信任的边界说清楚：这里的 `cwd` 是用户在界面上主动选中的项目目录，
 * 且讨论档仍用 `plan` 只读、写档只到 `auto_edit`（不放开 yolo）。
 */
const TRUST_ENV = { GEMINI_CLI_TRUST_WORKSPACE: 'true' } as const;

/**
 * 本次这一轮该起什么进程。
 *
 * 默认走**本地代理**（适配器直连 9182 OpenAI 兼容端点），这样免 VPN 也能用。
 * 但官方 Gemini CLI 的那套配置与命令**原样保留**，随时可切回：
 *
 * | 设置 | 效果 |
 * |---|---|
 * | （默认） | 自带适配器（`gemini` 档）：走本地代理，免 VPN |
 * | `ZH_GEMINI_USE_PROXY=0` | 原版 `gemini` CLI（需要 VPN / 官方登录） |
 * | `ZH_GEMINI_BIN=<路径>` | 显式指定任意可执行文件（优先级最高） |
 *
 * ## 2026-12-04：默认路径不再是 PATH 里的 `gemini-proxy` 壳
 *
 * 那个壳把适配器路径硬编码成仓库外层的绝对路径。适配器随包迁进仓库之后，
 * 壳指向的 `tools/zh-glm-agent/zh-glm-agent.mjs` 已不存在，于是**每次探测都是
 * 「进程起来了 → MODULE_NOT_FOUND → 退出码 1」**，界面上显示「Gemini 未装」。
 *
 * 用户会因此去重装一个本来就装好的 CLI —— 这类「装得对却报未装」比报错更糟。
 * 现在默认与 GLM 走同一条路：由应用自己定位适配器、用自带的 node 起，
 * 完全不经 PATH。壳只剩「终端里手动排查」的用途，由 `scripts/install-agent-shims.mjs`
 * 从仓库模板生成，不再手写路径。
 */
export function resolveGeminiBin(): string {
  const override = process.env.ZH_GEMINI_BIN?.trim();
  if (override) return override;
  // 走代理时不再是 PATH 里的壳，而是应用自带的 node（与 GLM 同一套）
  if (process.env.ZH_GEMINI_USE_PROXY === '0') return 'gemini';
  return process.execPath;
}

/** 本机适配器脚本的绝对路径（`gemini` 档） */
export function geminiAgentPath(): string {
  return resolveInstructAgentPath(__dirname, 'ZH_GEMINI_AGENT_PATH');
}

/**
 * 是否「由应用自己起适配器」。
 *
 * 判据只有一条：**用户没给 `ZH_GEMINI_BIN`，且没关代理档**。
 *
 * 为什么 override 一律算「不是自带」：覆盖的语义是「换掉整条命令」。
 * 用户指的可能是一个壳、一个包装脚本、或者将来官方的代理 CLI —— 三者都自己
 * 知道该跑什么，我们再前置一个脚本路径就会把参数塞给不该收它的进程。
 * 也正是这条判据决定了「要不要带 ELECTRON_RUN_AS_NODE」「指纹算几个文件」
 * 「探测走哪条路」，四处必须同源，所以只在这个函数里判一次。
 */
function usingBundledAgent(): boolean {
  if (process.env.ZH_GEMINI_BIN?.trim()) return false;
  return process.env.ZH_GEMINI_USE_PROXY !== '0';
}

/**
 * 当前是否在走代理档（自带适配器 / 指向代理壳的覆盖值）。
 *
 * 与 {@link usingBundledAgent} 不同：这条只用来选**错误文案**。用户把
 * `ZH_GEMINI_BIN` 指到旧的 `gemini-proxy` 壳时，成因仍是「代理连不上」，
 * 不该劝他去登录官方 CLI。
 */
function usingProxy(): boolean {
  const override = process.env.ZH_GEMINI_BIN?.trim();
  if (override) return /gemini-proxy/.test(override);
  return process.env.ZH_GEMINI_USE_PROXY !== '0';
}

/** 代理连不上时的可操作提示（区别于官方 CLI 的认证/信任错误） */
function looksLikeProxyDown(hay: string): boolean {
  return /ECONNREFUSED|fetch failed|ETIMEDOUT|socket hang up|9182|HTTP 5\d\d/i.test(hay);
}

/** 单测用：把「必须显式信任工作区」这条纪律固化成可断言的值 */
export function geminiChannelEnv(): Record<string, string> {
  return { ...TRUST_ENV };
}

/**
 * 每一轮子进程要带的环境。
 *
 * 走代理档（自带适配器）时必须带 `ELECTRON_RUN_AS_NODE=1`：否则 Electron
 * 把适配器当成「要跑的应用」，输出照打、进程却不退出，每轮发言都挂到超时
 * （实测见 `instruct-agent.ts` 文件头那张表）。端点/模型缺省值也在这里给 ——
 * 它们原先住在那个手写壳里，壳一坏就整档不可用。
 *
 * 信任工作区两种档位都带：官方 CLI 认它（不认会 Fatal 并把 plan 降级成
 * default），适配器则直接无视未知变量。
 */
export function geminiRunEnv(): Record<string, string> {
  if (!usingBundledAgent()) return { ...TRUST_ENV };
  return { ...TRUST_ENV, ...instructAgentEnv(), ...instructProfileEnv('gemini') };
}

/** 解析中的 Gemini 会话状态（导出供单测直接喂事件，不必起子进程） */
export interface GeminiState {
  /** 已收到的正文（按 message 事件顺序拼接） */
  accumulated: string;
  sessionId: string | null;
  final?: Record<string, unknown>;
  /** 非 JSON 行（text 模式或兜底） */
  plain: string[];
  /** 解析过程中记下的错误（result.status=error 或 error 事件） */
  error: string | null;
}

/**
 * 错误正文有可能是整段 API 请求回显（实测见过 10KB 的单行 JSON）。
 *
 * 原样塞进气泡会把聊天记录撑爆，且用户真正需要的只有最前面那句原因，
 * 故取首行并截断 —— 与 Cursor 通道同口径。
 */
const ERROR_MAX = 300;

function shortenError(text: string): string {
  const firstLine = text.split('\n')[0]?.trim() ?? '';
  const head = firstLine === '' ? text.trim() : firstLine;
  return head.length > ERROR_MAX ? `${head.slice(0, ERROR_MAX)}…` : head;
}

/**
 * 处理一行 Gemini 输出。
 *
 * 认这几类事件（其余忽略，含 `tool_use` / `tool_result` —— 工具调用不是台词）：
 * - `init` → session_id（续聊钥匙，丢了就每轮失忆）
 * - `message` + `role: 'assistant'` → 正文增量
 * - `result` → 终态（成败 / token）
 * - `error` → 失败原因（`severity: warning` 的不算失败）
 *
 * 另保留一条 Claude 形状的兼容分支（`stream_event`）：Gemini 当前不产出它，
 * 但若 CLI 升级后改成 Anthropic 同构，这段能让通道不至于再次「静默不说话」。
 */
export function consumeGeminiLine(line: string, state: GeminiState): void {
  const rec = tryParseJsonObject(line);

  if (!rec) {
    const t = line.trim();
    if (t === '') return;
    // 认证错误的判定留给 authHint 扫「正文 + stderr」原文，
    // 这里只把非 JSON 行当兜底正文收着（text 模式会出现裸文本）
    state.plain.push(t);
    return;
  }

  // 各事件类型的处理各自成函数：这样每段的「该不该继续」都在自己作用域里，
  // 不必靠一串裸 return 拼出控制流。
  consumeGeminiInit(rec, state);
  consumeGeminiMessage(rec, state);
  consumeGeminiResult(rec, state);
  consumeGeminiErrorEvent(rec, state);
  consumeClaudeStyleDelta(rec, state);
}

/** `init` 行：只关心会话 id，供续聊使用 */
function consumeGeminiInit(rec: Record<string, unknown>, state: GeminiState): void {
  if (rec.type !== 'init') return;
  if (typeof rec.session_id === 'string') state.sessionId = rec.session_id;
}

/** `message` 行：用户消息是提示词回显，只有 assistant 才算台词 */
function consumeGeminiMessage(rec: Record<string, unknown>, state: GeminiState): void {
  if (rec.type !== 'message') return;
  if (rec.role !== 'assistant') return;
  if (typeof rec.content !== 'string' || rec.content === '') return;
  // delta: true = 增量片段（实测形态）；显式 false 时视为整段重发，覆盖旧值
  if (rec.delta === false) state.accumulated = rec.content;
  else state.accumulated += rec.content;
}

/** `result` 行：收作最终结论，`status: error` 时带出原因 */
function consumeGeminiResult(rec: Record<string, unknown>, state: GeminiState): void {
  if (rec.type !== 'result') return;
  state.final = rec;
  if (typeof rec.session_id === 'string') state.sessionId = rec.session_id;
  if (rec.status === 'error') {
    const err = rec.error as Record<string, unknown> | undefined;
    const message = typeof err?.message === 'string' ? err.message : 'Gemini 返回错误结果';
    state.error = shortenError(message);
  }
}

/** `error` 行：warning 级（如循环检测提示）不算失败 */
function consumeGeminiErrorEvent(rec: Record<string, unknown>, state: GeminiState): void {
  if (rec.type !== 'error') return;
  if (rec.severity === 'warning') return;
  if (typeof rec.message === 'string') state.error = shortenError(rec.message);
}

/** Claude 形状的兜底（当前 Gemini 不产出，留作 CLI 升级后的兼容） */
function consumeClaudeStyleDelta(rec: Record<string, unknown>, state: GeminiState): void {
  if (rec.type !== 'stream_event') return;
  const event = rec.event as Record<string, unknown> | undefined;
  if (event?.type !== 'content_block_delta') return;
  const delta = event.delta as Record<string, unknown> | undefined;
  if (delta?.type !== 'text_delta') return;
  if (typeof delta.text === 'string') state.accumulated += delta.text;
}

/** 终态 result 行里的 token 数（`stats.output_tokens`）；拿不到就不给，不编数 */
function readTokens(final: Record<string, unknown> | undefined): number | undefined {
  const stats = final?.stats as Record<string, unknown> | undefined;
  const n = stats?.output_tokens;
  return typeof n === 'number' ? n : undefined;
}

/** gemini 形状的会话状态工厂。GLM 通道复用同一套解析（见 glm.ts），故导出。 */
export function emptyGeminiState(sessionId: string | null): GeminiState {
  return { accumulated: '', sessionId, plain: [], error: null };
}

/** 从 gemini 形状的状态读出可见正文（assistant 增量优先，非 JSON 兜底） */
export function geminiReadText(s: GeminiState): string {
  return s.accumulated || s.plain.join('\n');
}

/** 从 gemini 形状的状态读出统一结果（GLM 通道与 Gemini 共用同一口径） */
export function geminiRead(s: GeminiState): {
  text: string;
  sessionId: string | null;
  costUsd: number;
  tokens: number | undefined;
  error: string | null;
} {
  return {
    text: geminiReadText(s),
    sessionId: s.sessionId,
    // 官方不给美元金额：如实记 0，不换算
    costUsd: 0,
    tokens: readTokens(s.final),
    error: s.error,
  };
}

export const geminiChannel: AgentChannel = defineAgentChannel<GeminiState>({
  provider: 'gemini',
  label: 'Gemini',
  envVar: 'ZH_GEMINI_BIN',
  fallbackBin: 'gemini',
  // 代理档由应用自己起适配器；原版 CLI 通过 ZH_GEMINI_USE_PROXY=0 / ZH_GEMINI_BIN 保活
  resolveBin: async () => resolveGeminiBin(),
  // 指纹要覆盖「实际被起的两个文件」：走代理档时是 Electron + 适配器脚本，
  // 只算 Electron 的话，「适配器缺失 → 判红」会永久固化（明确结论不随 TTL 失效），
  // 补回适配器后界面不会自愈。原版 CLI 档只需算它自己。
  binTargets: () =>
    adapterBinTargets(usingBundledAgent(), resolveGeminiBin(), geminiAgentPath(), [
      resolveGeminiBin(),
    ]),
  // 自定义探测：走代理档必须真跑一次适配器（见 probeInstructAgent 文件头），
  // 原版 CLI 仍走通用的 `--version` 口径。
  probe: async () =>
    usingBundledAgent()
      ? probeInstructAgent(geminiAgentPath(), 'Gemini')
      : probeByVersion(resolveGeminiBin(), 'Gemini'),
  // 信任工作区 + （代理档）ELECTRON_RUN_AS_NODE / 端点缺省值
  env: geminiRunEnv(),
  // 与 Claude 同构：id 由工厂预生成，首轮超时也能落库续聊
  presetSessionId: true,
  // 代理档由 Electron 起脚本：脚本路径必须排在首位（见 adapterArgs 的注释）
  buildArgs: (o) => adapterArgs(usingBundledAgent(), geminiAgentPath(), buildGeminiArgs(o)),
  initState: emptyGeminiState,
  consumeLine: consumeGeminiLine,
  readText: geminiReadText,
  read: geminiRead,
  // `result.status === 'error'` 是「模型明确报了错」，即使前面已经吐了半截正文
  // 也算失败 —— 保留正文给用户看，但必须标红，与 Claude 的 is_error 同口径。
  forceFail: (s) => s.error,
  // 未登录 / 未信任工作区都会「非零退出 + 一段英文」，翻译成用户能照做的中文。
  // 走代理时另有一套成因（代理没起），否则官方那两句提示会把人带偏。
  authHint: (hay) => {
    if (usingProxy() && looksLikeProxyDown(hay)) {
      return 'Gemini 走的是本地代理，但连不上（9182）。请确认代理已启动；想改用官方 CLI 就设 ZH_GEMINI_USE_PROXY=0。';
    }
    if (looksLikeAuthError(hay)) {
      return 'Gemini 未登录。请在终端运行一次 `gemini` 完成登录，或设置 GEMINI_API_KEY 环境变量。';
    }
    if (looksLikeTrustError(hay)) {
      return 'Gemini 拒绝在当前目录运行（工作区未被信任）。请在终端运行一次 `gemini` 并信任该目录，或用 `GEMINI_CLI_TRUST_WORKSPACE=true` 启动本应用。';
    }
    return null;
  },
});
