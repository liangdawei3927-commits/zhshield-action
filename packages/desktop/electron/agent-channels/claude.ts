/**
 * Claude 通道（Anthropic Claude Code CLI）。
 *
 * 实测依据（2026-11-24，claude 2.1.319）：
 * - `claude -p "<prompt>" --session-id <uuid> --output-format stream-json --verbose`
 * - 续聊：同一 uuid 换 `--resume <uuid>`
 * - 会话 id 在 result 行的 `session_id` 字段
 * - `result` 行含 `total_cost_usd`，是三家唯一能给美元金额的
 * - 首个 token 实测 ttft ≈ 19.6s，故必须流式
 *
 * 权限：默认即无写权限（未传 `--permission-mode` / `--allowedTools`），符合讨论环节纪律。
 */
import { randomUUID } from 'node:crypto';
import {
  canWriteFiles,
  buildPromptStyleArgs,
  type PromptStyleArgsOpts,
  defineAgentChannel,
  tryParseJsonObject,
  type AgentChannel,
  type ChannelRunResult,
} from './types';
import {
  applyParsedLine,
  parseWithTail,
  finalToResult,
  visibleText,
  type ParsedStreamLine,
  type StreamingChannelState,
} from './streaming-protocol';
import { mcpArgs, mcpEnvFor } from './mcp-injection';

/** 构造 Claude 调用参数（与 Gemini 共用「Claude 风格」基座） */
export function buildClaudeArgs(opts: PromptStyleArgsOpts): string[] {
  const args = buildPromptStyleArgs(opts);
  // --verbose 是 CLI 对 print + stream-json 组合的硬要求（实测缺它不输出事件）。
  // Gemini 不需要，故放在这里而非共享基座。
  const formatIdx = args.indexOf('--output-format');
  args.splice(formatIdx + 2, 0, '--verbose');
  // 写档（docs / code / all）：本机 `claude --help` 确认 acceptEdits 合法。
  // 只自动接受编辑，不放开全部权限，故不用 bypassPermissions。
  //
  // `--allowedTools` 仅在注入 MCP 时使用，且**只列 MCP 工具名**（带
  // `mcp__zhshield__` 前缀）。这与「放开文件写」是两件事，实测过：
  // 只给 `--allowedTools mcp__zhshield__getIssues` 时要求改文件，
  // 模型被真实拒绝、文件内容不变（2026-11-27）。反过来它也真实拦住了
  // 未列出的 `runGuard` —— 比提示词约束强一档，故值得加。
  if (opts.mcp?.configPath) args.push(...mcpArgs('claude', opts.mcp));
  if (canWriteFiles(opts.permission)) args.push('--permission-mode', 'acceptEdits');
  return args;
}

/** 从 `stream_event` 行抽出台词增量；非台词事件返回 null */
function claudeDelta(rec: Record<string, unknown>): string | null {
  if (rec.type !== 'stream_event') return null;
  const event = rec.event as Record<string, unknown> | undefined;
  if (event?.type !== 'content_block_delta') return null;
  const delta = event.delta as Record<string, unknown> | undefined;
  // 只取 text_delta：thinking_delta 是内部推理，不属于台词
  if (delta?.type !== 'text_delta') return null;
  return typeof delta.text === 'string' ? delta.text : '';
}

/** 解析单行，返回增量文本或最终结论 */
function parseClaudeLine(line: string): ParsedStreamLine | null {
  const rec = tryParseJsonObject(line);
  if (!rec) return null;
  return parseWithTail(rec, claudeDelta);
}

/** 解析中的 Claude 会话状态（字段与协议公共状态一致，保留别名便于阅读） */
export type ClaudeState = StreamingChannelState;

/**
 * 把最终结论行翻译成统一结果。
 *
 * 保留为独立导出：单测直接断言「result 行怎么翻译成成败」比构造整个
 * 子进程便宜得多。运行路径走 `finishChannelRun`（逻辑与之等价）。
 */
export function toResult(
  final: Record<string, unknown> | undefined,
  accumulated: string,
  fallbackSessionId: string | null,
): ChannelRunResult {
  return finalToResult(final, accumulated, fallbackSessionId);
}

/**
 * 本次发言的可见正文（终态 result 行优先，其次流式累计）。
 *
 * 口径见 `streaming-protocol.ts` 的 `visibleText`，此处只转一层以保留
 * 本文件原有的函数名引用。
 */
function claudeText(s: ClaudeState): string {
  return visibleText(s);
}

export const claudeChannel: AgentChannel = defineAgentChannel<ClaudeState>({
  provider: 'claude',
  label: 'Claude',
  envVar: 'ZH_AGENT_BIN',
  fallbackBin: 'claude',
  buildArgs: (o) => buildClaudeArgs({ ...o, newSessionId: randomUUID() }),
  // 档位必须同时进 env：MCP server 是 CLI 的孙进程，它读的是自己 env 里的
  // ZH_SHIELD_MCP_TIER。只写参数不同步 env，服务端会回落到默认档，裁剪失效。
  envFor: (o) => mcpEnvFor('claude', o.mcp),
  initState: (sessionId) => ({ accumulated: '', final: undefined, sessionId }),
  consumeLine: (line, s) => {
    const parsed = parseClaudeLine(line);
    if (parsed) applyParsedLine(s, parsed);
  },
  readText: (s) => s.accumulated,
  read: (s) => ({
    // 终态 result 行优先：实测出现过 result 有正文而流式 delta 未解析到的情况
    text: claudeText(s),
    sessionId: s.sessionId,
    costUsd: typeof s.final?.total_cost_usd === 'number' ? s.final.total_cost_usd : 0,
  }),
  // result 行的 is_error / subtype 非 success 也是失败 —— 不能当成「正常但没说话」
  forceFail: (s) => {
    if (s.final === undefined) return null;
    const bad = s.final.is_error === true || s.final.subtype !== 'success';
    return bad ? 'AI 返回了错误结果' : null;
  },
});
