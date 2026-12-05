/**
 * 跨厂商 Agent 通道的公共契约（主进程侧）。
 *
 * ## 为什么需要这一层
 *
 * 群聊要让 Claude / Codex / Gemini / OpenCode / Cursor 同时在场，但各家的 CLI
 * 在四个方面完全不同：
 *
 * | | Claude | Codex | Gemini | OpenCode | Cursor |
 * |---|---|---|---|---|---|
 * | 新会话 | `--session-id <uuid>` | 自动生成 | `--session-id <uuid>` | 自动生成 | 自动生成 |
 * | 续聊 | `--resume <uuid>` flag | `exec resume <uuid>` 子命令 | `--resume <uuid>` flag | `-s <id>` flag | `--resume <id>` flag |
 * | 会话 id 来源 | JSON `session_id` | JSONL `thread_id` | JSON `session_id` | 任意事件 `sessionID` | `system/init` 或 `result` |
 * | 输出 | `stream-json` | JSONL 事件 | `stream-json` | `--format json`（分段） | `stream-json`（分段） |
 *
 * 若不抽象，调度层会退化成 `if (provider === 'codex') ... else if ...` 的丛林，
 * 且每加一家就要改调度逻辑。把差异全部收进各自通道，上层只认 `run()`。
 *
 * ## 权限纪律（各家都要落实）
 *
 * 三档由 `ChatPermission` 一路传进 `buildArgs`，缺省/脏值一律按 `plan` 处理。
 * **CLI 这一层只有两级**：五家都没有「每次都先问我」这种逐次授权的参数，
 * 所以 `manual` / `auto` 共用同一套「解除只读」参数，档位差异由提示词
 * 授权段与主进程的事后范围核对落实（见 `src/agent-chat/chat-permission.ts`）。
 *
 * | | plan（默认，只读） | manual / auto（用户显式授权） |
 * |---|---|---|
 * | Claude | 不传权限参数（默认无写权限） | `--permission-mode acceptEdits` |
 * | Codex | `--sandbox read-only` / `-c sandbox_mode="read-only"` | `workspace-write` |
 * | Gemini | `--approval-mode plan` | `--approval-mode auto_edit` |
 * | OpenCode | `--agent plan` | `--agent build` |
 * | Cursor | `--mode plan` | 去掉 plan（print 模式默认即可写） |
 *
 * 上述放开档的参数值均在本机 `<cli> --help` 里核过（2026-11-25），
 * **没有**采用 `bypassPermissions` / `yolo` / `danger-full-access` /
 * `--dangerously-bypass-approvals-and-sandbox` 这类全放开开关 ——
 * 连「自动」档也不放开，它放开的是文件类型与本地命令范围，不是审批绕过。
 * 可写档仍由主进程强制串行：多家并发写同一工作区必然互相覆盖。
 */
import { randomUUID } from 'node:crypto';
import { runChild } from '../agent-spawn';
import { defaultBinTargets } from './channel-signature';
import { makeLinePusher } from './line-pusher';
import type { ChannelProbeResult, TodoStatus } from '../../src/agent-chat/chat-contract';
import {
  canWriteFiles,
  normalizeChatPermission,
  type ChatPermission,
} from '../../src/agent-chat/chat-permission';
import type { McpTier } from '../mcp-tier';

/** 通道层统一从这里取档位类型与判据，避免五家各写一遍长相对路径 */
export { canWriteFiles, type ChatPermission } from '../../src/agent-chat/chat-permission';

/** 可接入的厂商 */
export type AgentProvider =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'opencode'
  | 'cursor'
  | 'workbuddy'
  | 'deepseek'
  | 'glm';

/**
 * 一次工具调用的归一化描述（界面上的进度时间线就靠它）。
 *
 * 五家的工具名五花八门（Read / Bash / command_execution / shell …），
 * 界面只需要五类。归一化放在各通道的解析器里，因为只有那一层知道原生名字。
 */
export interface ToolCall {
  kind: 'read' | 'edit' | 'run' | 'search' | 'other';
  /** 具体对象：文件路径 / 命令 / 网址；界面上直接展示 */
  detail: string;
  /** 原生工具名（排查「它到底调了什么」时要看原始值） */
  raw?: string;
}

/** 执行者自己维护的一条待办（界面按 status 打勾） */
export interface TodoItem {
  content: string;
  status: TodoStatus;
}

/** 一次发言的入参 */
export interface ChannelRunOpts {
  prompt: string;
  /** 厂商内的具体模型；留空则交给该 CLI 自己决定（避免把模型名写死） */
  model?: string;
  /** 该参与者已有的会话 id；null 表示首次发言 */
  sessionId: string | null;
  cwd?: string;
  signal?: AbortSignal;
  /** 权限档位；缺省按 discuss（只读）处理 */
  permission?: ChatPermission;
  /** 每收到一段新文本回调一次，参数是**累计**全文 */
  onStream?: (accumulated: string) => void;
  /**
   * 每出现一次新的工具调用回调一次（只报**新增**，不重复报旧的）。
   *
   * 界面靠它显示「读哪个文件 / 跑了什么命令」。没有它就只剩一段最终文字，
   * 用户看不出这十分钟里到底做了什么 —— 执行档最需要的恰恰是这个。
   */
  onTool?: (call: ToolCall) => void;
  /**
   * 待办清单的最新快照（不是增量）。
   *
   * 执行者每次调用 todo 工具都会**整体重写**这份清单（Claude 的 TodoWrite
   * 就是这么工作的），所以推送全量；若在界面侧按追加处理，被它自己删掉的
   * 旧条目会留在界面上变成勾不掉的僵尸待办。
   */
  onTodo?: (todos: readonly TodoItem[]) => void;
  /**
   * 码盾 MCP 注入；缺省表示不注入（外部调用方行为逐字不变）。
   *
   * 由 `chat-round.ts` 按项目与档位构造。`configPath` 为 null 时
   * 各家都不生成 MCP 参数，并在提示词里说明「无检测数据」。
   */
  mcp?: { configPath: string | null; tier: McpTier };
}

/** 一次发言的结果 */
export interface ChannelRunResult {
  ok: boolean;
  text: string;
  /** 续聊钥匙；首次发言后拿到，丢了该参与者就失忆 */
  sessionId: string | null;
  /** 花费（美元）；只有 Claude 提供，其余为 0 */
  costUsd: number;
  /** token 数；Codex 只给这个 */
  tokens?: number;
  error?: string;
}

/**
 * 通道可用性探测结果。
 *
 * 直接复用渲染层的 `ChannelProbeResult`：这两个字段是「这家能不能跑」的
 * 全部内容，主进程与界面必须完全一致 —— 各写一份的话，
 * 一边加字段另一边漏掉会表现为「界面上永远显示未安装」，
 * 而主进程其实探测成功了。
 *
 * 方向是 主进程 → 渲染层（type-only，编译后消失），
 * 与 `ipc/chat.ts` import `chat-core.ts` 同向，不构成循环。
 */
export type ChannelProbe = ChannelProbeResult;

/** 一个厂商通道 */
export interface AgentChannel {
  readonly provider: AgentProvider;
  /** 界面展示名 */
  readonly label: string;
  /** 发一次言 */
  run(opts: ChannelRunOpts): Promise<ChannelRunResult>;
  /** 能否跑（只检查可执行文件，不发真实请求） */
  probe(): Promise<ChannelProbe>;
  /**
   * 这家可能用到的可执行文件候选（裸名或绝对路径）。
   *
   * 探测缓存靠它算指纹（见 `agent-channels/channel-signature.ts`）：**只读盘、
   * 不启进程**，因此实现里不得调用任何会 spawn 的函数 —— Cursor / WorkBuddy
   * 的 `resolveBin` 会试跑候选，直接用它们会让「判断装没装」本身变成一次探测，
   * 正好把要省掉的开销又加回来。
   *
   * 返回空数组或省略表示「这家算不出指纹」，此时退回按时钟失效。
   */
  binTargets?: () => string[] | Promise<string[]>;
}

/**
 * 按行切分流式输出。
 *
 * `data` 事件可能把一行 JSON 劈成两半，必须缓冲到换行才解析，
 * 否则会频繁出现「JSON 解析失败」而被当成「AI 没说话」。
 */
export function createLineSplitter(onLine: (line: string) => void): (chunk: string) => void {
  let buffer = '';
  return (chunk: string) => {
    buffer += chunk;
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      onLine(line);
      idx = buffer.indexOf('\n');
    }
  };
}

/** 尝试把一行解析成 JSON 对象；失败返回 null（噪声行不该中断解析） */
export function tryParseJsonObject(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (trimmed === '' || !trimmed.startsWith('{')) return null;
  try {
    const obj = JSON.parse(trimmed) as unknown;
    if (typeof obj !== 'object' || obj === null) return null;
    return obj as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 讨论档单次发言的超时上限；三家共用，避免各自硬编码漂移 */
export const CALL_TIMEOUT_MS = 180_000;

/**
 * 写档（docs / code / all）的单次发言超时。
 *
 * 写代码 / 写文档要读多个文件、改多处、跑自检，实测 180s 必然撞线 ——
 * 用户报的就是「让 Agent 写文档，会话超时断掉，后面就接不上了」。
 * 10 分钟是「一个文件写完并自检」的量级；再长应该拆任务，而不是让用户干等。
 */
export const WRITE_CALL_TIMEOUT_MS = 600_000;

/**
 * 按权限档位选单次发言超时。
 *
 * 讨论档不给宽限：讨论一轮的价值随时间衰减，卡住 10 分钟不如让用户
 * 换个问法。写档必须给宽限：文件写一半被 SIGKILL 是最坏的中间态。
 */
export function callTimeoutMs(permission?: ChatPermission): number {
  return permission !== undefined && canWriteFiles(permission)
    ? WRITE_CALL_TIMEOUT_MS
    : CALL_TIMEOUT_MS;
}

/**
 * 各家探测版本的超时。
 *
 * 曾经写的是 15s，理由是「`--version` 应当秒回」。**那个假设是错的**，
 * 实测（2026-06-16，本机 macOS，七家一次 `--version` 各自耗时）：
 *
 * | claude | codex | dsh | opencode | cursor-agent | workbuddy | gemini |
 * |---|---|---|---|---|---|---|
 * | 0.9s | 1.6s | 3.2s | 12.7–19.5s | 15.5–21.8s | 32.9–43.2s | 36.5–49.6s |
 *
 * 后四家`--version`要走它们自己的 node 启动与初始化，落在 15s 两侧 ——
 * opencode 实测过一次 12.7s（判绿）又一次 19.5s（判红）。于是同一个已装好的
 * CLI，在侧边栏上「一会儿未装、一会儿正常」来回跳：这不是装了没装的问题，
 * 而是**阈值恰好压在真实耗时的分布中间**，每次探测都在抛硬币。
 *
 * 90s 是「七家并发探测 + 机器本身还有负载」实测最慢值（49.6s）的约两倍。
 * 探测是异步的，等久一点只是晚一点上绿点，比给一个错的结论好。
 */
export const PROBE_TIMEOUT_MS = 90_000;

/**
 * 起子进程的公共参数：可执行文件、参数、工作目录、取消信号。
 *
 * 流式通道（`runChannelLines`）与一次性子进程（`agent-spawn.ts` 的
 * `RunChildOptions`）都要这几项，各写一份会被重复代码巡检判成重复区，
 * 且改字段时要记得改两处。这里作为单一事实源。
 */
export interface SpawnBase {
  /** 可执行文件名或绝对路径 */
  bin: string;
  /** 已构造好的 CLI 参数 */
  args: string[];
  /** 工作目录，默认继承主进程 */
  cwd?: string;
  /** 取消信号：中止时杀掉子进程 */
  signal?: AbortSignal;
}

/**
 * 构造各家 CLI 参数的公共入参。
 *
 * 五个通道（codex / cursor / gemini / opencode / workbuddy 的非基座部分）
 * 的 `build*Args` 签名逐字相同 —— 曾经各写一份，加一个参数（如 `effort`）
 * 就要改五处且容易漏。这里作为单一事实源，各家只实现参数拼装本身。
 */
export interface ChannelArgsOpts {
  /** 用户这一轮的提示词 */
  prompt: string;
  /** 指定模型；空则跟随 CLI 默认 */
  model?: string;
  /** 续聊用的会话 id；null 表示新会话 */
  sessionId: string | null;
  /** 写权限档位（决定是否放开写入） */
  permission?: ChatPermission;
  /**
   * 码盾 MCP 注入；缺省表示不注入（外部调用方与旧测试逐字不变）。
   *
   * `configPath` 为 null 表示「该家不支持 / 配置不可用」，此时各家都不得
   * 生成任何 MCP 参数 —— 半截配置会让 Agent 以为有工具而调用失败。
   */
  mcp?: { configPath: string | null; tier: McpTier };
}

/** 合并静态 env 与按次计算的 env；两者都没有时返回 undefined（不传 env 字段） */
function mergeEnv(
  base: Record<string, string> | undefined,
  extra: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!base && !extra) return undefined;
  return { ...base, ...extra };
}

/**
 * 把子进程层的失败翻译成统一的错误文案。
 *
 * 三家共用的部分：spawn 失败（没装 / 没权限）、超时。
 * 返回 null 表示「进程层没出错」，由各通道自己判断业务成败 ——
 * 因为「退出码 0 但正文为空」的判断口径各家不同（Codex 要求 agent_message、
 * Claude 要求 result 行）。
 */
export function describeProcessFailure(
  raw: { spawnError?: Error; timedOut: boolean },
  opts: { bin: string; label: string; envVar: string; timeoutMs?: number },
): string | null {
  if (raw.spawnError) {
    return (
      `找不到 ${opts.bin}（${raw.spawnError.message}）。` + `装好后可用 ${opts.envVar} 指定绝对路径`
    );
  }
  if (raw.timedOut) {
    const secs = Math.round((opts.timeoutMs ?? CALL_TIMEOUT_MS) / 1000);
    return `${opts.label} 响应超时（${secs}s）`;
  }
  return null;
}

/**
 * 构造一个失败结果，减少各通道里反复出现的同形状字面量。
 *
 * 看起来只是省几行，实际是在保证三家的失败结果**字段一致**：
 * 曾经 Codex 漏传 tokens、Gemini 漏传 text，界面上表现为「有的家失败后花费栏消失」。
 */
export function failedResult(opts: {
  text?: string;
  sessionId: string | null;
  error: string;
  costUsd?: number;
  tokens?: number;
}): ChannelRunResult {
  return {
    ok: false,
    text: opts.text ?? '',
    sessionId: opts.sessionId,
    costUsd: opts.costUsd ?? 0,
    tokens: opts.tokens,
    error: opts.error,
  };
}

/**
 * 「Claude 风格」参数构造的入参（Claude / Gemini 共用，也用于各自的导出签名）。
 *
 * 提取成类型而不是各写一遍结构化签名：门禁实测到同一段字面量出现四次，
 * 更要紧的是给某个通道加参数时（如 model 改成必填）会漏改其中一处。
 */
export interface PromptStyleArgsOpts {
  prompt: string;
  model?: string;
  sessionId: string | null;
  newSessionId: string;
  /** 权限档位；缺省 discuss，保证旧调用方逐字不变 */
  permission?: ChatPermission;
  /** 码盾 MCP 注入；缺省不注入 */
  mcp?: { configPath: string | null; tier: McpTier };
}

/**
 * 构造「Claude 风格」CLI 的参数。
 *
 * Claude 与 Gemini 的接口几乎同构（实测 2026-11-24）：
 * 都用 `-p <prompt>`、`--session-id` / `--resume`、`--output-format stream-json`、`--model`。
 * 差异只有权限模式与额外的 flag，故共用这段，各自再追加。
 *
 * 单独提取的理由不只是去重：两家的**参数顺序若不一致**，
 * 排查问题时很容易以为是某家 CLI 的怪癖，实际是我们自己写歪了。
 */
export function buildPromptStyleArgs(opts: PromptStyleArgsOpts): string[] {
  const args = ['-p', opts.prompt];
  if (opts.sessionId) args.push('--resume', opts.sessionId);
  else args.push('--session-id', opts.newSessionId);
  args.push('--output-format', 'stream-json');
  if (opts.model?.trim()) args.push('--model', opts.model.trim());
  return args;
}

/** 探测失败原因的截断长度：首行通常就是结论，堆栈没必要整段塞进界面 */
const PROBE_ERROR_MAX = 300;

/** 取第一条非空行；整段为空返回空串 */
export function firstNonEmptyLine(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t !== '') return t;
  }
  return '';
}

/**
 * 「进程起来了但退出码非 0」时说清它到底报了哪句话。
 *
 * ## 为什么必须带上 stderr（2026-12-04 实测踩坑）
 *
 * 原先退出码非 0 时只回 `available: false`，`detail` 取的是 **stdout** 首行。
 * 而 CLI 的失败原因几乎都写 stderr，于是界面上只剩一个橙点写「未装」，
 * 原因全被丢掉。
 *
 * 真实案例：`~/.local/bin/gemini-proxy` 这个壳脚本指向了一个已删除的适配器，
 * spawn 是**成功**的（不是 ENOENT），进程随后自己抛 `MODULE_NOT_FOUND` 退出 1。
 * 界面上表现为「Gemini 未装」—— 用户会跑去重装一个本来就装好的 CLI。
 *
 * stderr 优先、stdout 兜底：spawn 成功但退出非 0 的情形里，写结论的那一侧
 * 可能是任一者（有的壳把错误 echo 到 stdout）。
 */
export function describeProbeFailure(
  bin: string,
  code: number | null,
  stderr: string,
  stdout: string,
): string {
  const reason = firstNonEmptyLine(stderr) || firstNonEmptyLine(stdout);
  const how = code === null ? '被信号中止' : `退出码 ${code}`;
  if (reason === '') return `${bin} 探测失败（${how}），没有任何输出`;
  const head = reason.length > PROBE_ERROR_MAX ? `${reason.slice(0, PROBE_ERROR_MAX)}…` : reason;
  return `${bin} 探测失败（${how}）：${head}`;
}

/**
 * 通用的通道探测：跑 `<bin> --version` 判断装了没。
 *
 * 三家一致，故提取。**注意**：`--version` 不需要认证，
 * 所以「available: true」只说明装了，不说明登录了 ——
 * 登录状态只有真实调用时才暴露（Gemini 会打印明确的认证提示）。
 *
 * 三种失败必须分开说（见文件头的四态口径）：
 * - spawn 失败 ⇒ 真的没装 / 没权限；
 * - 超时 ⇒ 没测准（`indeterminate`），不许下「未装」的结论；
 * - 退出码非 0 ⇒ 装是装了，但**它自己说跑不起来**，把它的原话带出来。
 */
export async function probeByVersion(bin: string, label: string): Promise<ChannelProbe> {
  const raw = await runChild({ bin, args: ['--version'], timeoutMs: PROBE_TIMEOUT_MS });
  if (raw.spawnError) {
    return { available: false, error: `找不到 ${bin}：${raw.spawnError.message}` };
  }
  // 超时是「没测出来」，不是「没装」—— 见 ChannelProbeResult.indeterminate
  if (raw.timedOut) return { available: false, indeterminate: true, error: `${label} 探测超时` };
  if (raw.code !== 0) {
    return {
      available: false,
      error: describeProbeFailure(bin, raw.code, raw.stderr, raw.stdout),
    };
  }
  return { available: true, detail: firstNonEmptyLine(raw.stdout) };
}

/**
 * 「跑一次 CLI 并把流式输出喂给解析器」的样板（五家共用）。
 *
 * ## 为什么必须提取
 *
 * 五家通道的 `run` 里，除了「构造参数」与「读 state」之外完全相同：
 * 建行分割器 → 只在正文有变化时推流 → runChild → 补一个换行收尾 → finishChannelRun。
 * 这段样板各写一遍的代价不只是 20 行重复 —— 实测中它导致过两处不一致：
 * 有的通道忘了 `push('\n')`（最后一行没有换行符时被丢掉），
 * 有的通道在空增量时也调 onStream（渲染层每帧重算）。
 *
 * ## 参数
 *
 * - `args`：已构造好的 CLI 参数（各家的差异全在这里）
 * - `readText`：从 state 读出「当前可见正文」，用于判断要不要推流
 * - 其余同 {@link finishChannelRun}
 */
export async function runChannelLines<S>(opts: SpawnBase & {
  /** 追加给子进程的环境变量（如 Gemini 的 GEMINI_CLI_TRUST_WORKSPACE） */
  env?: Record<string, string>;
  state: S;
  /** 处理一行输出，就地改 state */
  consumeLine: (line: string, state: S) => void;
  /** 从 state 读当前正文（判断是否有增量） */
  readText: (state: S) => string;
  /** 有增量时回调累计全文 */
  onStream?: (accumulated: string) => void;
  label: string;
  envVar: string;
  read: (state: S) => {
    text: string;
    sessionId: string | null;
    costUsd?: number;
    tokens?: number;
    error?: string | null;
  };
  authHint?: (haystack: string, bin: string) => string | null | Promise<string | null>;
  forceFail?: (state: S) => string | null;
  /**
   * 是否已经收到「本轮完成」信号。
   *
   * 用来区分两种超时：模型已经说完、但 CLI 进程没退出（可安全收尾），
   * 和真的没有响应（必须报超时）。OpenCode 用 `step_finish` 标记完成。
   */
  isComplete?: (state: S) => boolean;
  /** 单次发言超时；缺省按讨论档（180s）。写档由调用方放宽到 10 分钟 */
  timeoutMs?: number;
  onTool?: (call: ToolCall) => void;
  /**
   * 从状态里读「到目前为止的全部工具调用」。
   *
   * 与 `readText` 同一套差分思路：解析器只管往 state 里追加，推流由这里
   * 比对前后长度、只报新增 —— 各家不必自己记住「报过哪些」。
   */
  readTools?: (state: S) => readonly ToolCall[];
  /** 从状态里读待办清单；没有 todo 概念的厂商不实现即可 */
  readTodos?: (state: S) => readonly TodoItem[] | undefined;
  onTodo?: (todos: readonly TodoItem[]) => void;
}): Promise<ChannelRunResult> {
  const push = createLineSplitter(
    makeLinePusher({
      state: opts.state,
      consumeLine: opts.consumeLine,
      readText: opts.readText,
      onStream: opts.onStream,
      onTool: opts.onTool,
      readTools: opts.readTools,
      onTodo: opts.onTodo,
      readTodos: opts.readTodos,
    }),
  );

  const raw = await runChild({
    bin: opts.bin,
    args: opts.args,
    cwd: opts.cwd,
    signal: opts.signal,
    env: opts.env,
    timeoutMs: opts.timeoutMs ?? CALL_TIMEOUT_MS,
    onStdout: push,
  });
  // 最后一行可能没有换行符：不补这一下会丢掉模型说的最后一句话
  push('\n');

  return finishChannelRun({
    raw,
    state: opts.state,
    read: opts.read,
    bin: opts.bin,
    label: opts.label,
    envVar: opts.envVar,
    timeoutMs: opts.timeoutMs ?? CALL_TIMEOUT_MS,
    authHint: opts.authHint,
    forceFail: opts.forceFail,
    isComplete: opts.isComplete,
  });
}
/**
 * 「流式解析 + 进程结果 → 统一结果」的收尾逻辑（五家共用）。
 *
 * ## 为什么必须提取
 *
 * 五家的差异全在**怎么解析一行**（`parse` 回调）与**怎么取正文/花费**
 * （`read` 回调）。而「进程层失败怎么说」「正文为空算不算失败」
 * 「退出码非零但已有正文怎么办」这三件事，五家应当完全一致。
 *
 * 各写一遍的实际后果（改之前就是这样）：Claude 在进程失败时带上了已收到的
 * 正文，OpenCode 却没带 —— 用户在 Claude 那边能看到半截回答 + 失败原因，
 * 在 OpenCode 那边只看到「未给出回应」，明明已经说了半句话。
 *
 * ## 参数
 *
 * - `state`：各通道自己的解析状态（本函数不关心它长什么样）
 * - `read`：从 state 读出「正文 / 会话 id / 花费 / token / 内部错误」
 * - `label`/`bin`/`envVar`：失败文案用
 * - `authHint`：能识别认证错误时返回给用户的可操作文案；返回 null 表示不是认证问题
 */
export async function finishChannelRun<S>(opts: {
  raw: {
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    spawnError?: Error;
  };
  state: S;
  read: (state: S) => {
    text: string;
    sessionId: string | null;
    costUsd?: number;
    tokens?: number;
    /** 解析过程中记下的错误（如 Codex 的配置告警、Cursor 的 is_error） */
    error?: string | null;
  };
  bin: string;
  label: string;
  envVar: string;
  /**
   * 认证错误的可操作提示；不是认证问题返回 null。
   *
   * 允许返回 Promise 且传入 `bin`：WorkBuddy 要据此区分「App 包内那份
   * 无法执行 /login 的 headless 产物」与「独立安装版」，两者该说的话不同。
   * 其余四家的提示是常量字符串，同步返回即可，不因此多写闭包。
   */
  authHint?: (haystack: string, bin: string) => string | null | Promise<string | null>;
  /**
   * 「有正文也要判失败」的情形（Claude 的 `is_error` 结果行）。
   *
   * 与 authHint 分开：认证是「你还没配好」，这是「模型明确报了错」，
   * 两种文案与用户该做的事完全不同，混成一个回调会逼着实现里写分支。
   */
  forceFail?: (state: S) => string | null;
  /** 收到完成信号时，超时只意味着「进程没退」，不意味着「没回答」 */
  isComplete?: (state: S) => boolean;
  /** 本次调用的超时上限：只用来把「超时了多少秒」说准 */
  timeoutMs?: number;
}): Promise<ChannelRunResult> {
  const { raw, state, read, bin, label, envVar } = opts;
  const m = read(state);
  const text = m.text.trim();
  const base = {
    // spawn 失败 = 进程根本没起来，那个会话 id 不存在，不能落库去续
    sessionId: raw.spawnError ? null : m.sessionId,
    costUsd: m.costUsd ?? 0,
    tokens: m.tokens,
  };

  const procErr = describeProcessFailure(raw, { bin, label, envVar, timeoutMs: opts.timeoutMs });
  if (procErr) {
    // 模型已经说完（有完成信号 + 正文），只是 CLI 因 MCP 孙进程没退 ——
    // 这不是「没回答」，而是「进程没散场」。按成功收尾，别把已产出的正文
    // 降级成一条「响应超时」的占位，用户会以为整轮白跑。
    if (raw.timedOut && text !== '' && (opts.isComplete?.(state) ?? false)) {
      return { ok: true, text, ...base };
    }
    return failedResult({ ...base, text, error: timeoutTip(raw, base, procErr) });
  }

  // 认证问题优先于「正文为空」：未登录时正文必然为空，
  // 此时说「无输出」会让用户去查安装，而真正该做的是去登录
  if (opts.authHint) {
    const hint = await opts.authHint(`${m.text}\n${raw.stderr}`, bin);
    if (hint) return failedResult({ ...base, text, error: hint });
  }

  if (opts.forceFail) {
    const forced = opts.forceFail(state);
    if (forced) return failedResult({ ...base, text, error: forced });
  }

  if (text !== '') return { ok: true, text, ...base };

  const stderr = raw.stderr.trim();
  const reason = m.error ?? (stderr !== '' ? stderr : `${label} 退出码 ${raw.code}`);
  return failedResult({ ...base, error: reason });
}

/**
 * 失败原因里那句「超时」该怎么写。
 *
 * 超时不该只说「超时」：会话钥匙通常还在（`--session-id` 是我们生成的），
 * 用户看到一句干巴巴的超时只会以为整轮白跑，然后放弃这个任务。
 *
 * 抽成独立函数是为了让 `finishChannelRun` 守住 80 行门禁 —— 这段文案
 * 本来就与「拿正文 / 判成功」是两件事。
 */
function timeoutTip(
  raw: { timedOut: boolean },
  base: { sessionId: string | null },
  procErr: string,
): string {
  return raw.timedOut && base.sessionId !== null
    ? `${procErr}。本轮已中止，会话仍在 —— 回复「继续」可从断点接着做`
    : procErr;
}
/**
 * 通道规格（`defineAgentChannel` 的入参）。
 *
 * 拆成具名类型而不是留一大段 inline：工厂体里的 `callOf` 也要引用它，
 * 内联的话两处都得写一遍同样的形状。
 */
export interface ChannelSpec<S> {
  provider: AgentProvider;
  label: string;
  /** 覆盖可执行文件名的环境变量；未设置时用 fallbackBin */
  envVar: string;
  fallbackBin: string;
  /** 部分通道（Cursor）要先在多个候选名里挑，故允许整体覆盖；可以异步（挑名字要试跑） */
  resolveBin?: () => string | Promise<string>;
  /** 追加给子进程的环境变量（如 Gemini 的 GEMINI_CLI_TRUST_WORKSPACE） */
  env?: Record<string, string>;
  /**
   * 按 run 的入参追加环境变量（MCP 注入口）。
   *
   * 与静态 `env` 分开：静态那份是「这家永远需要」的固定值，
   * 这份要按本次档位与项目路径算出配置文件名，是动态的。
   *
   * 允许异步：DeepSeek 要在 PATH 里找「与 dsh 同目录的 node」，
   * 那是探磁盘，主进程禁止同步 IO（`no-fs-sync` 门禁），只能 await。
   */
  envFor?: (opts: ChannelRunOpts) => Record<string, string> | undefined | Promise<Record<string, string> | undefined>;
  buildArgs: (opts: BuildArgsOpts) => string[];
  /**
   * 该通道的会话 id 由**我们**指定（`--session-id` / `--resume` 同一套 uuid）。
   *
   * 为 true 时工厂把预生成的 id 塞进 `initState`，超时也能落库；
   * 为 false（Codex / OpenCode / Cursor 自生成 id）时不能预填 —— 填了就是
   * 一个 CLI 不认识的假 id，下一轮 resume 会失败。
   */
  presetSessionId?: boolean;
  initState: (sessionId: string | null) => S;
  /** 从解析状态读全部工具调用（配合 `runChannelLines` 的差分推流） */
  readTools?: (state: S) => readonly ToolCall[];
  /** 从解析状态读待办清单；只有支持 todo 工具的厂商实现 */
  readTodos?: (state: S) => readonly TodoItem[] | undefined;
  consumeLine: (line: string, state: S) => void;
  readText: (state: S) => string;
  read: (state: S) => {
    text: string;
    sessionId: string | null;
    costUsd?: number;
    tokens?: number;
    error?: string | null;
  };
  authHint?: (haystack: string, bin: string) => string | null | Promise<string | null>;
  forceFail?: (state: S) => string | null;
  /**
   * 是否已经收到本轮的完成信号。
   *
   * 例如 OpenCode 的 `step_finish`：有它 + 有正文，说明模型已经说完，
   * 即使 CLI 因 MCP 子进程没退出，也不该把整轮判成「响应超时」。
   */
  isComplete?: (state: S) => boolean;
  /** 自定义探测（默认跑 `--version`） */
  probe?: () => Promise<ChannelProbe>;
  /**
   * 覆盖「可执行文件候选」（探测缓存算指纹用，见 `AgentChannel.binTargets`）。
   * 缺省由 `envVar` / `fallbackBin` 推出；多候选通道（Cursor / WorkBuddy）自己给。
   * **必须只读列出、不得试跑** —— 算指纹的定义就是「不启进程」。
   */
  binTargets?: () => string[] | Promise<string[]>;
}
/** `buildArgs` 的入参：各家的差异全在这里构造 */
export interface BuildArgsOpts {
  prompt: string;
  model?: string;
  sessionId: string | null;
  /**
   * 首轮会话 id：由通道工厂**在起进程之前**生成，同时交给 `buildArgs`
   * 与 `initState`。
   *
   * 以前是各通道在 buildArgs 里 `randomUUID()`，id 只进了命令行、没进 state；
   * 首轮若超时/被中止，没有 result 行 → 读到的 sessionId 是 null → 不落库，
   * 下一轮只能开新会话，用户看到的就是「写文档写到一半，会话断了接不上」。
   */
  newSessionId: string;
  permission: ChatPermission;
  mcp?: { configPath: string | null; tier: McpTier };
}

/**
 * 定义一个通道（五家共用的工厂）。
 *
 * ## 为什么需要工厂
 *
 * 五个通道文件里，`run` 的骨架完全一样：
 *
 * ```ts
 * const bin = process.env.ZH_X_BIN?.trim() || 'x';
 * const state = initState(opts.sessionId);
 * return runChannelLines({ bin, args: buildXArgs(...), cwd, signal, state, ... });
 * ```
 *
 * 各写一遍时，门禁实测到 codex/cursor/opencode 之间 3 处 duplicated-code。
 * 更实际的问题是：这段骨架里有两处「每家都必须记得做」的事 ——
 * 环境变量名要在三处一致（探测 / run / 报错文案），
 * 以及 `sessionId` 必须从 `opts` 初始化进 state（忘了就每轮失忆）。
 * 工厂把这两件事收进一处，通道文件只剩「怎么构造参数、怎么解析一行」。
 */
export function defineAgentChannel<S>(spec: ChannelSpec<S>): AgentChannel {
  const binOf = async (): Promise<string> =>
    spec.resolveBin
      ? await spec.resolveBin()
      : process.env[spec.envVar]?.trim() || spec.fallbackBin;

  /** 一次调用的完整入参：把 spec 与本次 opts 合成 `runChannelLines` 要的形状 */
  async function callOf(opts: ChannelRunOpts, bin: string, newSessionId: string): Promise<Parameters<typeof runChannelLines<S>>[0]> {
    return {
      bin,
      onTool: opts.onTool,
      onTodo: opts.onTodo,
      args: spec.buildArgs({
        prompt: opts.prompt,
        model: opts.model,
        sessionId: opts.sessionId,
        newSessionId,
        permission: normalizeChatPermission(opts.permission),
        mcp: opts.mcp,
      }),
      cwd: opts.cwd,
      signal: opts.signal,
      // 写档放宽超时：写代码/写文档 180s 必然撞线（见 callTimeoutMs）
      timeoutMs: callTimeoutMs(opts.permission),
      env: mergeEnv(spec.env, await spec.envFor?.(opts)),
      state: spec.initState(spec.presetSessionId ? newSessionId : opts.sessionId),
      readTools: spec.readTools,
      readTodos: spec.readTodos,
      consumeLine: spec.consumeLine,
      readText: spec.readText,
      onStream: opts.onStream,
      label: spec.label,
      envVar: spec.envVar,
      read: spec.read,
      authHint: spec.authHint,
      forceFail: spec.forceFail,
      isComplete: spec.isComplete,
    };
  }

  return {
    provider: spec.provider,
    label: spec.label,
    /** 探测缓存算指纹用的候选清单；缺省由 `defaultBinTargets` 推出（不启进程） */
    binTargets: () => spec.binTargets?.() ?? defaultBinTargets(spec.envVar, spec.fallbackBin),

    /** 首轮 id 在这里生成一次，两条路径（参数 / state）用同一个值 */
    async run(opts: ChannelRunOpts): Promise<ChannelRunResult> {
      return runChannelLines(await callOf(opts, await binOf(), opts.sessionId ?? randomUUID()));
    },

    async probe(): Promise<ChannelProbe> {
      if (spec.probe) return spec.probe();
      return probeByVersion(await binOf(), spec.label);
    },
  };
}

