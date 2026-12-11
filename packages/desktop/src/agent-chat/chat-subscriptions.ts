/**
 * `useChat` 的两个订阅型副作用：拉通道探测结果、订阅主进程推送。
 *
 * 从 `chat-logic.ts` 抽出，让那个文件回到 400 行门禁之内；两者都是
 * 「挂载即订阅、卸载即退订」的纯接线，与聊天状态机本身无关。
 */
import { useEffect, useRef } from 'react';
import type {
  ChannelProbeInfo,
  ChatEventPayload,
  RoundInfo,
  WriteLedgerState,
} from './chat-contract';
import type { ChatMessage, ChatPermission } from './chat-core';
import type { ChatSessionMode } from './chat-session-mode';
import type { HandoffProposal } from './chat-handoff';
import type { ProfileProposal } from './chat-profile';
import type { OrderProposal } from './chat-order';
import { applyChatEvent, eventViewScope, type EventSink, type ProgressMap, type TodoMap } from './chat-events';
import type { AgentStatusMap } from './agent-status';
import type { DiscussionState } from './discussion-contract';

/** 流式正文表：agentKey → 当前未完成的那段文字（与 chat-logic 的 StreamingMap 同构） */
type StreamingMap = Record<string, string>;

/**
 * 桥的最小形状：订阅事件与探测通道。
 *
 * 这里不 import `chat-logic.ts` 的 `getBridge` —— 那会形成循环依赖
 *（chat-logic 需要本模块的 hook）。改由调用方把桥传进来。
 */
export interface SubscriptionBridge {
  probeChannels?: (payload?: {
    providers?: string[];
    force?: boolean;
  }) => Promise<{ ok: boolean; channels?: readonly ChannelProbeInfo[] }>;
  onEvent: (cb: (raw: unknown) => void) => () => void;
}

export interface ChatSubscriptionDeps {
  /** 取当前可用的桥；返回 null 表示未启用 */
  getBridge: () => SubscriptionBridge | null;
  /**
   * 当前打开的会话 id（ref 保证回调里读到的是切群后的最新值，
   * 而不是订阅建立时闭包里的旧值）。
   */
  activeIdRef: React.MutableRefObject<string | null>;
  setStreaming: React.Dispatch<React.SetStateAction<StreamingMap>>;
  setThinking: React.Dispatch<React.SetStateAction<{ key: string; name: string } | null>>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  /** 讨论三态累积（M1，仍不显示） */
  setDiscussion: (fn: (prev: DiscussionState) => DiscussionState) => void;
  setTotalCost: React.Dispatch<React.SetStateAction<number>>;
  setTotalTokens: React.Dispatch<React.SetStateAction<number>>;
  setRunning: (v: boolean) => void;
  setError: (v: string | null) => void;
  /** 同步主进程自动改过的模式档（辩论升反驳 / 收敛转流水线） */
  setMode?: (m: ChatSessionMode) => void;
  /** 同步主进程自动抬升的权限档（转流水线时抬到自动） */
  setPermission?: (p: ChatPermission) => void;
  /** 过程提示（能力正常降级，与 error 分开渲染） */
  setNotice: (v: string | null) => void;
  /** 本轮改动账本；null 表示没有可撤销的轮次 */
  setWriteLedger: (v: WriteLedgerState | null) => void;
  /** 轮次指示：第 N/10 轮与阶段 */
  setRoundInfo: (v: RoundInfo | null) => void;
  /** 工具调用进度（执行档的「做了什么」时间线） */
  setToolProgress: (fn: (prev: ProgressMap) => ProgressMap) => void;
  /** 待办清单快照（全量覆盖） */
  setTodos: (fn: (prev: TodoMap) => TodoMap) => void;
  /** 待确认的交接提案；null 表示没有 */
  setHandoff: (v: HandoffProposal | null) => void;
  /** 待确认的档案提案；null 表示没有 */
  setProfileProposal: (v: ProfileProposal | null) => void;
  /** 参谋拟令（可带走的执行指令）；null 表示没有 */
  setOrder: (v: OrderProposal | null) => void;
  /** 参与者运行状态（13 号稿五态） */
  setAgentStatus: (fn: (prev: AgentStatusMap) => AgentStatusMap) => void;
  loadSessions: () => Promise<void>;
}

/**
 * 通道探测：挂载时探一次，窗口重新获得焦点时再探一次。
 *
 * 用户装 CLI 的流程是「切到终端装、再切回应用」—— 只探一次的话，
 * 切回来仍看到橙点，会以为装失败了。
 *
 * ## 现在重探为什么便宜了（2026-12-01）
 *
 * 主进程那边已改成**指纹驱动**（`agent-channels/registry.ts`）：先读盘算
 * 可执行文件的 realpath + mtime + size，指纹没变就直接用上次结论，
 * **不起子进程**。所以「窗口每次聚焦都重探」不再是「每次都起七个进程、合计 48 秒」，
 * 而是一串毫秒级的 stat。
 *
 * 这里仍保留一个很短的冷却（3 秒），但理由变了：它防的不再是「探测太贵」，
 * 而是「用户按住 alt-tab 来回切时排起一队 IPC」。原先那个 30 秒冷却等于
 * 把「装完要等半分钟才见绿」写进了界面层 —— 现在已经没有必要。
 *
 * ## `reprobe` 与自动探测的区别
 *
 * `reprobe` 是**用户显式点的动作**（群管理里每家那一行），因此：
 * - 不受冷却约束；
 * - 默认 `force: true`（跳过缓存）—— 用户点它就是因为不信当前结论；
 * - 只探指定的那几家，失败也不清空别家的状态。
 */
const FOCUS_REPROBE_COOLDOWN_MS = 3_000;

/** `reprobe` 的入参：探哪几家、要不要跳过缓存 */
export interface ReprobeOptions {
  providers?: string[];
  force?: boolean;
}

/** 一次探测的返回形状（与桥一致，抽出来免得辅助函数里重复写一遍） */
type ProbeReply = Promise<{ ok: boolean; channels?: readonly ChannelProbeInfo[] }>;

/**
 * 把探测结果并进现有状态。
 *
 * **按 provider 合并而不是整体替换**：按家重探只回那几家的结论，
 * 整体替换会把其余六家从列表里抹掉，界面上一瞬间全变「未探准」。
 *
 * 保持既有顺序（侧边栏的排列不因一次探测而跳位），新增项追加在后。
 */
function mergeProbeResults(
  prev: readonly ChannelProbeInfo[],
  next: readonly ChannelProbeInfo[],
): ChannelProbeInfo[] {
  if (next.length === 0) return [...prev];
  const byProvider = new Map(prev.map((c) => [c.provider, c]));
  for (const c of next) byProvider.set(c.provider, c);
  return [
    ...prev.map((c) => byProvider.get(c.provider) ?? c),
    ...next.filter((c) => !prev.some((p) => p.provider === c.provider)),
  ];
}

/**
 * 绑定探测副作用：挂载即探、聚焦重探、并给出显式 `reprobe`。
 *
 * 从 hook 体里提出来的理由只有一条：`useChannelProbe` 越过 80 行门禁。
 * 拆出的边界是**「什么时候探」与「探完怎么落状态」** —— 后者归 hook，
 * 这里只管定时/事件与在途标记。
 *
 * 返回 cleanup；`setReprobe` 用来把显式重探的实现交给 hook 保存。
 */
function bindProbeEffects(opts: {
  probe: (payload?: { providers?: string[]; force?: boolean }) => ProbeReply;
  merge: (next: readonly ChannelProbeInfo[]) => void;
  setReprobe: (
    fn: (ro?: ReprobeOptions) => Promise<void>,
  ) => void; /** 每次探测（自动 / 手动）成功后回写冷却时钟 */
  markProbed: () => void;
  /** 读冷却起点（毫秒时间戳） */
  probedAt: () => number;
  /** 标记自动探测已开始；已有在途时返回 false（合并掉这一发） */
  beginProbe: () => boolean;
  /** 标记自动探测已结束 */
  endProbe: () => void;
}): () => void {
  const auto = (): void => {
    if (Date.now() - opts.probedAt() < FOCUS_REPROBE_COOLDOWN_MS) return;
    if (!opts.beginProbe()) return;
    opts.markProbed();
    void opts
      .probe()
      .then((r) => {
        if (r.ok && r.channels) opts.merge(r.channels);
      })
      .finally(opts.endProbe);
  };
  // 首次挂载必须探：此时冷却起点为 0，判据自然放行
  auto();

  /**
   * 显式重探：不受冷却、默认跳过缓存、只探指定的那几家。
   *
   * 不复用「自动探测在途」标记：用户点「重新检测」时若恰好有一次自动探测在途，
   * 直接被丢掉会让按钮看起来没反应。两次 IPC 由主进程的串行链合并，
   * 不会排出两个子进程（见 `registry.ts` 的 `probeChannel`）。
   */
  opts.setReprobe(async (ro: ReprobeOptions = {}): Promise<void> => {
    try {
      const r = await opts.probe({ providers: ro.providers, force: ro.force ?? true });
      if (r.ok && r.channels) opts.merge(r.channels);
    } finally {
      opts.markProbed();
    }
  });

  window.addEventListener('focus', auto);
  return () => window.removeEventListener('focus', auto);
}

export function useChannelProbe(
  getBridge: () => SubscriptionBridge | null,
  setChannels: React.Dispatch<React.SetStateAction<ChannelProbeInfo[]>>,
): { reprobe: (opts?: ReprobeOptions) => Promise<void> } {
  // 返回值语义在 hook 外不变：reprobe 用 ref 存一份最新实现，避免回调身份漂移
  const reprobeRef = useRef<(opts?: ReprobeOptions) => Promise<void>>(async () => {});

  useEffect(() => {
    const bridge = getBridge();
    const call = bridge?.probeChannels;
    if (!call) return;

    // 下面四个都是**每次 effect 重建**的局部量：它们只服务于这一次挂载
    let inFlight = false;
    let lastAt = 0;
    let alive = true;

    const cleanup = bindProbeEffects({
      probe: (payload) => call(payload),
      merge: (next) => {
        // 卸载后 IPC 仍可能到达，写 state 会报警告
        if (alive) setChannels((prev) => mergeProbeResults(prev, next));
      },
      setReprobe: (fn) => {
        reprobeRef.current = fn;
      },
      markProbed: () => {
        lastAt = Date.now();
      },
      probedAt: () => lastAt,
      beginProbe: () => {
        if (inFlight) return false;
        inFlight = true;
        return true;
      },
      endProbe: () => {
        inFlight = false;
      },
    });

    return () => {
      alive = false;
      reprobeRef.current = async () => {};
      cleanup();
    };
  }, [getBridge, setChannels]);

  return {
    reprobe: (opts?: ReprobeOptions) => reprobeRef.current(opts),
  };
}

/** 把订阅依赖装配成事件写入器（hook 与回调共用，避免在 effect 里摊开一整张表） */
function sinkOf(deps: ChatSubscriptionDeps): EventSink {
  return {
    setStreaming: deps.setStreaming,
    setThinking: deps.setThinking,
    appendMessage: (m) => deps.setMessages((prev) => [...prev, m]),
    setDiscussion: deps.setDiscussion,
    addCost: (delta) => deps.setTotalCost((c) => c + delta),
    addTokens: (delta) => deps.setTotalTokens((c) => c + delta),
    setRunning: deps.setRunning,
    setError: deps.setError,
    setMode: deps.setMode,
    setPermission: deps.setPermission,
    setNotice: deps.setNotice,
    setWriteLedger: deps.setWriteLedger,
    setRoundInfo: deps.setRoundInfo,
    setToolProgress: deps.setToolProgress,
    setTodos: deps.setTodos,
    setHandoff: deps.setHandoff,
    setProfileProposal: deps.setProfileProposal,
    setOrder: deps.setOrder,
    setAgentStatus: deps.setAgentStatus,
    reloadSessions: () => void deps.loadSessions(),
  };
}

/** 事件订阅：所有进展走推送，不轮询 */
export function useChatEventSubscription(deps: ChatSubscriptionDeps): void {
  const { getBridge, activeIdRef, loadSessions } = deps;
  // 回调里读最新的写入器集合：订阅只在桥 / 会话切换时重挂，
  // 不必因为某个 setter 换了引用就退订重订（那些 setter 本身是稳定的）。
  const depsRef = useRef(deps);
  depsRef.current = deps;

  useEffect(() => {
    const bridge = getBridge();
    if (!bridge) return;

    return bridge.onEvent((raw) => {
      const event = raw as ChatEventPayload;
      // 后台群还在跑：它的发言、费用、轮次都只属于那个会话。
      // 用户现在看的是别的群，写进来就是凭空冒出的「自动发言」（2026-12-05）。
      const scope = eventViewScope(event, activeIdRef.current);
      if (scope === 'refresh-sessions') {
        void loadSessions();
        return;
      }
      if (scope === 'ignore') return;
      applyChatEvent(event, sinkOf(depsRef.current));
    });
  }, [getBridge, activeIdRef, loadSessions]);
}
