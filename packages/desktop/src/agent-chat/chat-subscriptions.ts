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
import { applyChatEvent, type ProgressMap, type TodoMap } from './chat-events';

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
  loadSessions: () => Promise<void>;
}

/**
 * 通道探测：挂载时探一次，窗口重新获得焦点时再探一次。
 *
 * 用户装 CLI 的流程是「切到终端装、再切回应用」—— 只探一次的话，
 * 切回来仍看到橙点，会以为装失败了。重探代价是几家各跑一次
 * `--version`（十几毫秒 ×5），可以接受。
 */
export function useChannelProbe(
  getBridge: () => SubscriptionBridge | null,
  setChannels: React.Dispatch<React.SetStateAction<ChannelProbeInfo[]>>,
): void {
  useEffect(() => {
    const bridge = getBridge();
    if (!bridge?.probeChannels) return;

    const probe = (): void => {
      void bridge.probeChannels?.().then((r) => {
        if (r.ok && r.channels) setChannels([...r.channels]);
      });
    };
    probe();

    window.addEventListener('focus', probe);
    return () => window.removeEventListener('focus', probe);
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
  ]);
}
