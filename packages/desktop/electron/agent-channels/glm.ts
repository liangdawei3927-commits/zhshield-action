/**
 * GLM 通道（智谱大模型，直连 OpenAI 兼容端点）。
 *
 * ## 为什么这家是「自带 CLI」而不是装官方 CLI
 *
 * 其余六家（claude / codex / gemini / opencode / cursor / workbuddy / deepseek）
 * 都有各自的官方 CLI 可装。智谱**没有**这样的独立 Agent CLI，而 Gemini CLI 在本机已废。
 * 于是我们用一个自带的、零依赖的适配器（`electron/agent-channels/glm-agent.mjs`）
 * 顶上空位：它对外讲 gemini/claude 那套 `-p / --session-id / --resume /
 * --output-format stream-json / --model / --approval-mode` 契约，对内直接
 * POST `/chat/completions` 拿流式回复。
 *
 * 因此本通道**几乎完全复用 gemini 的解析件**（`consumeGeminiLine` 等）——
 * 适配器输出的就是 gemini 那种 `init` / `message(delta)` / `result` 事件。
 * 两个通道只在 provider 名、可执行文件、错误提示上不同。
 *
 * ## 装在哪、怎么被找到
 *
 * 适配器**随本包发布**（`electron/agent-channels/glm-agent.mjs`），由 `resolveBin`
 * 解析出绝对路径，再用 `process.execPath`（Electron 自带的 node）起它。
 *
 * 原先走 PATH 里的 `glm` 壳，那个壳把适配器路径硬编码成某台机器的绝对路径。
 * 换机器或用户装打包版时，GLM 成员静默变灰，报错还指向一个用户不认识的路径。
 * 现在不依赖任何壳、也不依赖用户装的 node 版本；`ZH_GLM_BIN` 仍可覆盖整条命令
 * （用于换成官方 CLI 或临时排查）。
 *
 * 定位判据与环境（含 `ELECTRON_RUN_AS_NODE`）都在 `instruct-agent.ts`：
 * 这份适配器一份实现跑 GLM 与 Gemini 代理两个成员，路径只该有一处事实源。
 *
 * ## 端点/模型
 *
 * 由适配器的环境变量决定（`ZHIPU_BASE_URL` / `ZHIPU_API_KEY` / `ZHIPU_MODEL`）。
 * 本机当前指向本地 OpenAI 兼容代理（`http://127.0.0.1:9182/v1`）。
 * 注意：那个代理上的 `glm-*` 实测是 cursor 模型顶包，不是真智谱 GLM；
 * 要接真 GLM，把 `ZHIPU_BASE_URL` 指到 `https://open.bigmodel.cn/api/paas/v4`
 * 并给上真 Key 即可，本通道无需改动。
 */
import {
  defineAgentChannel,
  probeByVersion,
  type AgentChannel,
} from './types';
import {
  buildGeminiArgs,
  consumeGeminiLine,
  emptyGeminiState,
  geminiRead,
  geminiReadText,
} from './gemini';
import {
  adapterArgs,
  adapterBinTargets,
  instructAgentEnv,
  probeInstructAgent,
  resolveInstructAgentPath,
} from './instruct-agent';

/**
 * 适配器脚本的绝对路径。
 *
 * 与 `resolveMcpServerPath` 同一套范式：纯字符串推导、**不读盘**。
 * 「先 existsSync 再决定路径」看起来更稳，实际有两个问题：主进程禁止同步 IO
 * （`no-fs-sync` 门禁），而且判存亡会把「这台机器有没有这个文件」变成一次
 * 文件系统探测 —— 探测结论该由 spawn 失败来给，那里才有真实的可执行上下文。
 *
 * 打包后 `__dirname` 指向 `app.asar/dist-electron/agent-channels`，而
 * `extraResources` 把适配器解到 `Contents/Resources/glm-agent.mjs`。
 * 定位判据已上移到 `instruct-agent.ts`（Gemini 的代理档共用同一个脚本），
 * 这里只保留一个薄别名，供既有调用方与单测继续按原签名使用。
 */
export function resolveGlmAgentPath(dirname: string): string {
  return resolveInstructAgentPath(dirname, 'ZH_GLM_AGENT_PATH');
}

/** 缺少智谱凭据时的可操作提示（适配器会以退出码 41 + 明确文案冒出来） */
const MISSING_KEY_HINT =
  '没有可用的智谱凭据：请设置环境变量 `ZHIPU_API_KEY`（或 `GLM_API_KEY`），' +
  '并确认 `ZHIPU_BASE_URL` 指向真实端点（默认 https://open.bigmodel.cn/api/paas/v4）。';

/** 适配器缺 Key 时给的那句原文里含这些字样，据此换成可照做的中文 */
function looksLikeMissingKey(hay: string): boolean {
  return /缺少智谱|ZHIPU_API_KEY|GLM_API_KEY|api key/i.test(hay);
}

/**
 * 用户用 `ZH_GLM_BIN` 显式指定了可执行文件。
 *
 * 这种情况**不加**自带脚本参数：覆盖的语义是「换掉整条命令」，
 * 例如指向智谱以后可能出的官方 CLI，或临时用一个排查脚本。
 * 若仍前置 `glm-agent.mjs`，被覆盖的那个 CLI 会收到一个它不认识的参数。
 */
function binOverride(): string | null {
  return process.env.ZH_GLM_BIN?.trim() || null;
}

/**
 * 实际用来起进程的可执行文件（`resolveBin` 与 `binTargets` 共用）。
 *
 * **判据必须只有这一处**：探测缓存按可执行文件的指纹失效（realpath + mtime +
 * size）。两处各写一份，迟早在某个分支上给出不同答案 —— 症状是「界面说装了、
 * 发言时却 spawn 失败」，而且因为两次结论各自都「稳定」，缓存不会自愈。
 */
export function resolveGlmBin(): string {
  return binOverride() ?? process.execPath;
}

export const glmChannel: AgentChannel = defineAgentChannel({
  provider: 'glm',
  label: 'GLM',
  envVar: 'ZH_GLM_BIN',
  fallbackBin: 'glm',
  // 不依赖 PATH 里的 `glm` 壳：自带适配器 + Electron 自带的 node 就够了。
  // 壳那套硬编码绝对路径的做法换机器就失效，见文件头。
  resolveBin: () => resolveGlmBin(),
  // Electron 拿到 .mjs 参数会当「要跑的应用」：脚本跑完了主进程却不退出，
  // 于是每轮发言都挂到超时。这条开关是必需的，理由见 instruct-agent.ts 文件头。
  env: instructAgentEnv(),
  // 指纹要覆盖「实际被起的两个文件」：Electron 与适配器脚本本身。
  // 只算 Electron 的话，「适配器缺失 → 判红」这条结论会永久固化 ——
  // 明确的结论不随 TTL 失效（见 registry.ts），补回适配器后界面不会自愈。
  binTargets: () =>
    adapterBinTargets(binOverride() === null, resolveGlmBin(), resolveGlmAgentPath(__dirname), [
      resolveGlmBin(),
    ]),
  // 与 gemini/claude 同构：id 由适配器按 --session-id / --resume 接管
  presetSessionId: true,
  // 自带适配器由 Electron 起：脚本路径必须排在首位（见 adapterArgs 的注释）。
  // 覆盖模式（用户给的 CLI）不前置任何东西。
  buildArgs: (o) => adapterArgs(binOverride() === null, resolveGlmAgentPath(__dirname), buildGeminiArgs(o)),
  initState: emptyGeminiState,
  consumeLine: consumeGeminiLine,
  readText: geminiReadText,
  read: geminiRead,
  // result.status === 'error' 即模型明确报错：保留已吐正文但标红
  forceFail: (s) => s.error,
  authHint: (hay) => (looksLikeMissingKey(hay) ? MISSING_KEY_HINT : null),
  // 自带模式要真起一次适配器：`process.execPath --version` 只会回 Electron 的版本号，
  // 适配器被删掉也照样退出 0（见 probeInstructAgent 的注释）。
  // 覆盖模式交给通用探测（用户给的是真 CLI）。
  probe: async () =>
    binOverride()
      ? probeByVersion(resolveGlmBin(), 'GLM')
      : probeInstructAgent(resolveGlmAgentPath(__dirname), 'GLM'),
});
