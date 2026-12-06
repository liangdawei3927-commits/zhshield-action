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
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CHAT_PERMISSION,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
} from './chat-core';
import type {
  ChannelProbeInfo,
  RoundCapBlock,
  RoundInfo,
  SessionSummary,
  TodoItemView,
  ToolProgressItem,
  WriteLedgerState,
} from './chat-contract';
import type { HandoffProposal } from './chat-handoff';
import type { ProfileProposal } from './chat-profile';
import type { OrderProposal } from './chat-order';
import { DEFAULT_CHAT_SESSION_MODE, type ChatSessionMode } from './chat-session-mode';
import { initialAgentStatus, type AgentStatusMap } from './agent-status';
import { loadChatMode, loadChatPermission, saveChatMode, saveChatPermission } from './chat-prefs';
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
  /**
   * 「已达轮次上限」的可解除状态；null = 没有这件事。
   *
   * 与 `error` 分开的理由见 `RoundCapBlock` 的注释：错误条没有出路，
   * 这条必须带一个「再续 N 轮」的按钮，否则用户只能去新开话题。
   */
  capBlock: RoundCapBlock | null;
  setCapBlock: React.Dispatch<React.SetStateAction<RoundCapBlock | null>>;
  /**
   * 过程提示（能力正常降级）。
   *
   * 与 `error` 分开存放：两者颜色与含义都不同——错误是「坏了，去查」，
   * 提示是「它重开了会话，所以忘了刚才的话」。混成一个字段就没法分开渲染。
   */
  notice: string | null;
  setNotice: React.Dispatch<React.SetStateAction<string | null>>;
  /** 本轮改动账本；null = 没有可撤销的轮次（规划档 / 没动文件 / 已切走） */
  writeLedger: WriteLedgerState | null;
  setWriteLedger: React.Dispatch<React.SetStateAction<WriteLedgerState | null>>;
  /**
   * 轮次指示（第 N/10 轮 + 阶段）。null = 本次会话还没有轮次事件。
   *
   * 自动续跑时用户没有输入，必须有个「它还在自己跑、跑到第几轮」的凭据；
   * 轮次结束（round-done）不清空，留着让用户知道刚才跑到哪。
   */
  roundInfo: RoundInfo | null;
  setRoundInfo: React.Dispatch<React.SetStateAction<RoundInfo | null>>;
  /**
   * 待确认的交接提案；null = 当前没有交接。
   *
   * 它是**暂停点**：自动续跑一旦提出合法交接就停下等用户点确认，
   * 确认后才按目标角色开一轮；忽略则留在本轮成果里，什么都不发生。
   */
  handoff: HandoffProposal | null;
  setHandoff: React.Dispatch<React.SetStateAction<HandoffProposal | null>>;
  /**
   * 待确认的档案提案；null = 当前没有。
   *
   * 不是暂停点：自动续跑继续，用户点确认后才写档案；忽略则只留在会话里。
   */
  profileProposal: ProfileProposal | null;
  setProfileProposal: React.Dispatch<React.SetStateAction<ProfileProposal | null>>;
  /**
   * 参谋拟令（26 号稿 S3）；null = 当前没有。
   *
   * 与档案提案一样不是暂停点：它只是「参谋收敛出一条可以带走的指令」，
   * 界面提供复制与忽略，不发 IPC、不跨群开轮 —— 签发权在用户手里。
   */
  order: OrderProposal | null;
  setOrder: React.Dispatch<React.SetStateAction<OrderProposal | null>>;
  /**
   * 执行者自报的待办清单（按 agentKey 分组、全量覆盖）。
   *
   * 与工具进度不同，它**不跟着轮次清空**：一个任务的清单跨步骤还在，
   * 用户看的就是「这条任务做到哪一项了」。
   */
  todos: Record<string, TodoItemView[]>;
  setTodos: React.Dispatch<React.SetStateAction<Record<string, TodoItemView[]>>>;
  /**
   * 参与者运行状态（13 号稿五态：idle / working / done / stalled / failed）。
   *
   * 与 `streaming` / `thinking` 分开存：那两个是本轮消息的临时渲染态，轮次结束
   * 就清空；状态要在成员条上持续可见 —— `done` 得留到下一轮开始，否则用户
   * 刚看到「跑完了」，成员条立刻变回一片灰，等于把刚发生的事实藏起来。
   */
  agentStatus: AgentStatusMap;
  setAgentStatus: React.Dispatch<React.SetStateAction<AgentStatusMap>>;
  /**
   * 每名参与者的工具调用时间线（执行档的「做了什么」）。
   *
   * 按 agentKey 分组而不是按轮次：用户想看的是「这个执行者干到哪一步了」，
   * 跨轮拼接才是他关心的时间线；按轮次分组会把一条任务切碎成十段。
   */
  toolProgress: Record<string, ToolProgressItem[]>;
  setToolProgress: React.Dispatch<React.SetStateAction<Record<string, ToolProgressItem[]>>>;
  totalCost: number;
  setTotalCost: React.Dispatch<React.SetStateAction<number>>;
  totalTokens: number;
  setTotalTokens: React.Dispatch<React.SetStateAction<number>>;
  /**
   * 会话模式：交流 / 辩论 / 反驳。替代原来的「并发 / 串行」二档开关 ——
   * 调度方式由模式推导（见 `chat-session-mode.ts`），不再单独暴露。
   */
  mode: ChatSessionMode;
  setMode: React.Dispatch<React.SetStateAction<ChatSessionMode>>;
  /** 权限档位：应用级偏好，落 localStorage，换话题沿用 */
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
  const [notice, setNotice] = useState<string | null>(null);
  const [capBlock, setCapBlock] = useState<RoundCapBlock | null>(null);
  const [writeLedger, setWriteLedger] = useState<WriteLedgerState | null>(null);
  const [roundInfo, setRoundInfo] = useState<RoundInfo | null>(null);
  const [handoff, setHandoff] = useState<HandoffProposal | null>(null);
  const [profileProposal, setProfileProposal] = useState<ProfileProposal | null>(null);
  const [order, setOrder] = useState<OrderProposal | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentStatusMap>({});
  const [toolProgress, setToolProgress] = useState<Record<string, ToolProgressItem[]>>({});
  const [todos, setTodos] = useState<Record<string, TodoItemView[]>>({});
  const [totalCost, setTotalCost] = useState(0);
  const [totalTokens, setTotalTokens] = useState(0);
  // 模式 / 权限 / 通道 / 加载态与应用级偏好同组：与话题无关，单独拆出
  const prefs = useChatPreferenceState();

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
    notice,
    setNotice,
    capBlock,
    setCapBlock,
    writeLedger,
    setWriteLedger,
    roundInfo,
    setRoundInfo,
    handoff,
    setHandoff,
    profileProposal,
    setProfileProposal,
    order,
    setOrder,
    agentStatus,
    setAgentStatus,
    toolProgress,
    setToolProgress,
    todos,
    setTodos,
    totalCost,
    setTotalCost,
    totalTokens,
    setTotalTokens,
    ...prefs,
  };
}

/**
 * 应用级偏好与加载态：模式、权限档、通道探测结果、首屏加载。
 *
 * 与话题状态分开的理由不是行数，而是语义：这几项**跨话题沿用**
 * （落 localStorage），而 resetSession / loadSessionData 清的是话题态。
 * 混在一个函数里时，每次加一个话题态字段都要重新读一遍这条边界。
 */
function useChatPreferenceState() {
  const [mode, setMode] = useState<ChatSessionMode>(() =>
    loadChatMode(DEFAULT_CHAT_SESSION_MODE),
  );
  const [permission, setPermission] = useState<ChatPermission>(() =>
    loadChatPermission(DEFAULT_CHAT_PERMISSION),
  );
  const [channels, setChannels] = useState<ChannelProbeInfo[]>([]);
  const [loading, setLoading] = useState(true);
  return { mode, setMode, permission, setPermission, channels, setChannels, loading, setLoading };
}

export function useChatStore(): ChatStore {
  const s = useStateBundle();

  const activeIdRef = useRef<string | null>(null);
  const agentsRef = useRef<ChatAgent[]>([]);
  agentsRef.current = s.agents;

  // 模式与权限档是**应用级偏好**：用户手动选过就记住，换群 / 重开应用都沿用。
  // 首次挂载把读到的值原样写回（幂等），省掉「什么时候该写」的分支判断。
  useEffect(() => {
    saveChatMode(s.mode);
  }, [s.mode]);
  useEffect(() => {
    saveChatPermission(s.permission);
  }, [s.permission]);

  const resetSession = useCallback(() => {
    s.setActiveId(null);
    s.setActiveGroupId(null);
    s.setMessages([]);
    s.setAgents([]);
    s.setStreaming({});
    s.setThinking(null);
    s.setRunning(false);
    s.setTotalCost(0);
    // 轮次指示属于上一个话题：留着会让新话题一打开就显示「第 9/10 轮」
    s.setRoundInfo(null);
    // 交接提案属于上一个话题：留着会让用户确认一个已经不存在的交接
    s.setHandoff(null);
    // 档案提案同样属于上一个话题：留着会让用户确认一条已经不在眼前的提案
    s.setProfileProposal(null);
    // 拟令属于上一个话题：复制去别的群时，会把上一个话题的指令带过去
    s.setOrder(null);
    // 「已达上限」属于上一个话题的额度：留着会让新话题一打开就挂着一颗
    // 「再续 10 轮」的按钮，而它对应的会话已经不在了
    s.setCapBlock(null);
    // 状态属于上一个话题的成员：留着会让新话题一打开就显示别人「已完成」
    s.setAgentStatus({});
    // 工作台同理：上一个话题的时间线留在新话题里，用户会以为它还在干活
    s.setToolProgress({});
    s.setTodos({});
    // 模式与权限档不再随话题回落：它们是用户记忆下来的偏好（见 chat-prefs）。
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
      s.setRoundInfo(null);
      s.setHandoff(null);
      // 档案提案同样属于上一个话题：留着会让用户确认一条已经不在眼前的提案
      s.setProfileProposal(null);
      // 拟令同理：别的话题的指令留在横幅上，用户会把它当成本话题的结论复制走
      s.setOrder(null);
      // 换话题时这条必须清：「已达上限」对应的是**上一个话题**的额度，
      // 留着会让新话题一打开就挂着一颗指向别人的「再续 10 轮」
      s.setCapBlock(null);
      // 按这一话题的成员重建：全员 idle，等事件推着走
      s.setAgentStatus(initialAgentStatus(nextAgents));
      s.setToolProgress({});
      s.setTodos({});
      // 装载另一个话题时同样沿用用户记忆的模式与权限档，不退回默认。
    },
    [s],
  );

  return { ...s, activeIdRef, agentsRef, resetSession, loadSessionData };
}
