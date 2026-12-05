/**
 * Cursor 的网关档（`ZH_CURSOR_MODE=proxy` 时启用）。
 *
 * ## 为什么需要这一档（2026-12-05 实测）
 *
 * Cursor 官方 CLI 只认 Cursor 账户。本机团队 Key（`CURSOR_API_KEY`）本身有效
 * （`--list-models` 正常返回），但团队预付余额为 0，真正发言时返回
 * `ActionRequiredError: Your team's prepaid balance is used up`。
 * 换模型绕不开 —— 余额是团队池级的。这条不是适配器能修的代码缺陷。
 *
 * 而本机 9182 的 OpenAI 兼容网关上有 Cursor 自家的模型
 * （`grok-4.7` / `composer-2.5` / `cursor-grok-4.6-*`，2026-12-05 实测可答），
 * Gemini 与 GLM 成员本来就走这条。网关档把同一条路给 Cursor，
 * 让账户层面暂时不可用时这位成员仍能发言。
 *
 * ## 默认仍是官方 CLI
 *
 * 只有显式设置 `ZH_CURSOR_MODE=proxy` 才切到本档。网关上有哪些模型、
 * 是否是真正的 Cursor 后端，因机器而异，不宜全局默认 —— 这是**本机开关**，
 * 不是对所有人的产品行为。
 */
import { createInstructChannel } from './instruct-channel';

const MISSING_KEY_HINT =
  '没有可用的网关凭据：请设置 `CURSOR_PROXY_API_KEY`（默认 `sk-local-placeholder`），' +
  '并确认 `CURSOR_PROXY_BASE_URL` 指向可用的 OpenAI 兼容端点。';

const UNREACHABLE_HINT =
  'Cursor 走本机网关（默认 9182），但连不上。请确认本地代理已启动；' +
  '想回到官方 CLI 就删掉 `ZH_CURSOR_MODE=proxy`（或设为其它值）后重启应用。';

/** 网关不可能是这些状态码：出现即端点/模型配置不对，而非「未登录」 */
function looksUnreachable(hay: string): boolean {
  return /ECONNREFUSED|fetch failed|ETIMEDOUT|socket hang up|9182|HTTP 5\d\d/i.test(hay);
}

export const cursorGatewayChannel = createInstructChannel({
  provider: 'cursor',
  label: 'Cursor',
  profile: 'cursor',
  binEnv: 'ZH_CURSOR_GATEWAY_BIN',
  agentPathEnv: 'ZH_CURSOR_GATEWAY_AGENT_PATH',
  fallbackBin: 'cursor-agent',
  // 适配器原文：`缺少 Cursor 的 API Key：请设置 CURSOR_PROXY_API_KEY`
  missingKeyTest: (hay) => /缺少 Cursor|CURSOR_PROXY_API_KEY|api key/i.test(hay),
  missingKeyHint: MISSING_KEY_HINT,
  unreachableTest: looksUnreachable,
  unreachableHint: UNREACHABLE_HINT,
  profileDefaults: true,
});
