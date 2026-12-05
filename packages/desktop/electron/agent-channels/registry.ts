/**
 * 通道注册表：按 provider 取通道实现，并维护**按厂商粒度**的探测缓存。
 *
 * 加一家厂商只需在这里注册，调度层与 UI 无需改动 —— 这是做适配层的目的。
 *
 * ## 探测缓存为什么按厂商分、且由指纹驱动（2026-12-01 重写）
 *
 * 改造前是一把大锁：七家共用一个 60 秒 TTL 的整体缓存。两个后果都是真的：
 *
 * - **装完没反应**：用户切到终端装好 CLI、切回来，最长要等一分钟才见绿。
 *   于是界面加了「窗口获得焦点 30 秒内不重探」的节流 —— 正确性被节流盖住了。
 * - **一次探测 48 秒**：七家的 `--version` 实测合计 48 秒（gemini 单家 36–50s），
 *   每次重探都起七个子进程。
 *
 * 现在改为：**先读盘算指纹（毫秒级、不启进程），只有指纹变了才重新起进程。**
 * 指纹来自 `channel-signature.ts` —— 可执行文件的 realpath + mtime + size。
 * 用户装完 / 升级完，下一次探测就会看到新指纹，立刻变绿；什么都没变时，
 * 焦点重探是一串 stat，零子进程。
 *
 * 三条不能再退的语义：
 *
 * 1. **结论明确的结果永不因时间失效**。指纹没变 ⇒ 同一个二进制 ⇒ 同一个结论，
 *    按 TTL 反复重跑只是白烧子进程。只有「没测准」（超时等）才在 TTL 后重试 ——
 *    那种结论本来就是机器负载的产物，冻住它会让人以为装坏了。
 * 2. **找不到可执行文件时不起进程**。`spawn` 注定 ENOENT，直接给「未装」结论。
 *    Windows 例外：裸名要按 PATHEXT 展开，读盘判定不可靠，仍交给 `--version`。
 * 3. **同一家同时只跑一次探测**。按 provider 串行，避免用户连点几次就排起一队子进程。
 */
import { processGlobalSlot } from '../process-global-slot';
import { claudeChannel } from './claude';
import { codexChannel } from './codex';
import { cursorChannel, isCursorGatewayMode } from './cursor';
import { deepseekChannel } from './deepseek';
import { geminiChannel } from './gemini';
import { glmChannel } from './glm';
import { opencodeChannel } from './opencode';
import { workbuddyChannel } from './workbuddy';
import {
  anyExecutableFound,
  inspectExecutables,
  signatureOf,
  type ExecutableInfo,
} from './channel-signature';import type { AgentChannel, AgentProvider } from './types';

/** 已支持的通道 */
export const CHANNELS: Record<AgentProvider, AgentChannel> = {
  claude: claudeChannel,
  codex: codexChannel,
  gemini: geminiChannel,
  opencode: opencodeChannel,
  cursor: cursorChannel,
  workbuddy: workbuddyChannel,
  deepseek: deepseekChannel,
  glm: glmChannel,
};

/**
 * 全部 provider，按推荐的默认发言顺序排列。
 *
 * 顺序即「默认拉谁进群」的优先级：前三家是经过实测验证的，
 * OpenCode / Cursor 排后面 —— 不是歧视，而是前者只读沙箱与续聊都实测过，
 * 后者一个（Cursor）本机还没装过，让新用户先把稳的用起来。
 * DeepSeek Harness 排在末位：本机刚接入（2026-11-27），
 * 会话续聊与权限档都实测过，但它的模型来自用户自己的 profile 配置，
 * 别人装好后未必先跑通，不宜排进默认群。
 */
export const PROVIDER_ORDER: readonly AgentProvider[] = [
  'claude',
  'codex',
  'gemini',
  'opencode',
  'cursor',
  'workbuddy',
  'deepseek',
  'glm',
];

export function getChannel(provider: string): AgentChannel | null {
  for (const p of PROVIDER_ORDER) {
    if (p === provider) return CHANNELS[p];
  }
  // 未知 provider：可能是用户手填的自定义通道名，调用方据 null 给出「不支持的厂商」
  return null;
}

/** 展示名（未知 provider 原样返回，便于自定义通道扩展） */
export function providerLabel(provider: string): string {
  return getChannel(provider)?.label ?? provider;
}

/**
 * 给用户手动验证某一家用的命令。
 *
 * 这条提示原先在 chat-round 里写死成 claude/codex/gemini 三行，
 * 于是「群里还有 OpenCode / Cursor / WorkBuddy」时，用户照着这三行跑完
 * 全是绿的，却仍然一次都发不出话 —— 提示把人引到了没参与的命令上。
 * 按实际失败的 provider 生成，才能指到该查的那一家。
 */
export function verifyCommand(provider: string): string | null {
  switch (provider) {
    case 'claude':
      return 'claude -p "hi"';
    case 'codex':
      return 'codex exec "hi"';
    case 'gemini':
      return 'gemini-proxy -p "hi"   # 走代理；原版用 gemini -p "hi"';
    case 'glm':
      return 'glm -p "hi"';
    case 'opencode':
      return 'opencode run "hi"';
    case 'cursor':
      // 网关档不起 Cursor CLI，验证要点是「9182 在不在、模型列不列得出来」
      return isCursorGatewayMode()
        ? 'curl -sS http://127.0.0.1:9182/v1/models   # 网关档：确认本地代理可用'
        : 'cursor-agent -p "hi"';
    case 'workbuddy':
      return 'codebuddy -p "hi"';
    case 'deepseek':
      return 'dsh headless "hi"';
    default:
      return null;
  }
}

/** 一条探测结论（界面与主进程共用的最小形状 + 归属信息） */
export interface ChannelProbeEntry {
  provider: AgentProvider;
  label: string;
  available: boolean;
  detail?: string;
  error?: string;
  /** 没测出结论（超时等）；界面据此区分「未装」与「没测准」 */
  indeterminate?: boolean;
}

/**
 * 「没测准」的结论保留多久。
 *
 * 只对 `indeterminate` 生效。结论明确的结果由指纹失效（见文件头 1.），
 * 不再按时钟过期 —— 按时钟过期只会反复白付几十秒的子进程。
 *
 * 60 秒的量级：一份 `--version` 要 36–50 秒的 CLI，机器负载一降就能测准，
 * 一分钟内重试一次足够；再久用户已经去干别的事了。
 */
const INDETERMINATE_TTL_MS = 60_000;

interface ProbeCacheEntry {
  /** 探测开始时这批可执行文件的指纹；`null` 表示该通道不支持指纹（走纯 TTL） */
  signature: string | null;
  at: number;
  promise: Promise<ChannelProbeEntry>;
  /** 结论是否稳定（非 indeterminate）。稳定 ⇒ 指纹不变就一直可用 */
  conclusive: boolean;
}

interface ProbeState {
  /** provider → 最近一次探测 */
  entries: Map<string, ProbeCacheEntry>;
  /** provider → 串行链尾，保证同一家同时只跑一个探测进程 */
  chains: Map<string, Promise<unknown>>;
}

/**
 * 缓存状态必须**进程级共享**。
 *
 * 与 `@zh/shared` 的工具探测缓存同一口径（见 tool-probe.ts）：渲染层在
 * 「挂载 + 每次窗口获得焦点」都会调一次 `chat:probeChannels`，判定者
 * （`chat-judge.ts`）每轮也要挑一家可用的。而 `@zh/*` 是按消费者注入副本的，
 * 模块级 Map 会让每份副本各存一份 —— 进程内合并等于没做。
 */
const PROBE_STATE_KEY = Symbol.for('zh.channel-probe.state.v2');

function probeState(): ProbeState {
  return processGlobalSlot(PROBE_STATE_KEY, () => ({
    entries: new Map<string, ProbeCacheEntry>(),
    chains: new Map<string, Promise<unknown>>(),
  }));
}

/** Windows 上不按「找不到即未装」短路：裸名要按 PATHEXT 展开，读盘判定不可靠 */
const ABSENT_SHORTCUT_OK = process.platform !== 'win32';

/**
 * 算不出指纹的通道，结论保留多久。
 *
 * 指纹是缓存失效的主要依据；某家若给不出候选清单（例如自定义通道），
 * 就只能退回按时钟失效 —— 那种情况下宁可多探一次，也不能让结论永不更新。
 */
const SIGNATURELESS_TTL_MS = 60_000;

/**
 * 探测失败时给「找不到」的结论。
 *
 * 文案要列出**这一次真的找过的候选**：WorkBuddy 有 App 包内与独立版两条路径、
 * Cursor 有两个候选名，只说「未安装」会让用户不知道到底缺哪个。
 */
function absentProbe(label: string, targets: readonly string[]): Omit<ChannelProbeEntry, 'provider' | 'label'> {
  return {
    available: false,
    error: `未找到 ${label} 的可执行文件（找过：${targets.join(' / ')}）`,
  };
}

/** 单个 provider 的一次真实探测（可能起进程），并折成带归属的条目 */
function runProbe(provider: AgentProvider): Promise<ChannelProbeEntry> {
  const channel = CHANNELS[provider];
  return channel.probe().then((probe) => ({
    provider,
    label: channel.label,
    available: probe.available,
    detail: probe.detail,
    error: probe.error,
    indeterminate: probe.indeterminate,
  }));
}

/** 取某个通道的可执行文件指纹；不支持指纹的通道返回 null */
async function signatureOfProvider(provider: AgentProvider): Promise<{
  signature: string | null;
  infos: ExecutableInfo[] | null;
  targets: string[];
}> {
  const channel = CHANNELS[provider];
  if (!channel.binTargets) return { signature: null, infos: null, targets: [] };
  const targets = await channel.binTargets();
  if (targets.length === 0) return { signature: null, infos: null, targets };
  const infos = await inspectExecutables(targets);
  return { signature: signatureOf(infos), infos, targets };
}

/** 缓存条目此刻还能不能用 */
function isFresh(entry: ProbeCacheEntry, signature: string | null): boolean {
  if (entry.signature !== signature) return false;
  // 算不出指纹：没有「二进制变了」的廉价的判据，只能按时钟失效
  if (signature === null) return Date.now() - entry.at < SIGNATURELESS_TTL_MS;
  // 结论稳定 ⇒ 同一个二进制，永远同一个答案；不稳定的才按时钟重试
  if (entry.conclusive) return true;
  return Date.now() - entry.at < INDETERMINATE_TTL_MS;
}

/**
 * 探测一家（带缓存）。
 *
 * `force` 用于界面上的「重新检测」：跳过缓存、也不受指纹影响，
 * 但**仍走同一份串行链** —— 连点几下不该排出几个探测进程。
 */
export function probeChannel(
  provider: AgentProvider,
  opts: { force?: boolean } = {},
): Promise<ChannelProbeEntry> {
  const state = probeState();
  const channel = CHANNELS[provider];
  const prev = state.chains.get(provider) ?? Promise.resolve();

  const task = prev
    .catch(() => undefined) // 上一次失败不该阻断这一次
    .then(async () => {
      const { signature, infos, targets } = await signatureOfProvider(provider);
      const cached = state.entries.get(provider);
      if (!opts.force && cached && isFresh(cached, signature)) return cached.promise;

      const probe =
        ABSENT_SHORTCUT_OK && infos !== null && !anyExecutableFound(infos)
          ? Promise.resolve<ChannelProbeEntry>({
              provider,
              label: channel.label,
              ...absentProbe(channel.label, targets),
            })
          : runProbe(provider);

      const promise = probe.catch(() => {
        // 探测本身抛错（不该发生）也折成一条「没测准」的结论，别让界面空着
        state.entries.delete(provider);
        return {
          provider,
          label: channel.label,
          available: false,
          indeterminate: true,
          error: `${channel.label} 探测失败`,
        };
      });

      // 先登记再 await：并发调用者拿到同一个 promise 身份，底层只跑一次
      state.entries.set(provider, {
        signature,
        at: Date.now(),
        promise,
        conclusive: true, // 先按稳定记账，拿到结论后回填
      });
      const settled = await promise;
      const entry = state.entries.get(provider);
      if (entry && entry.promise === promise) {
        state.entries.set(provider, {
          ...entry,
          conclusive: settled.indeterminate !== true,
        });
      }
      return settled;
    });

  state.chains.set(
    provider,
    task.catch(() => undefined),
  );
  return task;
}

/**
 * 探测全部通道（或指定的一批），**带指纹驱动的缓存**。
 *
 * **所有生产调用方都该用这个**，而不是裸 `probeAll()`：
 * 裸调一次 = 同时起七个 CLI 进程、耗时几十秒，而结果在几十秒内不会变。
 */
export async function probeChannels(
  opts: { providers?: readonly string[]; force?: boolean } = {},
): Promise<ChannelProbeEntry[]> {
  const wanted = opts.providers
    ? PROVIDER_ORDER.filter((p) => opts.providers?.includes(p))
    : [...PROVIDER_ORDER];
  // 全部并发：串行化的边界在「同一家」上（见 probeChannel），跨家并发是安全的
  return Promise.all(wanted.map((p) => probeChannel(p, { force: opts.force })));
}

/** 探测全部通道的可用性（缓存版入口；与改造前签名一致） */
export const probeAllCached = (): Promise<ChannelProbeEntry[]> => probeChannels();

/** 单测用：清掉探测缓存（进程级状态，测试之间必须隔离） */
export function resetChannelProbeCacheForTest(): void {
  const state = probeState();
  state.entries.clear();
  state.chains.clear();
}

/** 探测全部通道的可用性（裸探测：每调一次就起七个进程，业务方请用 probeAllCached） */
export function probeAll(): Promise<ChannelProbeEntry[]> {
  return Promise.all(PROVIDER_ORDER.map((provider) => runProbe(provider)));
}

/** 供调用方做一次「不启进程」的纯读盘探问（测试与诊断用） */
export async function probeSignatures(
  providers: readonly AgentProvider[] = PROVIDER_ORDER,
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const p of providers) out[p] = (await signatureOfProvider(p)).signature;
  return out;
}
