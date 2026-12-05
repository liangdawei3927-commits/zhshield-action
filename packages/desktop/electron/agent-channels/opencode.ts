/**
 * OpenCode 通道（`opencode` CLI）。
 *
 * 实测依据（2026-06-16，opencode-ai 1.19.6，macOS x86_64）：
 *
 * - 新会话：`opencode run --format json "<prompt>"` → 会话 id 在每条事件的 `sessionID`
 * - 续聊：`opencode run --format json -s <sessionID> "<prompt>"`
 *   （`-c/--continue` 续的是「最近一次」，多群同时聊会串台，故不用）
 * - 正文：`{"type":"text","part":{"type":"text","text":"..."}}`
 * - 用量：`{"type":"step_finish","part":{"tokens":{...},"cost":0}}`
 *
 * 实测证据（同一 sessionID 前后两问）：
 * ```
 * opencode run --format json "记住数字 742"            → sessionID: ses_df16da4a...
 * opencode run --format json -s ses_df16da4a... "数字是多少" → 742
 * ```
 *
 * ## 与另外三家的关键差异
 *
 * | | OpenCode | Claude / Gemini | Codex |
 * |---|---|---|---|
 * | 续聊 | `-s <id>` flag | `--resume <id>` flag | `exec resume <id>` 子命令 |
 * | 会话 id | 每行事件的 `sessionID` | result 行 `session_id` | `thread.started` |
 * | 正文 | `text` 事件的 `part.text`（**分段**，非累计） | delta 增量 / result 全文 | `agent_message` |
 * | 计费 | `step_finish.cost`（免费模型为 0） | `total_cost_usd` | 只有 token |
 *
 * 「正文分段」是本通道最容易写错的一处：`part.text` 是**那一段**的全文，
 * 不是整场的累计。若按累计处理，界面会看到越来越短或重复的台词。
 * 同一个 `part.id` 可能被更新多次（该段在增长），故按 part.id 覆盖最后一段。
 *
 * ## 权限
 *
 * `--agent plan` 走 OpenCode 内置的 plan 主 agent（只读，不改文件），
 * 与 Gemini 的 `--approval-mode plan`、Codex 的 read-only sandbox 同纪律：
 * 讨论环节不该有写权限。
 */
import {
  canWriteFiles,
  defineAgentChannel,
  tryParseJsonObject,
  type AgentChannel,
  type ChannelArgsOpts,
} from './types';
import { mcpEnvFor } from './mcp-injection';
import { captureSessionId } from './streaming-protocol';

/** 解析中的 OpenCode 会话状态 */
export interface OpencodeState {
  sessionId: string | null;
  /** 按 part.id 记的正文分段，保持出现顺序 */
  segments: Array<{ id: string; text: string }>;
  tokens: number;
  costUsd: number;
  /** 最后一条 error 事件（正文为空时才拿来当失败原因） */
  error: string | null;
  /**
   * 收到过几次 `step_finish`。
   *
   * 用来区分「模型说完但 CLI 没退出」与「真的没响应」：前者有正文 + 完成事件，
   * 应用可以按成功收尾；后者只能报超时。2026-12-05 的 OpenCode 超时就是前者。
   */
  stepsFinished: number;
}

export function emptyOpencodeState(sessionId: string | null = null): OpencodeState {
  return { sessionId, segments: [], tokens: 0, costUsd: 0, error: null, stepsFinished: 0 };
}

/** 把分段拼成完整台词（导出的判据是「拼出来的串」，不是分段数组） */
export function opencodeText(state: OpencodeState): string {
  return state.segments.map((s) => s.text).join('');
}

/**
 * 处理一条 JSONL 事件。
 *
 * 只认四种，其余（`step_start` 等）忽略：
 * - `text` → 正文分段（同 id 覆盖，新 id 追加）
 * - `step_finish` → token 与花费
 * - `error` → 记录失败原因（不覆盖已有正文）
 * - 任意事件带 `sessionID` → 更新续聊钥匙
 */
export function consumeOpencodeEvent(line: string, state: OpencodeState): void {
  const rec = tryParseJsonObject(line);
  if (!rec) return;

  // 会话 id 几乎每行都有：任何一条都能拿到，不必等特定事件
  captureSessionId(rec, 'sessionID', state);

  if (rec.type === 'text') consumeTextPart(rec, state);
  else if (rec.type === 'step_finish') consumeStepFinish(rec, state);
  else if (rec.type === 'error') consumeError(rec, state);
}

/** `text` 事件：同 id 覆盖（该段在增长），新 id 追加 */
function consumeTextPart(rec: Record<string, unknown>, state: OpencodeState): void {
  const part = rec.part as Record<string, unknown> | undefined;
  if (part?.type !== 'text' || typeof part.text !== 'string') return;
  const id = typeof part.id === 'string' ? part.id : `anon_${state.segments.length}`;
  const existing = state.segments.findIndex((s) => s.id === id);
  if (existing === -1) state.segments.push({ id, text: part.text });
  // 同 id 再现 = 该段又长了一点，覆盖而不是重复追加
  else state.segments[existing] = { id, text: part.text };
}

/** `step_finish` 事件：token 与花费（一次回答可能有多个 step，累加） */
function consumeStepFinish(rec: Record<string, unknown>, state: OpencodeState): void {
  state.stepsFinished += 1;
  const part = rec.part as Record<string, unknown> | undefined;
  const tokens = part?.tokens as Record<string, unknown> | undefined;
  const total = typeof tokens?.total === 'number' ? tokens.total : 0;
  if (total > 0) state.tokens += total;
  if (typeof part?.cost === 'number') state.costUsd += part.cost;
}

/** `error` 事件：记原因，不覆盖已有正文 */
function consumeError(rec: Record<string, unknown>, state: OpencodeState): void {
  const msg =
    typeof rec.message === 'string'
      ? rec.message
      : typeof rec.error === 'string'
        ? rec.error
        : 'OpenCode 报错';
  state.error = msg.split('\n')[0] ?? msg;
}

/**
 * 构造 OpenCode 参数。
 *
 * 单独导出便于单测锁住三处实测出来的要点：
 *
 * 1. **续聊用 `-s`**，不是 `-c`。`--continue` 续「最近一次」，
 *    两个群同时聊时会串台 —— 静默失效，最难查的那类。
 * 2. **必须 `--format json`**。默认 formatted 输出是给人看的彩排稿，
 *    无法可靠切出正文与会话 id。
 * 3. **`--agent plan`** 保证只读。默认 `build` agent 有全量写权限。
 */
export function buildOpencodeArgs(opts: ChannelArgsOpts): string[] {
  const args = ['run', '--format', 'json'];
  // plan 只读；build 是默认主 agent、有写工具（本机 `opencode run --help` 有 --agent）。
  // 写档显式切到 build，但不加 --auto（那会连未显式拒绝的权限一并自动批准）。
  args.push('--agent', canWriteFiles(opts.permission) ? 'build' : 'plan');
  if (opts.sessionId) args.push('-s', opts.sessionId);
  if (opts.model?.trim()) args.push('-m', opts.model.trim());
  args.push(opts.prompt);
  return args;
}

/** 识别 OpenCode 未配置模型/未登录的报错（与 Gemini 同口径：翻译成「去配置」） */
export function looksLikeOpencodeAuthError(text: string): boolean {
  return /no (model|provider) (configured|found)|not authenticated|please run .*auth|api key/i.test(
    text,
  );
}

export const opencodeChannel: AgentChannel = defineAgentChannel<OpencodeState>({
  provider: 'opencode',
  label: 'OpenCode',
  envVar: 'ZH_OPENCODE_BIN',
  fallbackBin: 'opencode',
  initState: emptyOpencodeState,
  buildArgs: buildOpencodeArgs,
  // OpenCode 没有 MCP 相关命令行参数，只能靠 OPENCODE_CONFIG 指到配置文件
  envFor: (o) => mcpEnvFor('opencode', o.mcp),
  consumeLine: consumeOpencodeEvent,
  readText: opencodeText,
  // 有 step_finish + 正文 = 模型已说完；CLI 没退不能把整轮判成「没回答」
  isComplete: (s) => s.stepsFinished > 0,
  read: (s) => ({
    text: opencodeText(s),
    sessionId: s.sessionId,
    costUsd: s.costUsd,
    tokens: s.tokens,
    error: s.error,
  }),
  // 未登录/未配模型与「真的没说话」要分开：前者让用户去配置，后者才是故障
  authHint: (hay) =>
    looksLikeOpencodeAuthError(hay)
      ? 'OpenCode 未配置可用的模型或未登录。请在终端运行 `opencode` 完成登录/选模型。'
      : null,
});
