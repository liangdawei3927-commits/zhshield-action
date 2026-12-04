/**
 * DeepSeek Harness 通道（`dsh` CLI，npm 包 `@deepseek-ai/dsh`）。
 *
 * 实测依据（2026-11-27，dsh 0.2.2-rc.5，macOS）：
 *
 * - 新会话：`dsh headless --json "<task>"` → 会话 id 在首行
 *   `{"type":"session","sessionId":"session-<uuid>","cwd":"..."}`
 * - 续聊：`dsh headless --json --session-id <id> "<task>"`
 * - 正文：`{"type":"text","text":"..."}`（**累计全文**，不是增量）
 * - 结论：`{"type":"final","sessionId":...,"reason":...,"text":"..."}`
 * - 用量：`{"type":"status","phase":"step_end","usage":{"totalTokens":N}}`
 *
 * 实测证据（同一条 session 前后两问）：
 * ```
 * dsh headless --json "只回复两个字：你好"        → sessionId: session-566196b5-...
 * dsh headless --json --session-id session-566196b5-... "我刚才让你回复了什么" → 你好
 * ```
 *
 * ## 与另外六家的关键差异
 *
 * | | DeepSeek | Claude / Gemini | Codex | OpenCode |
 * |---|---|---|---|
 * | 子命令 | 必须带 `headless` | 无 | `exec` | `run` |
 * | 续聊 | `--session-id <id>` | `--resume <id>` | `exec resume <id>` | `-s <id>` |
 * | 新增会话 | **不能预置 id**，只能从首行读回 | `--session-id <新uuid>` | 自动生成 | 自动生成 |
 * | 正文 | `text` 事件是**累计** | delta 增量 | `agent_message` | 分段 |
 * | 指定模型 | **没有 `--model`** | `--model` | 无 | `-m` |
 *
 * ## 三处「写错就静默失效」的坑
 *
 * 1. **不能预置 session id**。别家（Claude / Gemini）可以先用 `uuidgen` 生成
 *    一个新 id 传进去，dsh 不行：`--session-id` 是「接管一条**已存在**的会话」，
 *    实测传一个不存在的 id 直接以
 *    `session "..." does not exist; omit --session-id to start a new Session`
 *    退出。所以首轮不传，从 `session` 行读回来再存进 `ChatAgent.sessionId`。
 *
 * 2. **会话被清理后必须丢掉旧 id 重来**。承上：一旦用户清过 `$DSH_HOME/sessions`，
 *    库里存的 id 就成了死 id，此后这个参与者**每一轮都会失败**，
 *    而且失败原因看起来像「装坏了」。故 `run` 外面包了一层重试：
 *    识别到死 id 就丢掉 sessionId 重开一条新会话（见下方 `deepseekChannel`）。
 *
 * 3. **`text` 事件是累计全文**。当增量追加会让台词每步翻倍重复。
 *    同一步内直接覆盖；终态 `final.text` 才是权威全文。
 *
 * ## 权限
 *
 * `--dump-config` 核到的档位预设只有三个：`read-only` / `workspace-write` /
 * `danger-full-access`。讨论档用 `read-only`，写档用 `workspace-write` ——
 * **不使用** `danger-full-access`，与其余六家「连全允许档也不放开审批绕过」同纪律。
 *
 * `--approval-policy never` 是子进程场景的必需项：默认 `ask` 会在没有终端的地方
 * 卡到超时（这里是管道、没人能回答审批提示）。
 *
 * ## 指定模型为什么不做
 *
 * `dsh headless --model ...` 实测直接报 `unknown option '--model'`：
 * 模型属于 profile 配置（`agent-default-model`），不在单条命令的参数面上。
 * 想按次覆盖只能用 `--patch` 叠一层 overlay，但实测「只写 model 不写 provider」
 * 会被校验拒绝（`provider missing required`），而 provider 名是用户私有网关的
 * 配置（本机是 `local` + 自建模型目录），写进产品会污染其他人 ——
 * 与 `model-catalog.ts` 里不收录 Codex 私有 gateway 模型名同一个理由。
 * 故本通道只提供「跟随 CLI 默认」，模型由用户在自己的 profile 里换。
 *
 * ## MCP 未接入
 *
 * dsh 有自己的 MCP seam，但**本机未实测**。按 `mcp-injection.ts` 的纪律
 * （「新增前必须先在本机实测，不允许照文档推测」），在验证之前不注入：
 * 注入失败的表现是「Agent 以为有工具、调用后报错」，比没有工具更糟。
 */
import { access } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { runChild } from '../agent-spawn';
import {
  canWriteFiles,
  defineAgentChannel,
  describeProbeFailure,
  PROBE_TIMEOUT_MS,
  tryParseJsonObject,
  type AgentChannel,
  type ChannelArgsOpts,
  type ChannelProbe,
  type ChannelRunOpts,
  type ChannelRunResult,
} from './types';
import { captureSessionId } from './streaming-protocol';

/** 解析中的 DeepSeek 会话状态 */
export interface DeepseekState {
  sessionId: string | null;
  /** 最近一条 `text` 事件的正文（同一步内是累计全文，故覆盖而非追加） */
  text: string;
  /** 终态 `final` 行；有它就以它的 `text` 为准 */
  final: Record<string, unknown> | undefined;
  tokens: number;
  /** 解析过程中记下的错误（仅当正文为空时才拿来当失败原因） */
  error: string | null;
}

export function emptyDeepseekState(sessionId: string | null = null): DeepseekState {
  return { sessionId, text: '', final: undefined, tokens: 0, error: null };
}

/** 本次发言的可见正文：终态 `final.text` 优先，其次 `text` 事件的累计全文 */
export function deepseekText(state: DeepseekState): string {
  return typeof state.final?.text === 'string' ? state.final.text : state.text;
}

/**
 * 处理一条 JSONL 事件。
 *
 * 只认五种，其余（`tool_call` / `tool_result` / `turn_start` 等）忽略：
 * - `session` → 会话 id（首轮只有这里能拿到）
 * - `text` → 正文（**覆盖**，不是追加）
 * - `status` 且 `phase: "step_end"` → token 用量
 * - `error` → 记失败原因（不覆盖已有正文）
 * - `final` → 终态结论行
 *
 * `thinking` 事件必须忽略：它是模型的内部推理，不属于台词。
 * 实测它会混在正文之前出现，误收会让界面先闪一段英文推理草稿。
 */
export function consumeDeepseekEvent(line: string, state: DeepseekState): void {
  const rec = tryParseJsonObject(line);
  if (!rec) return;

  captureSessionId(rec, 'sessionId', state);
  switch (rec.type) {
    case 'session':
      // sessionId 已在上面统一接住，这里无需重复处理
      break;
    case 'text':
      if (typeof rec.text === 'string') state.text = rec.text;
      break;
    case 'status':
      if (rec.phase === 'step_end') consumeStepUsage(rec, state);
      break;
    case 'error':
      if (typeof rec.message === 'string') state.error = rec.message.split('\n')[0] ?? rec.message;
      break;
    case 'final':
      state.final = rec;
      break;
    default:
      // thinking / tool_call / tool_result / turn_start 等：不参与台词
      break;
  }
}

/** `step_end` 的用量（一次回答可能有多个 step，累加） */
function consumeStepUsage(rec: Record<string, unknown>, state: DeepseekState): void {
  const usage = rec.usage as Record<string, unknown> | undefined;
  const total = typeof usage?.totalTokens === 'number' ? usage.totalTokens : 0;
  if (total > 0) state.tokens += total;
}

/**
 * 构造 DeepSeek 参数。
 *
 * 单独导出便于单测锁住三处实测出来的要点：
 *
 * 1. **必须有 `headless` 子命令**。裸跑 `dsh` 会进 TUI，在子进程里表现为挂到超时。
 * 2. **必须有 `--json`**。默认输出是给人看的最终消息，切不出会话 id 与用量。
 * 3. **`--session-id` 只在续聊时给**（见文件头第 1 条：它接管的是已存在的会话）。
 */
export function buildDeepseekArgs(opts: ChannelArgsOpts): string[] {
  const args = ['headless', '--json'];

  // 讨论档只读：与 Codex 的 read-only sandbox、OpenCode 的 plan agent 同纪律。
  args.push('--permission-mode', canWriteFiles(opts.permission) ? 'workspace-write' : 'read-only');
  // 子进程里没有人能回答审批提示；默认 ask 会挂到超时
  args.push('--approval-policy', 'never');

  if (opts.sessionId) args.push('--session-id', opts.sessionId);

  // 提示词必须最后：dsh 按位置参数收 task，多词会以空格拼接，
  // 插在任何 flag 后面都会把 flag 的取值当成任务正文的一部分。
  args.push(opts.prompt);
  return args;
}

/**
 * 死会话 id 的判定。
 *
 * 实测原文：`session "session-…" does not exist; omit --session-id to start a new Session`。
 * 单独导出是因为这条判据决定「要不要重开一条会话」，写错会让参与者永久失声。
 */
export function looksLikeDeepseekStaleSession(text: string): boolean {
  return /session\b.*\bdoes not exist/i.test(text);
}

/** 识别未配置凭据 / 未选模型：翻译成「去配 dsh 的 provider」 */
export function looksLikeDeepseekAuthError(text: string): boolean {
  return /No API key for provider|PI_AI_ERROR|MISSING_CREDENTIAL|INVALID_CREDENTIAL|UNKNOWN_MODEL/i.test(
    text,
  );
}

/**
 * 静默退出的判定：退出码 0，但一行输出都没有。
 *
 * 实测（2026-11-27）：`dsh` 0.2.2-rc.5 跑在 Node 20 下时，`--version` 与正常任务
 * **都是退出码 0、stdout/stderr 各 0 字节** —— 不报错、不说话，跟装坏了长得一样。
 * 换成 Node 24 立刻正常。所以在应用里看到「退出码 0」这一条，八成就是解释器版本不对。
 */
export function looksLikeDeepseekSilentExit(error: string | undefined): boolean {
  return /退出码 0\b/.test(error ?? '') && !/timeout/i.test(error ?? '');
}

/** 静默退出时给用户看的话：说清是什么、以及怎么修 */
const SILENT_EXIT_REASON =
  '`dsh` 退出码 0 且零输出。实测这是它跑在了太旧的 Node 上（0.2.x 在 Node 20 下连 ' +
  '`--version` 都静默退出，Node 24 正常）。`dsh` 是 `#!/usr/bin/env node` 脚本，' +
  '谁在 PATH 里最先被找到就用谁；应用从桌面启动时 PATH 里常有旧版 node 排在前面。' +
  '把与 dsh 同目录的那个 node 提到 PATH 最前，或用 ZH_DSH_BIN 指向该 dsh。';

/**
 * 让 `dsh` 的 shebang 解析到「和它装在一起的那个 node」。
 *
 * ## 为什么必须是这一层
 *
 * `dsh` 是 `#!/usr/bin/env node` 的脚本，本身不带解释器。npm 全局 bin 目录与
 * 对应的 node 可执行文件在**同一目录**下（本机是 `~/.nvm/versions/node/vX/bin/`
 * 里既有 `node` 也有 `dsh`），所以找到「同时装有 dsh 与 node 的目录」并提到
 * PATH 最前，就能让 shebang 用对版本 —— 不需要硬编码任何 nvm 路径。
 *
 * 中间层垫片（只有 `dsh`、没有 `node` 的目录，例如 `node_modules/.bin`）会被跳过：
 * 那是转发脚本，真正的解释器仍在它指向的那一层的同目录里。
 *
 * 返回 `undefined` 表示「不用改」：找不到这样的目录，或它本来就在最前。
 */
export async function deepseekPathEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string> | undefined> {
  const raw = env.PATH ?? '';
  const dirs = raw.split(delimiter).filter((d) => d !== '');
  if (dirs.length === 0) return undefined;

  const override = env.ZH_DSH_BIN?.trim() ?? '';
  const candidates: string[] = [];
  // 显式指定了 dsh 路径时，它所在目录优先（那才是最该用的那一套）
  if (override.includes('/') || override.includes('\\')) candidates.push(dirname(override));
  candidates.push(...dirs);

  let chosen: string | undefined;
  for (const dir of candidates) {
    if (await dirHasDshAndNode(dir)) {
      chosen = dir;
      break;
    }
  }
  if (!chosen || dirs[0] === chosen) return undefined;
  return { PATH: [chosen, ...dirs].join(delimiter) };
}

/**
 * 逐个试名字，命中即返回。
 *
 * 这里刻意保留顺序 await 而不是 `Promise.all`：绝大多数目录第一个名字就命不中，
 * 并行只会一次性开出一堆必然 ENOENT 的检查 —— 在几十个 PATH 目录的机器上，
 * 那反而比串行更吵。函数内两个名字都无命中时返回 false。
 */
async function fileAnyExists(dir: string, names: readonly string[]): Promise<boolean> {
  for (const name of names) {
    try {
      await access(join(dir, name));
      return true;
    } catch {
      // 这个名字没有 → 试下一个
    }
  }
  return false;
}

/** 该目录里是否「既有 dsh 又有 node」—— dsh 的 shebang 要靠同目录那个 node */
async function dirHasDshAndNode(dir: string): Promise<boolean> {
  // 先查 dsh：绝大多数目录没有，先失败能省掉 node 的两次检查
  if (!(await fileAnyExists(dir, ['dsh']))) return false;
  // Windows 上 node 的可执行名带 .exe
  return fileAnyExists(dir, ['node', 'node.exe']);
}

/** 本次要用的 dsh 可执行文件（与工厂里 binOf 同口径） */
function deepseekBin(): string {
  return process.env.ZH_DSH_BIN?.trim() || 'dsh';
}

/**
 * 自定义探测：默认的 `probeByVersion` 只看退出码，
 * 而 `dsh` 在旧 Node 下**正是退出码 0、零输出** —— 会被误判成「已装可用」，
 * 于是侧栏显示绿灯、真发言时才发现说不了话。这里把「零输出」判成不可用。
 */
async function probeDeepseek(): Promise<ChannelProbe> {
  const raw = await runChild({
    bin: deepseekBin(),
    args: ['--version'],
    timeoutMs: PROBE_TIMEOUT_MS,
    env: await deepseekPathEnv(),
  });
  if (raw.spawnError) {
    return { available: false, error: `找不到 dsh：${raw.spawnError.message}` };
  }
  // 超时意味着「没测出来」，不能当成没装（见 ChannelProbeResult.indeterminate）
  if (raw.timedOut) return { available: false, indeterminate: true, error: 'DeepSeek 探测超时' };
  // 退出码非 0：把它自己的话带出来（旧 Node 下 dsh 的报错就在 stderr）
  if (raw.code !== 0) {
    return {
      available: false,
      error: describeProbeFailure(deepseekBin(), raw.code, raw.stderr, raw.stdout),
    };
  }

  const version = raw.stdout.trim().split('\n')[0] ?? '';
  if (version === '') return { available: false, error: SILENT_EXIT_REASON };
  return { available: true, detail: `DeepSeek Harness ${version}` };
}

/**
 * 把终态行翻译成统一结果。
 *
 * 单独导出供单测直接断言，理由同其它通道的 `to*Result`。
 */
export function toDeepseekResult(
  state: DeepseekState,
  fallbackSessionId: string | null,
): ChannelRunResult {
  const text = deepseekText(state).trim();
  const sessionId = state.sessionId ?? fallbackSessionId;
  const base = { sessionId, costUsd: 0, tokens: state.tokens };

  const reason = state.final?.reason as Record<string, unknown> | undefined;
  if (reason && reason.kind === 'error') {
    const err = reason.error as Record<string, unknown> | undefined;
    const message =
      typeof err?.message === 'string' ? err.message : (state.error ?? 'DeepSeek 返回了错误结果');
    return { ok: false, text, ...base, error: message };
  }

  if (state.final === undefined && state.error !== null) {
    return { ok: false, text, ...base, error: state.error };
  }
  return { ok: true, text, ...base };
}

const baseChannel: AgentChannel = defineAgentChannel<DeepseekState>({
  provider: 'deepseek',
  label: 'DeepSeek',
  envVar: 'ZH_DSH_BIN',
  fallbackBin: 'dsh',
  initState: emptyDeepseekState,
  buildArgs: buildDeepseekArgs,
  // 把「与 dsh 同目录的 node」提到 PATH 最前：否则 shebang 会去用 PATH 里靠前的旧 node，
  // 而 dsh 在旧 node 下是静默退出（退出码 0、零输出），表现为「DeepSeek退出码 0」。
  envFor: async () => deepseekPathEnv(),
  probe: probeDeepseek,
  consumeLine: consumeDeepseekEvent,
  readText: deepseekText,
  read: (s) => ({
    text: deepseekText(s),
    sessionId: s.sessionId,
    costUsd: 0,
    tokens: s.tokens,
    error: s.error,
  }),
  // `final` 行的 reason 才是权威判定；进程退出码为 0 也可能是一次失败
  forceFail: (s) => {
    const reason = s.final?.reason as Record<string, unknown> | undefined;
    if (!reason || reason.kind !== 'error') return null;
    const err = reason.error as Record<string, unknown> | undefined;
    return typeof err?.message === 'string' ? err.message : 'DeepSeek 返回了错误结果';
  },
  authHint: (hay) =>
    looksLikeDeepseekAuthError(hay)
      ? 'DeepSeek Harness 没有可用的模型凭据。请在自己的 dsh profile 里给 provider 配上 ' +
        '`apiKeyEnv`（或本地网关用 `headers.Authorization` 占位凭据），' +
        '再确认 `agent-default-model` 指向该 provider 下存在的模型。'
      : null,
});

/**
 * 对外暴露的通道：在工厂那层之上补一次「死会话重开」。
 *
 * 不塞进 `defineAgentChannel` 的理由：那是七家共用的骨架，
 * 七家里只有 dsh 的 `--session-id` 是「接管已存在会话」语义、会因 id 失效而硬失败。
 * 把这条特例加进公共工厂会让其它通道多一个自己永远不会触发的分支。
 */
export const deepseekChannel: AgentChannel = {
  provider: baseChannel.provider,
  label: baseChannel.label,
  probe: () => baseChannel.probe(),
  // 包装层必须显式转发：工厂的 `binTargets` 挂在内层对象上，
  // 漏转发会让探测缓存对这家退化成「按时钟失效」
  binTargets: baseChannel.binTargets,
  async run(opts: ChannelRunOpts): Promise<ChannelRunResult> {
    const first = await baseChannel.run(opts);
    if (first.ok) return first;

    // 「退出码 0 且零输出」在工厂里只能得到一句没信息量的「DeepSeek 退出码 0」，
    // 而它的真实成因（旧 Node）与「装坏了」看起来一模一样，故换成可操作的说法。
    if (looksLikeDeepseekSilentExit(first.error)) {
      return { ...first, error: SILENT_EXIT_REASON };
    }

    if (opts.sessionId === null) return first;
    if (!looksLikeDeepseekStaleSession(`${first.error ?? ''}\n${first.text}`)) return first;

    // 库里存的会话已被清理：丢掉旧 id 重开一条，否则这一家永远发不出话。
    // 丢 id 后本轮是「新会话」，故会失去上下文 —— 这比彻底失声好，且必须让用户知道。
    const retried = await baseChannel.run({ ...opts, sessionId: null });
    if (retried.ok) return retried;
    return { ...retried, error: `原会话已失效，已自动重开新会话但仍失败：${retried.error ?? ''}` };
  },
};
