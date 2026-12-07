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
import {
  canWriteFiles,
  buildPromptStyleArgs,
  type PromptStyleArgsOpts,
  defineAgentChannel,
  tryParseJsonObject,
  type AgentChannel,
  type ChannelRunResult,
  type ToolCall,
  type ToolCallResult,
  type TodoItem,
} from './types';
import {
  applyParsedLine,
  parseWithTail,
  finalToResult,
  visibleText,
  type ParsedStreamLine,
  type StreamingChannelState,
} from './streaming-protocol';
import { editPreview, resultTail, toolResultText } from './step-text';
import { mcpArgs, mcpEnvFor } from './mcp-injection';

/** 构造 Claude 调用参数（与 Gemini 共用「Claude 风格」基座） */
export function buildClaudeArgs(opts: PromptStyleArgsOpts): string[] {
  const args = buildPromptStyleArgs(opts);
  // --verbose 是 CLI 对 print + stream-json 组合的硬要求（实测缺它不输出事件）。
  // Gemini 不需要，故放在这里而非共享基座。
  const formatIdx = args.indexOf('--output-format');
  args.splice(formatIdx + 2, 0, '--verbose');
  // `--include-partial-messages` 是**实时输出的唯一开关**：不带它时
  // `stream-json` 一条 `stream_event` 都不发（2026-11-28 实测：无此参数 0 行，
  // 有此参数 42 行），正文要等最后那条 `result` 才整段出现 —— 界面上就是
  // 「只有光标在闪、几分钟后突然冒出一整段」。带了之后 `text_delta` 逐块到达。
  //
  // 不会重复计算正文：`assistant` 行不产 delta（只有 `stream_event` 产），
  // 且收尾时 `visibleText` 以 `result.result` 为准（实测两者逐字相等）。
  args.push('--include-partial-messages');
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

/**
 * 解析中的 Claude 会话状态。
 *
 * `tools` 记录本轮的每一次工具调用（界面进度时间线的数据源）；
 * `seenTools` 用 tool_use 的 id 去重 —— Claude 的同一批工具调用会先后出现在
 * `stream_event` 与 `assistant` 两类行里，不去重会报两遍。
 */
export interface ClaudeState extends StreamingChannelState {
  tools: ToolCall[];
  seenTools: Set<string>;
  /** 执行者自己维护的待办（来自 TodoWrite）；没调用过就是 undefined */
  todos?: TodoItem[];
  /** 工具结果的累计（差分推送的数据源，按 stepId 与 tools 配对） */
  results: ToolCallResult[];
  /** 已报过结果：CLI 偶发重复行时不能推两遍，否则耗时会被第二次覆盖 */
  seenResults: Set<string>;
  /** 每个 step 的开始时刻：结果到达时算耗时 */
  startedAt: Map<string, number>;
}

/** 工具名 → 五类归一化。界面只关心「读了 / 改了 / 跑了 / 查了」。 */
function toolCallOf(name: string, input: Record<string, unknown>): ToolCall {
  const str = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const file = str('file_path') || str('notebook_path');
  if (name === 'Read') return { kind: 'read', detail: file, raw: name };
  if (name === 'Bash' || name === 'BashOutput') {
    return { kind: 'run', detail: str('command') || name, raw: name };
  }
  if (name === 'Grep' || name === 'Glob') return { kind: 'search', detail: str('pattern'), raw: name };
  if (name === 'WebSearch') return { kind: 'search', detail: str('query'), raw: name };
  if (name === 'WebFetch') return { kind: 'search', detail: str('url'), raw: name };
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) {
    return { kind: 'edit', detail: file, raw: name };
  }
  return { kind: 'other', detail: name, raw: name };
}

/**
 * 解析 TodoWrite 的入参。
 *
 * 三种脏值都要挡：`todos` 不是数组、`content` 非字符串、`status` 是模型
 * 自造的别的词。任何一条漏进去，界面上就会出现一个点不动的空待办。
 */
export function readTodoInput(input: Record<string, unknown>): TodoItem[] {
  const raw = input.todos;
  if (!Array.isArray(raw)) return [];
  const items: TodoItem[] = [];
  for (const t of raw) {
    // 模型偶尔塞 null / 字符串进来：这里必须挡，否则整个解析抛错、
    // 连累这一轮的其他解析（tool_use、正文）一起完蛋
    if (t === null || typeof t !== 'object') continue;
    const rec = t as Record<string, unknown>;
    if (typeof rec.content !== 'string') continue;
    const status =
      rec.status === 'completed' || rec.status === 'in_progress' ? rec.status : 'pending';
    items.push({ content: rec.content, status });
  }
  return items;
}

/**
 * 从 `assistant` 行里收集 tool_use 块（只取完整消息，`stream_event` 里的输入还不全）。
 *
 * 导出供单测直接喂一行 JSON 断言解析结果，不必起子进程。
 */
export function collectToolCalls(rec: Record<string, unknown>, s: ClaudeState): void {
  if (rec.type !== 'assistant') return;
  const message = rec.message as Record<string, unknown> | undefined;
  const content = message?.content;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    const b = block as Record<string, unknown>;
    if (b.type !== 'tool_use' || typeof b.name !== 'string') continue;
    const id = typeof b.id === 'string' ? b.id : `${b.name}:${s.tools.length}`;
    if (s.seenTools.has(id)) continue;
    s.seenTools.add(id);
    const input = (b.input as Record<string, unknown> | undefined) ?? {};
    // TodoWrite 是「重写清单」，不是一次动作：进时间线只会把进度条刷成一堆
    // 「调 TodoWrite」，用户要看的是清单本身
    if (b.name === 'TodoWrite') {
      s.todos = readTodoInput(input);
      continue;
    }
    s.tools.push(enrichToolCall(b.name, input, id, s));
  }
}

/**
 * 把一次 `tool_use` 补成带 stepId 与可展示片段的条目（27 号稿 §4.2）。
 *
 * 编辑类的 old / new 入参在**开始**时就已经完整，片段与「本次编辑」的增删
 * 在这里生成 —— 等结果再补，用户在编辑进行中就看不到改了什么。
 */
function enrichToolCall(
  name: string,
  input: Record<string, unknown>,
  stepId: string,
  s: ClaudeState,
): ToolCall {
  const now = Date.now();
  const call: ToolCall = { ...toolCallOf(name, input), stepId, startedAt: now };
  s.startedAt.set(stepId, now);
  if (name === 'Edit') {
    Object.assign(call, editPreview({ oldText: input.old_string, newText: input.new_string }));
  } else if (name === 'Write') {
    Object.assign(call, editPreview({ oldText: '', newText: input.content }));
  } else if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    // 多次编辑合并成一段片段：逐条拼接 old / new，段间换行分隔。
    // 不展开成多个步骤 —— 时间线上一次调用就是一行，与 CLI 的语义一致。
    const edits = input.edits as Array<Record<string, unknown>>;
    const oldText = edits
      .map((e) => (typeof e.old_string === 'string' ? e.old_string : ''))
      .join('\n');
    const newText = edits
      .map((e) => (typeof e.new_string === 'string' ? e.new_string : ''))
      .join('\n');
    Object.assign(call, editPreview({ oldText, newText }));
  }
  return call;
}

/**
 * 从 `user` 行收集 `tool_result`（27 号稿 §4.2）：输出、成败、耗时。
 *
 * Claude 的 stream-json 里，工具结果不在 `assistant` 行，而是在随后一条
 * `user` 行的 `message.content` 里，以 `tool_result` 块 + `tool_use_id` 出现。
 * 此前这段完全没解析 —— 这正是「只知道改了哪个文件、不知道改成了什么」的根因。
 */
export function collectToolResults(rec: Record<string, unknown>, s: ClaudeState): void {
  if (rec.type !== 'user') return;
  const message = rec.message as Record<string, unknown> | undefined;
  const content = message?.content;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    const b = block as Record<string, unknown>;
    if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
    const stepId = b.tool_use_id;
    if (s.seenResults.has(stepId)) continue;
    s.seenResults.add(stepId);
    const call = s.tools.find((t) => t.stepId === stepId);
    const started = s.startedAt.get(stepId);
    s.results.push({
      stepId,
      status: b.is_error === true ? 'fail' : 'ok',
      durationMs: started === undefined ? undefined : Date.now() - started,
      // 输出尾只对「跑命令」有意义：读文件的结果可能是整篇文件，存下来
      // 既费空间又淹没时间线。成败与耗时对读 / 查仍然保留。
      outputTail: call?.kind === 'run' ? resultTail(toolResultText(b.content)) : undefined,
      addedLines: call?.addedLines,
      removedLines: call?.removedLines,
      diffExcerpt: call?.diffExcerpt,
    });
  }
}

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
  // newSessionId 由通道工厂预生成：首轮超时也能把会话 id 落库，续得上
  presetSessionId: true,
  buildArgs: (o) => buildClaudeArgs(o),
  // 档位必须同时进 env：MCP server 是 CLI 的孙进程，它读的是自己 env 里的
  // ZH_SHIELD_MCP_TIER。只写参数不同步 env，服务端会回落到默认档，裁剪失效。
  envFor: (o) => mcpEnvFor('claude', o.mcp),
  supportsTools: true,
  initState: (sessionId) => ({
    accumulated: '',
    final: undefined,
    sessionId,
    tools: [],
    seenTools: new Set<string>(),
    results: [],
    seenResults: new Set<string>(),
    startedAt: new Map<string, number>(),
  }),
  consumeLine: (line, s) => {
    const rec = tryParseJsonObject(line);
    if (rec) {
      collectToolCalls(rec, s);
      collectToolResults(rec, s);
    }
    const parsed = parseClaudeLine(line);
    if (parsed) applyParsedLine(s, parsed);
  },
  readText: (s) => s.accumulated,
  readTools: (s) => s.tools,
  readToolResults: (s) => s.results,
  readTodos: (s) => s.todos,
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
