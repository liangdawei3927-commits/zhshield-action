/**
 * `useChat` 的两个订阅型副作用：拉通道探测结果、订阅主进程推送。
 *
 * 从 `chat-logic.ts` 抽出，让那个文件回到 400 行门禁之内；两者都是
 * 「挂载即订阅、卸载即退订」的纯接线，与聊天状态机本身无关。
 */
import { useEffect } from 'react';
import type {
  ChannelProbeInfo,
  ChatEventPayload,
  RoundInfo,
  WriteLedgerState,
} from './chat-contract';
import type { ChatMessage } from './chat-core';
import type { HandoffProposal } from './chat-handoff';
import { applyChatEvent, type ProgressMap, type TodoMap } from './chat-events';
import type { AgentStatusMap } from './agent-status';

/** 流式正文表：agentKey → 当前未完成的那段文字（与 chat-logic 的 StreamingMap 同构） */
type StreamingMap = Record<string, string>;

/**
 * 桥的最小形状：订阅事件与探测通道。
 *
 * 这里不 import `chat-logic.ts` 的 `getBridge` —— 那会形成循环依赖
 *（chat-logic 需要本模块的 hook）。改由调用方把桥传进来。
 */
export interface SubscriptionBridge {
  probeChannels?: () => Promise<{ ok: boolean; channels?: readonly ChannelProbeInfo[] }>;
  onEvent: (cb: (raw: unknown) => void) => () => void;
}

export interface ChatSubscriptionDeps {
  /** 取当前可用的桥；返回 null 表示未启用 */
  getBridge: () => SubscriptionBridge | null;
  setStreaming: React.Dispatch<React.SetStateAction<StreamingMap>>;
  setThinking: React.Dispatch<React.SetStateAction<{ key: string; name: string } | null>>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setTotalCost: React.Dispatch<React.SetStateAction<number>>;
  setTotalTokens: React.Dispatch<React.SetStateAction<number>>;
  setRunning: (v: boolean) => void;
  setError: (v: string | null) => void;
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
 * ## 为什么原注释里那句「十几毫秒 ×5」是错的
 *
 * 实测（2026-06-16，本机）：这一批 CLI 的 `--version` 从 0.9s 到 49.6s 不等，
 * 七家并发一次要 48 秒。原来的注释按「十几毫秒」估代价，于是这里毫无节流地
 * 每焦点一次就起七个进程；主进程那边当时也没有缓存（现已加 `probeAllCached`）。
 * 叠加起来的表现就是侧边栏橙点反复闪 —— 用户看到的就是「一会儿未装、
 * 一会儿正常」。
 *
 * 现在两道闸各管一头：
 * - 主进程 `probeAllCached`：60s TTL + single-flight，重复调用不重复起进程；
 * - 这里：探测在途时不重复发起，避免用户连点几次窗口就排起一队 IPC。
 *
 * 窗口获得焦点 30 秒内不重探：切窗口是高频动作，而探测结论在几十秒内不会变。
 */
const FOCUS_REPROBE_COOLDOWN_MS = 30_000;

export function useChannelProbe(
  getBridge: () => SubscriptionBridge | null,
  setChannels: React.Dispatch<React.SetStateAction<ChannelProbeInfo[]>>,
): void {
  useEffect(() => {
    const bridge = getBridge();
    if (!bridge?.probeChannels) return;

    // 探测在途标记：焦点事件可能在一次探测完成前连发多次
    let inFlight = false;
    let lastAt = 0;
    // effect 已卸载后回调仍可能到达（IPC 不随组件销毁取消），写 state 会报警告
    let alive = true;

    const probe = (): void => {
      if (inFlight) return;
      const now = Date.now();
      if (now - lastAt < FOCUS_REPROBE_COOLDOWN_MS) return;
      lastAt = now;
      inFlight = true;
      void bridge
        .probeChannels?.()
        .then((r) => {
          if (alive && r.ok && r.channels) setChannels([...r.channels]);
        })
        .finally(() => {
          inFlight = false;
        });
    };
    // 首次挂载必须探：此时 lastAt 为 0，冷却判据自然放行
    probe();

    window.addEventListener('focus', probe);
    return () => {
      alive = false;
      window.removeEventListener('focus', probe);
    };
  }, [getBridge, setChannels]);
}

/** 事件订阅：所有进展走推送，不轮询 */
export function useChatEventSubscription(deps: ChatSubscriptionDeps): void {
  const {
    getBridge,
    setStreaming,
    setThinking,
    setMessages,
    setTotalCost,
    setTotalTokens,
    setRunning,
    setError,
    setWriteLedger,
    setRoundInfo,
    setToolProgress,
    setTodos,
    setHandoff,
    setAgentStatus,
    loadSessions,
  } = deps;

  useEffect(() => {
    const bridge = getBridge();
    if (!bridge) return;

    return bridge.onEvent((raw) => {
      applyChatEvent(raw as ChatEventPayload, {
        setStreaming,
        setThinking,
        appendMessage: (m) => setMessages((prev) => [...prev, m]),
        addCost: (delta) => setTotalCost((c) => c + delta),
        addTokens: (delta) => setTotalTokens((c) => c + delta),
        setRunning,
        setError,
        setWriteLedger,
        setRoundInfo,
        setToolProgress,
        setTodos,
        setHandoff,
        setAgentStatus,
        reloadSessions: () => void loadSessions(),
      });
    });
  }, [
    getBridge,
    loadSessions,
    setStreaming,
    setThinking,
    setMessages,
    setTotalCost,
    setTotalTokens,
    setRunning,
    setError,
    setWriteLedger,
    setRoundInfo,
    setAgentStatus,
  ]);
}
