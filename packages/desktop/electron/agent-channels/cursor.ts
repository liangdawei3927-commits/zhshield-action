/**
 * Cursor 通道（Cursor Agent CLI）。
 *
 * ## 实测状态：本机未安装，解析器按官方文档实现
 *
 * Cursor 的 CLI 不通过 npm 分发（`npm i -g cursor-agent` 装到的是第三方包，
 * 见《跨厂商多模型群聊-设计与实测》§2.1）。官方安装方式是
 * `curl https://cursor.com/install -fsS | bash`，装出来的可执行文件叫 **`agent`**
 * （放在 `~/.local/bin`），不是 `cursor-agent`。
 *
 * 因此本通道按两个候选名探测，且对 `agent` 这个过于通用的名字加了自证判据
 * —— 否则机器上任何叫 `agent` 的程序都会被误当成 Cursor，用户会看到「可用」
 * 但一发就炸。自证有两条，命中其一即可（见 `probeCandidate`）：
 * 1. `--version` 输出里含 `cursor`；
 * 2. 可执行文件的**真实路径**里含 `cursor`（官方装法是指向
 *    `.../cursor-agent/versions/<v>/cursor-agent` 的符号链接）。
 *
 * 第 2 条是补丁，不是冗余：2026.11.22 起官方 installer 的 `--version`
 * 只输出构建号（实测 `2026.11.22-e9042b2`），不再含 "cursor"，
 * 只认第 1 条会把**官方装法**判成「不是 Cursor」—— 侧边栏永远红灯。
 *
 * ## 调用契约（取自官方文档，非实测）
 *
 * - 非交互：`agent -p --output-format stream-json "<prompt>"`
 * - 续聊：`--resume <session_id>`（`--continue` 是「最近一次」的别名，多群会串台，不用）
 * - 会话 id：`system/init` 行的 `session_id`，以及终态 `result` 行的 `session_id`
 * - 正文：`assistant` 事件的 `message.content[].text`（**一段一条**，不是增量）
 * - 计费：文档未给美元金额与 token，故 costUsd 恒为 0（不编数）
 *
 * ## 两个刻意的取舍
 *
 * 1. **不开 `--stream-partial-output`**。它会额外产生两种「重复刷屏」事件
 *    （工具调用前缓冲刷新、回合结束最终刷新），需要按 `timestamp_ms` /
 *    `model_call_id` 有无来甄别，判据一错就会出现整段台词重复两遍。
 *    不开它时一条 `assistant` 事件就是一段完整正文，按段拼接即可。
 *    代价是流式粒度变粗（一段一句），可接受 —— 相比首 token 20 秒的等待，
 *    这个差别用户感知不到。
 * 2. **`--mode plan`**。print 模式默认会真的改工作区文件（官方文档明说
 *    「Print mode writes to files in your workspace even without --force」）。
 *    讨论环节不能改文件，故强制 plan 模式，与 Gemini / OpenCode 同纪律。
 */
import { promises as fsp } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  canWriteFiles,
  defineAgentChannel,
  PROBE_TIMEOUT_MS,
  tryParseJsonObject,
  type AgentChannel,
  type ChannelArgsOpts,
  type ChannelProbe,
} from './types';
import { probeVersion } from './probe-version';
import { pushModelAndPrompt } from './arg-tail';
import { cursorGatewayChannel } from './cursor-gateway';

/** 解析中的 Cursor 会话状态 */
export interface CursorState {
  sessionId: string | null;
  /** 按出现顺序累积的正文段 */
  segments: string[];
  /** 终态 result 行给的完整正文（有则以它为准，它含工具调用前后的全部段） */
  finalText: string | null;
  error: string | null;
}

export function emptyCursorState(sessionId: string | null = null): CursorState {
  return { sessionId: sessionId, segments: [], finalText: null, error: null };
}

/** 拼出当前可见台词：终态优先，否则用已收到的段 */
export function cursorText(state: CursorState): string {
  if (state.finalText !== null) return state.finalText;
  return state.segments.join('\n\n');
}

/** 从 `message.content[]` 里取所有 text 片段拼起来（content 是数组，可能含非文本块） */
function readContentText(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => {
      const block = c as { type?: unknown; text?: unknown };
      return block?.type === 'text' && typeof block.text === 'string' ? block.text : '';
    })
    .join('');
}

/**
 * 处理一条 NDJSON 事件。
 *
 * 只认四种：
 * - `system` + `subtype: init` → session_id
 * - `assistant` → 正文段
 * - `result` → 终态正文 + session_id（失败时 is_error）
 * - `error` → 失败原因
 *
 * `tool_call` / `user` 等忽略：工具调用不是台词，用户消息是本轮提示词的回显。
 */
export function consumeCursorEvent(line: string, state: CursorState): void {
  const rec = tryParseJsonObject(line);
  if (!rec || typeof rec.type !== 'string') return;

  if (typeof rec.session_id === 'string' && rec.session_id !== '') {
    state.sessionId = rec.session_id;
  }

  if (rec.type === 'assistant') {
    const text = readContentText(rec.message);
    if (text.trim() !== '') state.segments.push(text);
    return;
  }

  if (rec.type === 'result') {
    if (typeof rec.result === 'string' && rec.result.trim() !== '') {
      state.finalText = rec.result;
    }
    if (rec.is_error === true || rec.subtype === 'error') {
      state.error = typeof rec.result === 'string' ? rec.result.slice(0, 200) : 'Cursor 返回错误';
    }
    return;
  }

  if (rec.type === 'error') {
    const msg = typeof rec.message === 'string' ? rec.message : 'Cursor 报错';
    state.error = msg.split('\n')[0] ?? msg;
  }
}

/** 候选可执行文件名：官方装的是 `agent`，部分镜像/旧文档用 `cursor-agent` */
export const CURSOR_BIN_CANDIDATES = ['cursor-agent', 'agent'] as const;

export function resolveCursorBinCandidates(): string[] {
  const fromEnv = process.env.ZH_CURSOR_BIN?.trim();
  return fromEnv ? [fromEnv] : [...CURSOR_BIN_CANDIDATES];
}/**
 * 构造 Cursor 参数。
 *
 * 三处要点（都是「写错不报错、功能静默失效」的类型）：
 *
 * 1. **必须 `-p`**：不带它 CLI 会进交互式 TUI，子进程里表现为挂住直到超时。
 * 2. **必须 `--output-format stream-json`**：`text` 格式只给最后一条消息，
 *    拿不到会话 id 也就无法续聊；`json` 格式不输出增量。
 * 3. **`--mode plan`**：print 模式默认能改工作区文件，讨论环节不该有写权限。
 */
export function buildCursorArgs(opts: ChannelArgsOpts): string[] {
  const args = ['-p', '--output-format', 'stream-json'];
  // print 模式默认就会改工作区文件；讨论档必须显式压成 plan。
  // 写档不传 --mode 即回到可写默认，也不加 --force / --yolo。
  if (!canWriteFiles(opts.permission)) args.push('--mode', 'plan');
  // headless 必须带 `--trust`，否则未信任目录整轮被拦（实测 2026-11-26，
  // CLI 2026.11.22-e9042b2）：进程只吐一段「⚠ Workspace Trust Required」，
  // 没有任何台词，界面上表现为「未给出回应」—— 与 Gemini 未信任工作区同一类坑。
  //
  // 为什么敢直接信任：`cwd` 是用户在界面上主动选中的项目目录，信任它就是用户意图；
  // 且讨论档仍用 `--mode plan` 只读、写档才放开，与 Gemini 的
  // `GEMINI_CLI_TRUST_WORKSPACE=true` 同口径。
  //
  // 为什么不用 `-f` / `--yolo`：那两个与 `--trust` 在帮助里并列，但语义是
  // 「跳过审批 + 全放开工具」，正是本通道刻意不碰的开关（见文件头取舍）。
  // 这里只解决「允许在此目录运行」，权限仍由 `--mode` 收着。
  args.push('--trust');
  if (opts.sessionId) args.push('--resume', opts.sessionId);
  return pushModelAndPrompt(args, opts);
}

/** 识别未登录/未授权（Cursor 未登录时 print 模式会直接失败） */
export function looksLikeCursorAuthError(text: string): boolean {
  return /not (logged in|authenticated)|unauthorized|invalid api key|cursor login|401|403/i.test(
    text,
  );
}

/**
 * 识别「凭据有效、额度用完」。
 *
 * ## 为什么必须单独识别
 *
 * 2026-12-02 实测（CLI 2026.11.22-e9042b2，团队 API Key）：推理请求退出码 1，
 * stdout 只有 `system/init` 与回显，stderr 是一行裸文本
 * `ActionRequiredError: Your team's prepaid balance is used up ...`。
 *
 * 关键陷阱：同一把 Key 的 `--list-models` **能正常返回**（那条走的是另一个
 * 端点），所以探测全绿、侧边栏显示可用，只有真正发言才失败。这类
 * 「绿灯但跑不动」比红灯更难查，必须把原因说准。
 *
 * 也不能并进 `looksLikeCursorAuthError`：认证是「Key 不对 / 没登录」，
 * 额度是「Key 对、账户没钱」—— 前者该去登录取新 Key，后者该去充值或换 Key，
 * 让用户按错的提示去重新登录只会白折腾一轮。
 */
export function looksLikeCursorQuotaError(text: string): boolean {
  return /prepaid balance|used up|buy credits|out of credits|insufficient (credits|balance|quota)|quota exceeded|payment required|402/i.test(
    text,
  );
}

/**
 * 额度不足时给用户的下一步。
 *
 * 分清两种来源，因为「该去哪处理」完全不同：
 * - 注入了 `CURSOR_API_KEY`（团队 Key）：余额扣的是团队额度，要去 Cursor
 *   团队后台充值，或清掉该变量改用个人登录态；
 * - 没注入：扣的是当前登录账号的个人额度。
 *
 * 不写「请充值」了事：用户此刻刚看到红灯，需要知道**具体在哪个控制台**、
 * 以及不花钱的替代路径（换 `ZH_CURSOR_BIN` 或改用其它厂商）。
 */
export function cursorQuotaHint(hasInjectedKey: boolean): string {
  return hasInjectedKey
    ? 'Cursor 凭据有效，但团队额度已用完（Cursor 返回 prepaid balance is used up）。' +
        '当前通过 CURSOR_API_KEY 使用团队 Key。可选：到 Cursor 团队后台充值；' +
        '或清掉 CURSOR_API_KEY 后运行 agent login 改用个人额度；' +
        '本轮也可以先换成其它厂商的 Agent 继续。'
    : 'Cursor 账户额度已用完（Cursor 返回 prepaid balance is used up）。' +
        '请到 Cursor 控制台充值，或运行 agent login 换一个仍有额度的账号。';
}

/**
 * 失败原因 → 给用户的可操作提示；不是可识别的失败时返回 null。
 *
 * 单独导出（而不是留在通道 spec 的闭包里）是为了能单测**判定顺序**：
 * 额度判定必须先于认证判定。报错原文里常同时出现 balance 与
 * authentication 字样，顺序反了就会把「余额为 0」说成「未登录」，
 * 而用户登一次录并不会让团队余额变多 —— 他会原样再问一遍。
 */
export function cursorFailureHint(haystack: string, hasInjectedKey: boolean): string | null {
  if (looksLikeCursorQuotaError(haystack)) return cursorQuotaHint(hasInjectedKey);
  if (looksLikeCursorAuthError(haystack)) return 'Cursor Agent 未登录。请在终端运行 agent login。';
  return null;
}

/**
 * 找到可执行文件的真实路径（解开符号链接）。
 *
 * `agent` 自证身份的第二条判据靠它：官方 installer 装出来的
 * `~/.local/bin/agent` 是指向 `.../cursor-agent/versions/<v>/cursor-agent`
 * 的符号链接，真身路径里就带 `cursor`。拿不到路径时返回 null，
 * 不影响主判据（版本输出）。
 *
 * `bin` 可能是裸名（`agent`，靠 PATH 找）或绝对路径（`ZH_CURSOR_BIN` 指定），
 * 两种都支持 —— 后者在单测里被大量使用。
 *
 * 用异步 `realpath`：主进程禁同步 fs IO（门禁 `no-fs-sync`），
 * 且 `realpath` 在路径不存在时自己抛 ENOENT，正好当存在性检查用，
 * 不必再多一次 `exists` 探询。
 */
export async function resolveExecutableRealPath(bin: string): Promise<string | null> {
  const candidates =
    isAbsolute(bin) || bin.includes('/')
      ? [bin]
      : (process.env.PATH ?? '')
          .split(':')
          .filter(Boolean)
          .map((dir) => join(dir, bin));
  for (const p of candidates) {
    try {
      return await fsp.realpath(p);
    } catch {
      // 这个 PATH 目录里没有 → 试下一个，全部没有才返回 null
      continue;
    }
  }
  return null;
}

/** 试一个候选名能否跑起来 */
async function probeCandidate(bin: string): Promise<ChannelProbe> {
  // 分流交给 `probe-version.ts`：三类失败结论两家通道必须完全一致，
  // 各写一遍就会出现「这家带 stderr、那家不带」的静默差异
  const verdict = await probeVersion(bin, {
    timeoutMs: PROBE_TIMEOUT_MS,
    binMissing: () => `找不到 ${bin}`,
    // 这份 CLI 的 --version 实测 15–22s，超时判「未装」会让已装好的机器随机变红
    timedOut: `${bin} 探测超时`,
  });
  if (verdict.failed) return verdict.failed;

  const out = verdict.raw.stdout.trim();
  // `agent` 这个名字太通用：必须自证是 Cursor，否则任何叫 agent 的程序都会误判可用。
  // 两条判据命中其一即可：版本输出含 cursor（旧版 CLI），或真实路径含 cursor（官方装法）。
  if (bin === 'agent' && !/cursor/i.test(out)) {
    const real = await resolveExecutableRealPath(bin);
    if (real === null || !/cursor/i.test(real)) {
      return {
        available: false,
        error: `找到的 agent 不是 Cursor Agent CLI（版本输出：${out.split('\n')[0] ?? ''}，路径：${real ?? '未知'}）`,
      };
    }
  }
  return { available: true, detail: out.split('\n')[0] };
}

/** 已挑中的可运行名（只缓存成功结果：失败时用户可能正在装，下次要重新试） */
let pinnedCursorBin: string | null = null;

/**
 * 逐个候选名试，返回第一个能跑的。
 *
 * 抽出来不只是去重：**探测与真实发言必须用同一个挑选结果**。
 * 改之前 probe 会遍历 `cursor-agent`→`agent`，但 `run` 里的
 * `resolveBin` 直接取候选数组的**第一个** `cursor-agent` ——
 * 于是「只装了官方 `agent`」的机器上，侧边栏显示可用（probe 试到了 agent），
 * 一发就 `spawn cursor-agent ENOENT`。这类「绿灯但跑不起来」比红灯更难查。
 *
 * 三条关于缓存的取舍：
 * - **发言路径用缓存**：`--version` 不是免费的（走 node 的 CLI 冷启动要数秒），
 *   每轮发言都先探两次会把「首 token 20 秒」再拉长。
 * - **探测路径不缓存**（`refresh`）：侧边栏的绿灯必须反映此刻的真实情况，
 *   用户刚装完 CLI 刷新一下就该变绿。
 * - **失败不缓存**：用户很可能正开着终端装，装完不该要求重启应用。
 */
async function pickCursorBin(opts?: { refresh?: boolean }): Promise<{
  bin: string;
  probe: ChannelProbe;
}> {
  if (!opts?.refresh && pinnedCursorBin !== null) {
    return { bin: pinnedCursorBin, probe: { available: true } };
  }
  // 逐个试：`cursor-agent` 未装而 `agent` 装了是常见情形（官方装法只给 agent）
  let last: ChannelProbe = { available: false, error: '未找到 Cursor Agent CLI' };
  let lastBin = 'cursor-agent';
  // 只要有候选是「没测出来」，整体就不能下「未装」这个结论：
  // 探超时的那一个可能正是装着的那一个，报未装就是错的
  let indeterminate: ChannelProbe | null = null;
  for (const bin of resolveCursorBinCandidates()) {
    const probe = await probeCandidate(bin);
    if (probe.available) {
      pinnedCursorBin = bin;
      return { bin, probe };
    }
    if (probe.indeterminate && indeterminate === null) indeterminate = probe;
    lastBin = bin;
    last = probe;
  }
  pinnedCursorBin = null;
  // 都不可用：仍返回最后一个候选名，让 run 的失败文案指向真实试过的那个
  return { bin: lastBin, probe: indeterminate ?? last };
}

/** 单测用：清掉记住的可执行名（模块级状态，测试之间必须隔离） */
export function resetCursorBinCacheForTest(): void {
  pinnedCursorBin = null;
}

/** 官方 CLI 档（默认）：真正起 Cursor Agent CLI */
const cliCursorChannel: AgentChannel = defineAgentChannel<CursorState>({
  provider: 'cursor',
  label: 'Cursor',
  envVar: 'ZH_CURSOR_BIN',
  fallbackBin: 'cursor-agent',
  // 与 probe 共用同一次挑选：否则会出现「显示可用但一发就找不到命令」
  resolveBin: async () => (await pickCursorBin()).bin,
  // 指纹候选：两个候选名都要算 —— 官方装法只给 `agent`，旧镜像给 `cursor-agent`，
  // 只算第一个会在「只装了 agent」的机器上把已装判成未装
  binTargets: () => resolveCursorBinCandidates(),
  initState: emptyCursorState,
  buildArgs: buildCursorArgs,
  consumeLine: consumeCursorEvent,
  readText: cursorText,
  read: (s) => ({
    text: cursorText(s),
    sessionId: s.sessionId,
    // 文档未给美元与 token：如实记 0，不编数
    error: s.error,
  }),
  // 三种失败要分开说：额度用完（去充值 / 换 Key）、未登录（去登录）、
  // 装坏了（去重装）。混成一个提示会让用户按错误的指引白折腾。
  //
  // 子进程继承主进程环境：有 CURSOR_API_KEY 即说明用的是团队 Key，
  // 文案要指向团队后台而不是个人账号。
  authHint: (hay) => cursorFailureHint(hay, Boolean(process.env.CURSOR_API_KEY?.trim())),
  probe: async () => (await pickCursorBin({ refresh: true })).probe,
});

/**
 * 是否走本机网关档（含义见 cursor-gateway.ts 文件头）。
 *
 * 只认 `ZH_CURSOR_MODE=proxy` 这一个显式值；其余取值（含空、拼错）一律
 * 按官方 CLI —— 网关档是排障/兜底路径，不该因为一个脏环境变量悄悄生效。
 */
export function isCursorGatewayMode(): boolean {
  return process.env.ZH_CURSOR_MODE?.trim().toLowerCase() === 'proxy';
}

/**
 * 对外的 Cursor 通道：**每次调用时**在官方 CLI 与网关档之间选实现。
 *
 * 为什么不在模块加载时选：`~/.zhshield/agent-env.sh` 是主进程 `whenReady`
 * 之后才注入的（见 `electron/agent-env.ts`），而通道对象在 import 阶段就已
 * 创建 —— 那时 `ZH_CURSOR_MODE` 还看不到，选出来的实现会永远停在 CLI 档。
 */
export const cursorChannel: AgentChannel = {
  provider: 'cursor',
  label: 'Cursor',
  run: (opts) => (isCursorGatewayMode() ? cursorGatewayChannel : cliCursorChannel).run(opts),
  probe: () => (isCursorGatewayMode() ? cursorGatewayChannel : cliCursorChannel).probe(),
  binTargets: () =>
    (isCursorGatewayMode() ? cursorGatewayChannel : cliCursorChannel).binTargets?.() ?? [],
};
