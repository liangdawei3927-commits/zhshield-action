/**
 * Codex 通道（OpenAI Codex CLI）。
 *
 * 实测依据（2026-11-24，codex-cli 0.172.0）：
 *
 * - 新会话：`codex exec --skip-git-repo-check --json "<prompt>"`
 * - 续聊：`codex exec resume --skip-git-repo-check <session-id> "<prompt>"`
 *   ——**注意续聊是子命令，不是 flag**。Claude/Gemini 用 `--resume <id>`，
 *   Codex 要把 `resume` 插在 `exec` 之后、其余参数之前。这是三家最大的差异点。
 * - 会话 id：JSONL 首个 `thread.started` 事件的 `thread_id`
 *   （纯文本模式则需从头部 `session id: <uuid>` 行正则抓取）
 * - 正文：`item.completed` 且 `item.type === 'agent_message'` 的 `item.text`
 * - 花费：**只给 token 数，不给美元**。故 costUsd 恒为 0，tokens 单独回传。
 *
 * ## 为什么必须用 `--json`
 *
 * 纯文本输出混着大量装饰（`OpenAI Codex v0.172.0`、`--------`、`workdir:`、
 * `tokens used`、以及 `warning: Codex is ignoring ...` 告警）。
 * 靠字符串清洗提取正文既脆弱又容易把告警当台词。
 * `--json` 给出结构化事件，只取 `agent_message` 即可，且能顺手拿到 token 数。
 *
 * ## 权限
 *
 * 用默认 `--sandbox read-only`（实测默认即 read-only，approval: never）。
 * **不传** `--dangerously-bypass-approvals-and-sandbox`。
 */
import {
  canWriteFiles,
  defineAgentChannel,
  tryParseJsonObject,
  type AgentChannel,
  type ChannelArgsOpts,
  type ToolCall,
  type ToolCallResult,
} from './types';
import { pushModelAndPrompt } from './arg-tail';
import { mcpArgs, mcpEnvFor } from './mcp-injection';
import { resultTail } from './step-text';

/** 解析后的 codex 会话状态 */
export interface CodexState {
  threadId: string | null;
  text: string;
  tokens: number;
  error: string | null;
  /** 本轮工具调用（界面进度时间线）；Codex 的 item 事件天然一条一次，不需要去重 */
  tools: ToolCall[];
  /** 工具结果：Codex 的 item 是**完成态**，开始与结果在同一行走出 */
  results: ToolCallResult[];
}

/**
 * 处理一条 JSONL 事件。
 *
 * 只认三种：
 * - `thread.started` → thread_id（续聊钥匙）
 * - `item.completed` + `item.type === 'agent_message'` → 正文
 * - `item.completed` + `item.type === 'error'` → 记录告警（不覆盖已有正文）
 *
 * 其余（`turn.started` / `turn.completed` 等）忽略。
 */
/**
 * `item.completed` 里的工具类 item → 进度条目。
 *
 * 实测的 item 类型（codex exec，2026-11-25）：
 * - `command_execution`：`item.command` + `item.exit_code`
 * - `file_change`：`item.changes[]`，每项 `path` + `kind`
 * 其余类型（`reasoning` / `agent_message` / `error`）不是「做了什么」，
 * 不进时间线 —— 把思考过程混进去会让进度条变成噪声。
 */
function collectCodexTool(item: Record<string, unknown>, state: CodexState): void {
  // Codex 的 item 自带 id（实测 `item.completed` 有）；没有时用序号合成，
  // 保证每条都有稳定 stepId 可配对 —— 结果是同 tick 发出的，配对不会丢。
  const stepId = typeof item.id === 'string' ? item.id : `codex-${state.tools.length}`;
  if (item.type === 'command_execution' && typeof item.command === 'string') {
    const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
    // 字段名 `aggregated_output` 待实测 fixture 确认；拿不到就降级为无输出，
    // 不猜别的字段名 —— 猜错时会静默显示成「没有输出」。
    const output = typeof item.aggregated_output === 'string' ? item.aggregated_output : undefined;
    state.tools.push({
      kind: 'run',
      detail: item.command,
      raw: 'command_execution',
      stepId,
      startedAt: Date.now(),
    });
    state.results.push({
      stepId,
      // 退出码缺省 = 通道没报；此时记 unknown，不当成成功
      status: exitCode === undefined ? 'unknown' : exitCode === 0 ? 'ok' : 'fail',
      exitCode,
      outputTail: resultTail(output),
    });
    return;
  }
  if (item.type === 'file_change') {
    const changes = item.changes;
    const first = Array.isArray(changes)
      ? (changes[0] as Record<string, unknown> | undefined)
      : undefined;
    const path = typeof first?.path === 'string' ? first.path : '';
    const fileCount = Array.isArray(changes) ? changes.length : 0;
    state.tools.push({ kind: 'edit', detail: path, raw: 'file_change', stepId, fileCount });
    // `file_change` 不报成败：status 记 unknown（中性灰点），不冒充成功
    state.results.push({ stepId, status: 'unknown' });
  }
}

/** 处理 `item.completed`：取正文或记录告警 */
function consumeItemCompleted(item: Record<string, unknown>, state: CodexState): void {
  collectCodexTool(item, state);
  if (item.type === 'agent_message' && typeof item.text === 'string') {
    // 多条 agent_message 按出现顺序拼接：Codex 可能分段输出
    state.text += (state.text ? '\n\n' : '') + item.text;
    return;
  }
  if (item.type === 'error' && typeof item.message === 'string') {
    // 配置告警会以 error item 形式出现，但此时仍可能有正常回答，
    // 故只记录不判失败（最终以 text 是否为空判定）
    state.error = item.message.split('\n')[0] ?? item.message;
  }
}

/** 处理 `turn.completed`：取 token 数 */
function consumeTurnCompleted(rec: Record<string, unknown>, state: CodexState): void {
  const usage = rec.usage as Record<string, unknown> | undefined;
  const input = typeof usage?.input_tokens === 'number' ? usage.input_tokens : 0;
  const output = typeof usage?.output_tokens === 'number' ? usage.output_tokens : 0;
  if (input + output > 0) state.tokens = input + output;
}

export function consumeCodexEvent(line: string, state: CodexState): void {
  const rec = tryParseJsonObject(line);
  if (!rec || typeof rec.type !== 'string') return;

  if (rec.type === 'thread.started') {
    if (typeof rec.thread_id === 'string') state.threadId = rec.thread_id;
    return;
  }

  if (rec.type === 'turn.completed') {
    consumeTurnCompleted(rec, state);
    return;
  }

  if (rec.type === 'item.completed') {
    const item = rec.item as Record<string, unknown> | undefined;
    if (item) consumeItemCompleted(item, state);
  }
}

/**
 * 构造 Codex 参数。
 *
 * 单独导出便于单测断言两处实测出来的陷阱：
 *
 * 1. **续聊是子命令**：`exec resume <id>`，写成 `exec --resume <id>` 不报错但会另起新会话
 * 2. **`exec resume` 不接受 `--sandbox`**：实测会直接报
 *    `tip: to pass '--sandbox' as a value, use '-- --sandbox'` 并退出。
 *    续聊时的沙箱策略只能通过 `-c sandbox_mode="..."` 传配置。
 *
 * 这两点都是「参数写错不报明显的错、但功能静默失效」的典型，
 * 端到端测试（chat-e2e.test.ts）才会暴露 —— 单测只保证参数形状对。
 */
export function buildCodexArgs(opts: ChannelArgsOpts & {
  /** 避免在非 git 目录下被拒绝（实测无此参数会报 "Not inside a trusted directory"） */
  skipGitRepoCheck?: boolean;
}): string[] {
  const args = ['exec'];
  const resuming = opts.sessionId !== null;

  // 本机 `codex exec --help` 确认 possible values:
  // read-only / workspace-write / danger-full-access。
  // 写档只放开工作区写，不放开网络与全权限（不用 danger-full-access，
  // 也不用 --dangerously-bypass-approvals-and-sandbox）。
  const sandboxMode = canWriteFiles(opts.permission) ? 'workspace-write' : 'read-only';

  // 续聊：resume 是 exec 的子命令，必须紧跟 exec
  if (resuming) args.push('resume', opts.sessionId!);

  if (opts.skipGitRepoCheck !== false) args.push('--skip-git-repo-check');
  args.push('--json');

  if (resuming) {
    // exec resume 没有 --sandbox 选项，只能走配置覆盖。
    // 档位要求不能因为「续聊模式不支持该 flag」就放弃。
    args.push('-c', `sandbox_mode="${sandboxMode}"`);
  } else {
    args.push('--sandbox', sandboxMode);
  }

  // MCP 注入要在提示词之前：Codex 按位置参数收提示词，插在它后面会被当成
  // 未知 flag 的取值。
  args.push(...mcpArgs('codex', opts.mcp));

  return pushModelAndPrompt(args, opts);
}

export const codexChannel: AgentChannel = defineAgentChannel<CodexState>({
  provider: 'codex',
  label: 'Codex',
  envVar: 'ZH_CODEX_BIN',
  fallbackBin: 'codex',
  supportsTools: true,
  initState: (sessionId) => ({
    threadId: sessionId,
    text: '',
    tokens: 0,
    error: null,
    tools: [],
    results: [],
  }),
  buildArgs: buildCodexArgs,
  envFor: (o) => mcpEnvFor('codex', o.mcp),
  consumeLine: consumeCodexEvent,
  readText: (s) => s.text,
  readTools: (s) => s.tools,
  readToolResults: (s) => s.results,
  read: (s) => ({
    text: s.text,
    sessionId: s.threadId,
    tokens: s.tokens,
    // Codex 只给 token 不给美元：costUsd 恒为 0，不编一个数出来
    costUsd: 0,
    // 配置告警（"Codex is ignoring ..."）不该让一次正常回答被判失败：
    // finishChannelRun 只在正文为空时才把它当原因用
    error: s.error,
  }),
});
