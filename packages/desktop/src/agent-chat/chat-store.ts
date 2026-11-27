/**
 * 群聊页面的状态容器（14 个 useState + 两个迁移器）。
 *
 * ## 为什么单独成模块
 *
 * `chat-logic.ts` 拆到这一步已经超 400 行（门禁 oversized-file）。而这里装的
 * 全是「声明状态 + 装载/重置」这种机械代码 —— 它把真正的逻辑
 * （IPC 调用顺序、事件迁移、哪些字段要在切话题时清空）淹掉了。
 * 单独成文件后，chat-logic 只剩「谁调什么」，本文件只剩「存什么」。
 *
 * ## 一条容易写错的地方
 *
 * `resetSession` 与 `loadSessionData` 都刻意**清掉流式与思考态**：
 * 那是上一个话题的临时状态，带过来会让新话题里凭空出现一个「正在思考…」，
 * 而用户根本没发过言。
 */
import { useCallback, useRef, useState } from 'react';
import {
  DEFAULT_CHAT_PERMISSION,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
} from './chat-core';
import type { ChannelProbeInfo, SessionSummary, WriteLedgerState } from './chat-contract';
import type { StreamingMap } from './chat-logic';

export interface ChatStore {
  sessions: SessionSummary[];
  setSessions: React.Dispatch<React.SetStateAction<SessionSummary[]>>;
  activeId: string | null;
  /** 当前会话所属群聊组（null = 不属于任何组，或还没开会话） */
  activeGroupId: string | null;
  agents: ChatAgent[];
  setAgents: React.Dispatch<React.SetStateAction<ChatAgent[]>>;
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  streaming: StreamingMap;
  setStreaming: React.Dispatch<React.SetStateAction<StreamingMap>>;
  thinking: { key: string; name: string } | null;
  setThinking: React.Dispatch<React.SetStateAction<{ key: string; name: string } | null>>;
  running: boolean;
  setRunning: React.Dispatch<React.SetStateAction<boolean>>;
  error: string | null;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  /** 本轮改动账本；null = 没有可撤销的轮次（只讨论档 / 没动文件 / 已切走） */
  writeLedger: WriteLedgerState | null;
  setWriteLedger: React.Dispatch<React.SetStateAction<WriteLedgerState | null>>;
  totalCost: number;
  setTotalCost: React.Dispatch<React.SetStateAction<number>>;
  totalTokens: number;
  setTotalTokens: React.Dispatch<React.SetStateAction<number>>;
  serial: boolean;
  setSerial: React.Dispatch<React.SetStateAction<boolean>>;
  /** 权限档位：不落库、不持久化，换话题/重载一律回到 discuss */
  permission: ChatPermission;
  setPermission: React.Dispatch<React.SetStateAction<ChatPermission>>;
  channels: ChannelProbeInfo[];
  setChannels: React.Dispatch<React.SetStateAction<ChannelProbeInfo[]>>;
  loading: boolean;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  activeIdRef: React.MutableRefObject<string | null>;
  /** 回调里要读最新 agents（保存参与者时用），但不能进依赖数组 */
  agentsRef: React.MutableRefObject<ChatAgent[]>;
  resetSession: () => void;
  loadSessionData: LoadSessionData;
}

/**
 * 「装载一个话题」的签名。
 *
 * 单独命名而非两处各写一遍结构化签名：`chat-logic` 的 `useSessionLoad`
 * 要用它作回调类型，`chat-store` 要用它作实现类型 —— 两处若漂移，
 * 表现是「打开话题后群归属丢了」，而编译器在任一侧都不会报错。
 */
export type LoadSessionData = (
  sessionId: string,
  agents: ChatAgent[],
  messages: ChatMessage[],
  groupId: string | null,
) => void;

/** 新建一个空状态容器（拆成独立函数只为让 hook 体量留在阈值内） */
function useStateBundle() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [agents, setAgents] = useState<ChatAgent[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState<StreamingMap>({});
  const [thinking, setThinking] = useState<{ key: string; name: string } | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writeLedger, setWriteLedger] = useState<WriteLedgerState | null>(null);
  const [totalCost, setTotalCost] = useState(0);
  const [totalTokens, setTotalTokens] = useState(0);
  const [serial, setSerial] = useState(false);
  const [permission, setPermission] = useState<ChatPermission>(DEFAULT_CHAT_PERMISSION);
  const [channels, setChannels] = useState<ChannelProbeInfo[]>([]);
  const [loading, setLoading] = useState(true);

  return {
    sessions,
    setSessions,
    activeId,
    setActiveId,
    activeGroupId,
    setActiveGroupId,
    agents,
    setAgents,
    messages,
    setMessages,
    streaming,
    setStreaming,
    thinking,
    setThinking,
    running,
    setRunning,
    error,
    setError,
    writeLedger,
    setWriteLedger,
    totalCost,
    setTotalCost,
    totalTokens,
    setTotalTokens,
    serial,
    setSerial,
    permission,
    setPermission,
    channels,
    setChannels,
    loading,
    setLoading,
  };
}

export function useChatStore(): ChatStore {
  const s = useStateBundle();

  const activeIdRef = useRef<string | null>(null);
  const agentsRef = useRef<ChatAgent[]>([]);
  agentsRef.current = s.agents;

  const resetSession = useCallback(() => {
    s.setActiveId(null);
    s.setActiveGroupId(null);
    s.setMessages([]);
    s.setAgents([]);
    s.setStreaming({});
    s.setThinking(null);
    s.setRunning(false);
    s.setTotalCost(0);
    // 高权限绝不跨话题继承：换群、新建话题都退回只讨论
    s.setPermission(DEFAULT_CHAT_PERMISSION);
  }, [s]);

  const loadSessionData = useCallback(
    (
      sessionId: string,
      nextAgents: ChatAgent[],
      nextMessages: ChatMessage[],
      groupId: string | null,
    ) => {
      s.setActiveId(sessionId);
      s.setActiveGroupId(groupId);
      s.setAgents(nextAgents);
      s.setMessages(nextMessages);
      s.setStreaming({});
      s.setThinking(null);
      s.setRunning(false);
      s.setTotalCost(0);
      // 装载另一个话题时同样退回只讨论：执行授权只针对当前这一轮
      s.setPermission(DEFAULT_CHAT_PERMISSION);
    },
    [s],
  );

  return { ...s, activeIdRef, agentsRef, resetSession, loadSessionData };
}
