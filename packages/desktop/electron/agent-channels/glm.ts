/**
 * GLM 通道（智谱大模型，直连 OpenAI 兼容端点）。
 *
 * ## 为什么这家是「自带 CLI」而不是装官方 CLI
 *
 * 其余六家（claude / codex / gemini / opencode / cursor / workbuddy / deepseek）
 * 都有各自的官方 CLI 可装。智谱**没有**这样的独立 Agent CLI，而 Gemini CLI 在本机已废。
 * 于是我们用一个自带的、零依赖的适配器（`tools/zh-glm-agent/zh-glm-agent.mjs`）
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
 * 适配器由 `glm` 可执行文件（PATH 里的一层壳，指向 node + 适配器脚本）承载；
 * 与其余通道同口径：`ZH_GLM_BIN` 可覆盖可执行文件路径。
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
  type AgentChannel,
} from './types';
import {
  buildGeminiArgs,
  consumeGeminiLine,
  emptyGeminiState,
  geminiRead,
  geminiReadText,
} from './gemini';

/** 缺少智谱凭据时的可操作提示（适配器会以退出码 41 + 明确文案冒出来） */
const MISSING_KEY_HINT =
  '没有可用的智谱凭据：请设置环境变量 `ZHIPU_API_KEY`（或 `GLM_API_KEY`），' +
  '并确认 `ZHIPU_BASE_URL` 指向真实端点（默认 https://open.bigmodel.cn/api/paas/v4）。';

/** 适配器缺 Key 时给的那句原文里含这些字样，据此换成可照做的中文 */
function looksLikeMissingKey(hay: string): boolean {
  return /缺少智谱|ZHIPU_API_KEY|GLM_API_KEY|api key/i.test(hay);
}

export const glmChannel: AgentChannel = defineAgentChannel({
  provider: 'glm',
  label: 'GLM',
  envVar: 'ZH_GLM_BIN',
  fallbackBin: 'glm',
  // 与 gemini/claude 同构：id 由适配器按 --session-id / --resume 接管
  presetSessionId: true,
  buildArgs: (o) => buildGeminiArgs(o),
  initState: emptyGeminiState,
  consumeLine: consumeGeminiLine,
  readText: geminiReadText,
  read: geminiRead,
  // result.status === 'error' 即模型明确报错：保留已吐正文但标红
  forceFail: (s) => s.error,
  authHint: (hay) => (looksLikeMissingKey(hay) ? MISSING_KEY_HINT : null),
});
