/**
 * WorkBuddy 通道（腾讯 CodeBuddy Code CLI）。
 *
 * 实测依据（2026-11-26，CodeBuddy CLI 2.176.0 / WorkBuddy 5.11.3）：
 * - 可执行文件在 App 包内：
 *   `/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy`
 * - 接口与 Claude Code 近乎同构（实测 `--help`）：
 *   `-p` / `--output-format stream-json` / `--session-id` / `--resume` / `--model`
 * - 事件行同样是 `system(init)` / `assistant` / `result`，`session_id` 在 result 行
 * - 未登录时的表现：assistant 行正文为
 *   `Authentication required. Please use /login command to sign in to your account`，
 *   且 result 行 `is_error: true`、`subtype: error_during_execution`
 *
 * ## 本通道最容易踩的坑：必须强制 lite 产物
 *
 * 那个 `bin/codebuddy` 启动脚本按三档加载产物：
 * 完整 TUI(`dist/codebuddy`) → headless(`dist/codebuddy-headless`) → lite(`dist/codebuddy-lite-wb.mjs`)。
 * 但 App 里**只解包了 lite 那一份**，前两份在未解包的 asar 内。
 *
 * 于是裸跑 `-p` 会直接崩：
 * `Error: Cannot find module '../dist/codebuddy'` —— 连认证都到不了。
 * 而设置 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1` 后走 lite 分支，一切正常。
 *
 * 这个开关正是 WorkBuddy 自己起 sidecar 时用的（启动脚本注释写明），
 * 所以不是我们绕路，而是沿用了官方调用方式。
 *
 * ## 与 Cursor 的 `--trust` 是同一类陷阱
 *
 * 都属「静默或崩溃式失效」：CLI 装了、登录了，但调用方式差一个开关就整轮不可用，
 * 而界面只表现为「未给出回应」。故这里把 env 显式注进去而不是依赖用户环境变量。
 */
import {
  canWriteFiles,
  buildPromptStyleArgs,
  defineAgentChannel,
  PROBE_TIMEOUT_MS,
  tryParseJsonObject,
  type ChannelArgsOpts,
  type ChannelRunResult,
} from './types';
import {
  applyParsedLine,
  parseWithTail,
  type ParsedStreamLine,
  type StreamingChannelState,
} from './streaming-protocol';
import { runChild } from '../agent-spawn';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * WorkBuddy CLI 在 App 包内的固定位置。
 *
 * 不放进 PATH 候选：官方没有提供 `codebuddy` 的全局安装入口，
 * 唯一的确定性路径就是 App 内这一处。用户也可以用 `ZH_CODEBUDDY_BIN`
 * 覆盖（例如他们自己 `npm i -g` 过官方 CLI）。
 */
export const CODEBUDDY_APP_BIN =
  '/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy';

/**
 * 独立安装版 CLI 的候选位置（官方 installer 装出来的那份）。
 *
 * ## 为什么优先于 App 包内那份
 *
 * App 包内只有 headless/lite 产物，**没有 TUI**：实测 stdin 是 TTY 时
 * 仍不进交互界面，`/login` 会被当成普通提示词发给模型，然后照旧回
 * 「Authentication required」并退出。也就是说那份 binary 在终端里
 * **无法完成登录**，它的凭据只能由 WorkBuddy 应用经 sidecar socket 注入。
 *
 * 而码盾是独立进程，拿不到那个 socket，所以固定用 App 包内那份 =
 * 永远未登录。独立安装版自带 TUI，用户跑一次 `codebuddy` + `/login`
 * 就能落盘凭据到 `<CODEBUDDY_CONFIG_DIR|~/.codebuddy>/.credentials.json`，
 * 之后的非交互调用直接可用。
 *
 * 因此候选顺序是「能自己登录的优先」，App 包内那份只作兜底
 * （没装独立版时至少探测得到、提示清楚）。
 */
function standaloneBinCandidates(): string[] {
  return [
    join(homedir(), '.local', 'bin', 'codebuddy'),
    '/opt/homebrew/bin/codebuddy',
    '/usr/local/bin/codebuddy',
  ];
}

/**
 * 强制加载已解包的 lite 产物。
 *
 * 不设它就会去 require 未解包的 `dist/codebuddy` 而崩掉（见文件头）。
 */
const LITE_BUNDLE_ENV: Record<string, string> = { CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1' };

/** 构造 WorkBuddy 调用参数（newSessionId 由通道工厂预生成，见 types.ts） */
export function buildWorkBuddyArgs(
  opts: ChannelArgsOpts & { newSessionId: string },
): string[] {
  const args = buildPromptStyleArgs(opts);
  // 讨论档压成只读；写档放开编辑。
  // `--permission-mode plan` 实测被 init 行回显为 `"permissionMode":"plan"`，确认生效。
  args.push(
    '--permission-mode',
    canWriteFiles(opts.permission) ? 'acceptEdits' : 'plan',
  );
  return args;
}

/** 解析单行，返回增量文本、会话 id 或最终结论 */
/** 从 `assistant` 行抽出台词增量（正文混在 content[] 里，thinking 块要跳过） */
function workBuddyDelta(rec: Record<string, unknown>): string | null {
  if (rec.type !== 'assistant') return null;
  const message = rec.message as Record<string, unknown> | undefined;
  const content = message?.content;
  if (!Array.isArray(content)) return null;
  let text = '';
  for (const block of content) {
    const b = block as Record<string, unknown> | undefined;
    // 只取 text：thinking 属内部推理，不属于台词
    if (b?.type === 'text' && typeof b.text === 'string') text += b.text;
  }
  return text;
}

/** `system/init` 行：先接住 session_id，避免 result 行缺失时续聊断掉 */
function workBuddyInitSession(rec: Record<string, unknown>): ParsedStreamLine | null {
  if (rec.type !== 'system' || rec.subtype !== 'init') return null;
  const sid = typeof rec.session_id === 'string' ? rec.session_id : '';
  return sid ? { sessionId: sid } : null;
}

function parseWorkBuddyLine(line: string): ParsedStreamLine | null {
  const rec = tryParseJsonObject(line);
  if (!rec) return null;
  return workBuddyInitSession(rec) ?? parseWithTail(rec, workBuddyDelta);
}

/** 解析中的 WorkBuddy 会话状态（字段与协议公共状态一致，保留别名便于阅读） */
export type WorkBuddyState = StreamingChannelState;

/** 新建解析状态（导出给单测用：直接驱动解析，不必起子进程） */
export function emptyWorkBuddyState(sessionId: string | null = null): WorkBuddyState {
  return { accumulated: '', final: undefined, sessionId };
}

/**
 * 消费一行输出，就地更新状态。
 *
 * 导出理由同 emptyWorkBuddyState：解析是这条通道里最容易出错的部分
 * （正文嵌在 message.content[]、终态行才算结论），单测应当能直接喂行。
 */
export function consumeWorkBuddyLine(line: string, s: WorkBuddyState): void {
  const parsed = parseWorkBuddyLine(line);
  if (parsed) applyParsedLine(s, parsed);
}

/**
 * 把最终结论行翻译成统一结果。
 *
 * 单独导出供单测直接断言，理由同 claude.ts 的 toResult。
 */
export function toWorkBuddyResult(
  final: Record<string, unknown> | undefined,
  accumulated: string,
  fallbackSessionId: string | null,
): ChannelRunResult {
  const text = (typeof final?.result === 'string' ? final.result : accumulated).trim();
  const sessionId = typeof final?.session_id === 'string' ? final.session_id : fallbackSessionId;
  const isError = final?.is_error === true || (final !== undefined && final.subtype !== 'success');

  if (isError) {
    // result.errors[] 里是给人读的原因，优先用它而不是泛泛的「返回了错误」
    const errors = final?.errors;
    const reason = Array.isArray(errors) && typeof errors[0] === 'string' ? errors[0] : null;
    return {
      ok: false,
      text,
      sessionId,
      costUsd: 0,
      error: reason ?? 'AI 返回了错误结果',
    };
  }
  if (text === '') {
    return { ok: false, text, sessionId, costUsd: 0, error: 'AI 通道无输出' };
  }
  return { ok: true, text, sessionId, costUsd: 0 };
}

/** 本次发言的可见正文：终态 result 行优先，其次流式累计（理由同 claudeText） */
function workBuddyText(s: WorkBuddyState): string {
  return typeof s.final?.result === 'string' ? s.final.result : s.accumulated;
}

/**
 * 登录状态自查：CLI 把凭据落在 `<configDir>/.credentials.json`。
 *
 * ## 为什么值得单独查一个文件
 *
 * 未登录的报错文案是「Please use /login command」，但**我们调用的那一份
 * CLI 未必能执行 /login**：App 包里解包的只有 headless/lite 产物，
 * 没有 TUI（实测 stdin 是 TTY 也不进交互界面，`/login` 直接被当成提示词，
 * 然后回一句 Authentication required 就退出）。
 *
 * 于是「让用户在终端跑 codebuddy /login」这条提示可能永远走不通 ——
 * 用户照做，看到的还是同一句未登录。所以这里先查明是哪一份 binary 在跑，
 * 才能给出用户真正能执行的下一步。
 */
async function hasStoredCredential(): Promise<boolean> {
  // 只有「自己带登录态」的独立安装版才会把凭据写在这个位置；
  // App 包内那份的凭据由 sidecar 经 socket 注入，不落盘，故必然读不到。
  const configDir = process.env.CODEBUDDY_CONFIG_DIR?.trim() || join(homedir(), '.codebuddy');
  try {
    const raw = await fsp.readFile(join(configDir, '.credentials.json'), 'utf-8');
    return raw.trim() !== '{}' && raw.trim() !== '';
  } catch {
    return false;
  }
}

/** 未登录时给用户的下一步：按「这份 binary 能不能自己登录」分别给话 */
async function authHintFor(bin: string): Promise<string> {
  // 独立安装版（npm / 官方 installer）自带 TUI，/login 真能走通
  if (bin !== CODEBUDDY_APP_BIN) {
    // 实测 CLI 自动拉起浏览器常失败，只在终端打印
    // 「Browser didn't open? Use the url below to sign in」并把链接塞进剪贴板，
    // 所以要让用户知道去终端里找那条 URL，否则他会以为终端卡住了。
    return (
      'WorkBuddy 需要登录。请在终端运行 `codebuddy`，输入 `/login` 选择站点。' +
      '若浏览器没自动打开，终端里会打印登录链接（已复制到剪贴板），粘贴到浏览器完成授权后即可重试。' +
      '（若只是想让通道跑起来，装上独立版 CLI 即可用免费模型，无需登录。）'
    );
  }
  const hasCred = await hasStoredCredential();
  if (hasCred) {
    // 有凭据却仍报未登录：多半是凭据失效或已过期，登录动作得在 App 侧重做
    return 'WorkBuddy 登录态已失效。请打开 WorkBuddy 应用重新登录后重试。';
  }
  // 实测：同一句提示，App 包内那份必然返回 error_during_execution + 认证错误，
  // 而独立版不登录也能成功作答（免费模型）。所以这里不是「没登录」，
  // 而是「这份二进制根本没有可用凭据通道」—— 换一份才是正解。
  return (
    'WorkBuddy 当前调用的是 App 包内的 CLI，它拿不到可用凭据，必定报认证失败。' +
    '请装上官方独立版 CLI（`codebuddy`，自带免费模型与 /login），' +
    '装好后通道会自动优先使用它；也可用 `ZH_CODEBUDDY_BIN` 指向那份可执行文件。'
  );
}

/** 已挑中的可执行文件（只缓存成功结果：用户可能正在装或正在登录） */
let pinnedBin: string | null = null;
/**
 * 选出这次要用的 `codebuddy`：显式指定 > 能自己登录的独立版 > App 包内兜底。
 *
 * ## 为什么探测与发言必须共用同一个挑选结果
 *
 * 与 Cursor 通道同一类坑：若 probe 走「独立版优先」而 run 仍用 App 包内那份，
 * 界面会显示绿灯（探测到独立版能跑），一发却走另一份 binary 报未登录。
 * 这种「绿灯但跑不起来」比直接红灯难查得多。
 *
 * ## 为什么用同步存在性检查而不是试跑 --version
 *
 * CLI 冷启动要数秒（实测 App 包内那份 `--version` 约 5s），而这里每轮发言
 * 都要挑一次。只判断可执行文件在不在，足以区分「装了独立版」与「没装」；
 * 真跑不起来时 runChild 会给出 spawn 错误，文案同样清楚。
 */
async function pickBin(): Promise<string> {
  const forced = process.env.ZH_CODEBUDDY_BIN?.trim();
  if (forced) return forced;
  if (pinnedBin !== null) return pinnedBin;
  return (await resolveBinCandidates())[0]!;
}

/**
 * 按优先级列出候选并在其中挑第一个存在的；一个都没有时回落到 App 包内那份。
 *
 * 单独导出是为让单测直接断言顺序（不必起子进程，也不必在本机真装两份 CLI）。
 */
export async function resolveBinCandidates(): Promise<string[]> {
  for (const candidate of standaloneBinCandidates()) {
    try {
      await fsp.access(candidate, fsConstants.X_OK);
      pinnedBin = candidate;
      return [candidate, CODEBUDDY_APP_BIN];
    } catch {
      // 这个位置没有 → 试下一个，全都没有才回落到 App 包内那份
      continue;
    }
  }
  // 回落**不写缓存**：这份是「会报 Authentication required」的那份
  // （实测同一条提示，App 包内那份返回 error_during_execution + 认证错误，
  //  独立版返回 subtype:"success"）。若把它记下来，用户之后装好独立版
  //  也仍会一直用这份、一直报未登录 —— 表现就是「装好了、登录了，还是不行」。
  return [CODEBUDDY_APP_BIN];
}

/** 单测用：清掉记住的可执行文件（模块级状态，测试之间必须隔离） */
export function resetWorkBuddyBinCacheForTest(): void {
  pinnedBin = null;
}

/**
 * 探测详情的文案（纯函数，导出供单测直接断言）。
 *
 * 早先这里是「拿 `<configDir>/.credentials.json` 在不在」判登录态，
 * 不在就打上「（未登录）」。实测这个判据是错的：独立版在**完全没有凭据文件**的
 * 情况下，仍能用免费模型（hy4flash-free）正常作答并返回 `subtype:"success"`。
 * 于是本来能用的通道一直挂着「未登录」，把人推去反复登录一个已经能用的东西。
 *
 * 真未登录时 CLI 会明说 `Authentication required`，那条路径由 authHint 负责 ——
 * 那里才是判据，探测阶段不该抢答。
 */
export function probeDetail(stdout: string): string {
  const version = stdout.trim().split('\n')[0];
  return version ? `CodeBuddy ${version}` : 'CodeBuddy CLI';
}

export const workbuddyChannel = defineAgentChannel<WorkBuddyState>({
  provider: 'workbuddy',
  label: 'WorkBuddy',
  envVar: 'ZH_CODEBUDDY_BIN',
  fallbackBin: CODEBUDDY_APP_BIN,
  // 与 probe 共用同一次挑选：否则会出现「显示可用但一发就报未登录」
  resolveBin: pickBin,
  // 指纹候选：独立版优先，App 包内那份永远兜底 —— 必须两个都算，
  // 否则「用户刚装上独立版」时指纹不变（App 包内那份一直在），探测结论就冻住了
  binTargets: async () => {
    const forced = process.env.ZH_CODEBUDDY_BIN?.trim();
    if (forced) return [forced];
    return [...standaloneBinCandidates(), CODEBUDDY_APP_BIN];
  },
  env: LITE_BUNDLE_ENV,
  presetSessionId: true,
  buildArgs: (o) => buildWorkBuddyArgs(o),
  initState: (sessionId) => emptyWorkBuddyState(sessionId),
  consumeLine: consumeWorkBuddyLine,
  readText: (s) => s.accumulated,
  read: (s) => ({
    text: workBuddyText(s),
    sessionId: s.sessionId,
    costUsd: 0,
  }),
  forceFail: (s) => {
    if (s.final === undefined) return null;
    const bad = s.final.is_error === true || s.final.subtype !== 'success';
    if (!bad) return null;
    const errors = s.final.errors;
    const reason = Array.isArray(errors) && typeof errors[0] === 'string' ? errors[0] : null;
    return reason ?? 'AI 返回了错误结果';
  },
  // 未登录时 CLI 的语气是明确的，换成人话，避免用户以为是网络问题。
  // 具体给哪一句取决于「这份 binary 能不能自己执行 /login」，故传 bin 进来。
  authHint: (haystack, bin) =>
    haystack.includes('Authentication required') || haystack.includes('Please use /login')
      ? authHintFor(bin)
      : null,
  probe: async () => {
    // 必须带 lite 开关探测：否则连 `--version` 都会崩在缺产物上（实测裸跑即 MODULE_NOT_FOUND）。
    // 这里用「只作用于本子进程」的 env 而不是临时改 process.env ——
    // 后者在 probeAll() 并发探测时会串到别的通道上。
    const bin = await pickBin();
    const raw = await runChild({
      bin,
      args: ['--version'],
      timeoutMs: PROBE_TIMEOUT_MS,
      env: LITE_BUNDLE_ENV,
    });
    if (raw.spawnError) {
      return { available: false, error: `找不到 WorkBuddy CLI：${raw.spawnError.message}` };
    }
    // 超时 = 没测出来，不是没装：这份 CLI 的 --version 实测 33–43s
    if (raw.timedOut) {
      return { available: false, indeterminate: true, error: 'WorkBuddy 探测超时' };
    }
    return { available: raw.code === 0, detail: probeDetail(raw.stdout) };
  },
});
