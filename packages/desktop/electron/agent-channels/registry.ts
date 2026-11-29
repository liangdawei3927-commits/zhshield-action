/**
 * 通道注册表：按 provider 取通道实现。
 *
 * 加一家厂商只需在这里注册，调度层与 UI 无需改动 —— 这是做适配层的目的。
 */
import { claudeChannel } from './claude';
import { codexChannel } from './codex';
import { cursorChannel } from './cursor';
import { deepseekChannel } from './deepseek';
import { geminiChannel } from './gemini';
import { opencodeChannel } from './opencode';
import { workbuddyChannel } from './workbuddy';
import type { AgentChannel, AgentProvider } from './types';

/** 已支持的通道 */
export const CHANNELS: Record<AgentProvider, AgentChannel> = {
  claude: claudeChannel,
  codex: codexChannel,
  gemini: geminiChannel,
  opencode: opencodeChannel,
  cursor: cursorChannel,
  workbuddy: workbuddyChannel,
  deepseek: deepseekChannel,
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
      return 'gemini -p "hi"';
    case 'opencode':
      return 'opencode run "hi"';
    case 'cursor':
      return 'cursor-agent -p "hi"';
    case 'workbuddy':
      return 'codebuddy -p "hi"';
    case 'deepseek':
      return 'dsh headless "hi"';
    default:
      return null;
  }
}

/** 探测结果的进程内缓存（single-flight + TTL） */
interface ProbeCache {
  at: number;
  promise: Promise<Awaited<ReturnType<typeof probeAll>>>;
}

/**
 * 探测缓存必须**进程级共享**。
 *
 * 与 `@zh/shared` 的工具探测缓存同一口径（见 tool-probe.ts）：渲染层在
 * 「挂载 + 每次窗口获得焦点」都会调一次 `chat:probeChannels`，判定者
 * （`chat-judge.ts`）每轮也要挑一家可用的。七家一次探测在这台机器上
 * 实测要 48 秒 —— 每次焦点都重来一遍的话，用户会看到橙点在探测期间
 * 反复闪，而每一闪都烧掉一次几十秒的子进程启动。
 */
const PROBE_STATE_KEY = Symbol.for('zh.channel-probe.state.v1');

function probeState(): { cache: ProbeCache | null } {
  const g = globalThis as unknown as Record<symbol, { cache: ProbeCache | null }>;
  g[PROBE_STATE_KEY] ??= { cache: null };
  return g[PROBE_STATE_KEY];
}

/**
 * 缓存多久算过期。
 *
 * 短了等于没缓存（一次探测本身就要几十秒，TTL 比探测耗时还短就永远是冷的）；
 * 长了则用户装完 CLI 要等很久才见绿。60 秒覆盖探测本身 + 用户切回窗口的时间，
 * 且与 `chat-judge.ts` 原有的 TTL 一致。
 */
const PROBE_TTL_MS = 60_000;

/**
 * 探测全部通道（带进程内 single-flight + TTL）。
 *
 * **所有生产调用方都该用这个**，而不是裸 `probeAll()`：
 * 裸调一次 = 同时起七个 CLI 进程、耗时几十秒，而结果在几十秒内不会变。
 *
 * single-flight 尤其重要：渲染层挂载时探一次、窗口获得焦点时又探一次，
 * 两次可能重叠 —— 不合并的话第二次会排在第一次后面再起七个进程，
 * 界面上的橙点于是「灭了又亮」。
 */
export function probeAllCached(): Promise<Awaited<ReturnType<typeof probeAll>>> {
  const state = probeState();
  const cached = state.cache;
  if (cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.promise;

  const promise = probeAll().catch((err: unknown) => {
    // 失败不留缓存：下一次要真重试，否则一次抖动会把七家冻住一分钟
    state.cache = null;
    throw err;
  });
  state.cache = { at: Date.now(), promise };
  return promise;
}

/** 单测用：清掉探测缓存（进程级状态，测试之间必须隔离） */
export function resetChannelProbeCacheForTest(): void {
  probeState().cache = null;
}

/** 探测全部通道的可用性（裸探测：每调一次就起七个进程，业务方请用 probeAllCached） */
export async function probeAll(): Promise<
  Array<{
    provider: AgentProvider;
    label: string;
    available: boolean;
    detail?: string;
    error?: string;
    /** 没测出结论（超时等）；界面据此区分「未装」与「没测准」 */
    indeterminate?: boolean;
  }>
> {
  const results = await Promise.all(
    PROVIDER_ORDER.map(async (provider) => {
      const channel = CHANNELS[provider];
      const probe = await channel.probe();
      return {
        provider,
        label: channel.label,
        available: probe.available,
        detail: probe.detail,
        error: probe.error,
        indeterminate: probe.indeterminate,
      };
    }),
  );
  return results;
}
