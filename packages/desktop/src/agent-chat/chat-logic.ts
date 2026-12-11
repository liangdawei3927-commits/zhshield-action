/**
 * 群聊页面的状态与副作用。
 *
 * 拆成四层，各管一件事：
 * - `chat-core.ts`   纯逻辑（谁说话、提示词、@ 解析）
 * - `chat-events.ts` 事件 → 状态迁移
 * - `chat-store.ts`  状态容器（14 个 useState + 装载/重置）
 * - 本文件           IPC 调用与副作用的接线
 *
 * 三者分开后每个文件都可独立测试：纯逻辑用例不需要 React，
 * 事件迁移用例不需要真 IPC，hook 只负责把两者接起来。
 */
import { useCallback, useEffect } from 'react';
import { demoteStalled, type AgentStatusMap } from './agent-status';
import { useChatActions } from './chat-actions';
import { getBridge, getGroupsBridge } from './chat-bridge-types';

// 保持对外入口不变：既有调用方（chat-groups-logic 等）仍从本文件取群聊桥
export { getGroupsBridge };
import { useChannelProbe, useChatEventSubscription } from './chat-subscriptions';
import type { BuiltinAgentTemplate, SessionSummary } from './chat-contract';
import { useChatStore, type ChatStore, type LoadSessionData } from './chat-store';

/** 正在流式输出的临时内容：按 agentKey 索引 */
export type StreamingMap = Record<string, string>;

/**
 * 会话的读取（列表 + 打开）。
 *
 * 与下面的写操作（新建 / 删除）分开：读是纯拉取，写还要管
 * 「当前选中项是否失效」「列表要不要刷新」这些额外状态。
 * 混在一个闭包里时它到过 87 行（门禁阈值 80）。
 */
function useSessionLoad(opts: {
  projectPath: string;
  setSessions: (v: SessionSummary[] | ((prev: SessionSummary[]) => SessionSummary[])) => void;
  setError: (v: string | null) => void;
  setLoading: (v: boolean) => void;
  activeIdRef: React.MutableRefObject<string | null>;
  loadSessionData: LoadSessionData;
}) {
  const { projectPath, setSessions, setError, setLoading, activeIdRef, loadSessionData } = opts;

  const loadSessions = useCallback(async () => {
    const bridge = getBridge();
    if (!bridge) {
      setError('当前版本未启用群聊接口，请重启应用。');
      return;
    }
    const res = await bridge.listSessions(projectPath || null);
    if (res.ok) setSessions(res.sessions);
  }, [projectPath, setSessions, setError]);

  const openSession = useCallback(
    async (sessionId: string) => {
      const bridge = getBridge();
      if (!bridge) return;
      setLoading(true);
      setError(null);
      const res = await bridge.getSession(sessionId);
      if (!res.ok) {
        setError(res.error ?? '读取会话失败');
        setLoading(false);
        return;
      }
      activeIdRef.current = sessionId;
      // 会话所属组要传下去：界面据此知道「这条会话属于哪个群」
      // （一个群一个会话，群 ↔ 会话的对齐就靠这个字段）
      loadSessionData(
        sessionId,
        res.agents ?? [],
        res.messages ?? [],
        res.session?.group_id ?? null,
      );
      setLoading(false);
    },
    [setError, setLoading, activeIdRef, loadSessionData],
  );

  return { loadSessions, openSession };
}

/** 会话的写操作（新建 / 删除） */
function useSessionMutate(opts: {
  projectPath: string;
  setError: (v: string | null) => void;
  activeIdRef: React.MutableRefObject<string | null>;
  resetSession: () => void;
  loadSessions: () => Promise<void>;
  openSession: (id: string) => Promise<void>;
}) {
  const { projectPath, setError, activeIdRef, resetSession, loadSessions, openSession } = opts;

  const createSession = useCallback(
    async (groupId?: string | null) => {
      const bridge = getBridge();
      if (!bridge) return;
      setError(null);
      const res = await bridge.createSession({
        projectPath: projectPath || null,
        groupId: groupId ?? null,
      });
      if (!res.ok || !res.session) {
        setError(res.error ?? '新建会话失败');
        return;
      }
      await loadSessions();
      await openSession(res.session.id);
    },
    [projectPath, loadSessions, openSession, setError],
  );

  const removeSession = useCallback(
    async (sessionId: string) => {
      const bridge = getBridge();
      if (!bridge) return;
      await bridge.deleteSession(sessionId);
      if (activeIdRef.current === sessionId) {
        activeIdRef.current = null;
        resetSession();
      }
      await loadSessions();
    },
    [loadSessions, activeIdRef, resetSession],
  );

  /**
   * 只清渲染层的「当前会话」，**不**发删除请求。
   *
   * 用于「库里已经没有了」的场景：删群时数据库会连带删掉组内会话
   * （`deleteChatGroup` → `deleteChatSessionsByIds`），渲染层却还握着
   * 那份会话 id 与消息数组。不清的话界面会出现「群聊（0）」+ 一屏上一段
   * 聊天记录 —— 用户看到的就是「群删了，聊天记录还在」。
   *
   * 用 `resetSession` 而不是 `bridge.deleteSession`：后者会对一个已不存在的
   * 会话再删一次，既多余，也会在失败时把错误横幅挂在页面上。
   */
  const clearSession = useCallback(() => {
    if (activeIdRef.current === null) return;
    activeIdRef.current = null;
    resetSession();
    void loadSessions();
  }, [activeIdRef, resetSession, loadSessions]);

  return { createSession, removeSession, clearSession };
}

/**
 * 停滞看门狗：每 2 秒把「卡住太久的 working」降成 stalled（13 号稿 2.3）。
 *
 * ## 为什么判定在纯函数里，这里只负责滴答
 *
 * 「多久算停滞」是可回归的产品判据（`AGENT_STALL_MS`），必须能单测；
 * 定时器本身没什么可测的，它只负责把当前时刻喂进去。
 *
 * ## 为什么 interval 而不是 setTimeout 链
 *
 * `demoteStalled` 在没有变化时返回原对象，React 不会因为一次空转重渲染 ——
 * 代价只是一次每秒的比较。用 setTimeout 链反而要额外管「有新事件后重新计时」，
 * 而那条逻辑正是 `at` 时间戳已经表达的：每次 agent-start / agent-delta 都会刷新它。
 */
function useStallWatchdog(
  setAgentStatus: React.Dispatch<React.SetStateAction<AgentStatusMap>>,
): void {
  useEffect(() => {
    const timer = setInterval(() => {
      setAgentStatus((prev) => demoteStalled(prev, Date.now()));
    }, 2_000);
    return () => clearInterval(timer);
  }, [setAgentStatus]);
}

/** 三个订阅型副作用：拉列表 / 探测通道 / 事件推送 */
function useChatEffects(
  store: ChatStore,
  loadSessions: () => Promise<void>,
): ReturnType<typeof useChannelProbe> {
  const {
    setLoading,
    setChannels,
    setDiscussion,
    setStreaming,
    setThinking,
    setMessages,
    setTotalCost,
    setTotalTokens,
    setRunning,
    setError,
    setMode,
    setPermission,
    setNotice,
    setWriteLedger,
    setRoundInfo,
    setToolProgress,
    setTodos,
    setHandoff,
    setProfileProposal,
    setOrder,
    setAgentStatus,
  } = store;

  useEffect(() => {
    void loadSessions().finally(() => setLoading(false));
  }, [loadSessions, setLoading]);

  useStallWatchdog(setAgentStatus);

  // 通道探测与事件订阅（见 chat-subscriptions.ts）
  // getBridge 是模块级函数、引用恒定，传下去不会触发 effect 重跑
  const probe = useChannelProbe(getBridge, setChannels);
  useChatEventSubscription({
    getBridge,
    activeIdRef: store.activeIdRef,
    setDiscussion,
    setStreaming,
    setThinking,
    setMessages,
    setTotalCost,
    setTotalTokens,
    setRunning,
    setError,
    setMode,
    setPermission,
    setNotice,
    setWriteLedger,
    setRoundInfo,
    setToolProgress,
    setTodos,
    setHandoff,
    setProfileProposal,
    setOrder,
    setAgentStatus,
    loadSessions,
  });

  return probe;
}

/** `reprobe` 的入参：探哪几家、要不要跳过缓存（界面「重新检测」用） */
export type { ReprobeOptions } from './chat-subscriptions';

/**
 * 从 store 里挑出「给界面看的那一份」。
 *
 * 抽出来只为行数（`useChat` 越过 80 行门禁），但也顺带划清一件事：
 * 这个 hook 的返回值有两类 —— **状态**（store 里的）与**动作**（本文件接的 IPC）。
 * 状态那份照抄字段，动作那份要负责失效清理与列表刷新。
 */
function pickChatView(store: ChatStore) {
  return {
    sessions: store.sessions,
    activeId: store.activeId,
    activeGroupId: store.activeGroupId,
    agents: store.agents,
    messages: store.messages,
    discussion: store.discussion,
    streaming: store.streaming,
    thinking: store.thinking,
    running: store.running,
    error: store.error,
    notice: store.notice,
    setNotice: store.setNotice,
    writeLedger: store.writeLedger,
    roundInfo: store.roundInfo,
    handoff: store.handoff,
    setHandoff: store.setHandoff,
    profileProposal: store.profileProposal,
    setProfileProposal: store.setProfileProposal,
    // 参谋拟令：横幅只读展示 + 复制，不接任何 IPC
    order: store.order,
    setOrder: store.setOrder,
    agentStatus: store.agentStatus,
    toolProgress: store.toolProgress,
    todos: store.todos,
    totalCost: store.totalCost,
    totalTokens: store.totalTokens,
    loading: store.loading,
    mode: store.mode,
    channels: store.channels,
    permission: store.permission,
    setMode: store.setMode,
    setPermission: store.setPermission,
    setError: store.setError,
  };
}

/**
 * 所有动作的装配（从 useChat 拆出：它把那个 hook 推过 80 行门禁）。
 *
 * 状态与动作分开装配，`useChat` 只剩「把两份拼起来」这一件事。
 */
function useChatActionBindings(store: ChatStore, projectPath: string) {
  const {
    activeIdRef,
    agentsRef,
    mode,
    permission,
    setMessages,
    setAgents,
    setRunning,
    setThinking,
    setStreaming,
    setError,
    setWriteLedger,
    setToolProgress,
    setTodos,
    setHandoff,
    setProfileProposal,
    setOrder,
    setNotice,
    setAgentStatus,
  } = store;

  return useChatActions({
    projectPath,
    mode,
    permission,
    activeIdRef,
    agentsRef,
    setMessages,
    setAgents,
    setRunning,
    setThinking,
    setStreaming,
    setError,
    setWriteLedger,
    setToolProgress,
    setTodos,
    setHandoff,
    setProfileProposal,
    setOrder,
    setNotice,
    setAgentStatus,
  });
}

export function useChat(projectPath: string) {
  const store = useChatStore();
  const { setSessions, setError, setLoading, activeIdRef, resetSession, loadSessionData } = store;

  const { loadSessions, openSession } = useSessionLoad({
    projectPath,
    setSessions,
    setError,
    setLoading,
    activeIdRef,
    loadSessionData,
  });

  const { createSession, removeSession, clearSession } = useSessionMutate({
    projectPath,
    setError,
    activeIdRef,
    resetSession,
    loadSessions,
    openSession,
  });

  const actions = useChatActionBindings(store, projectPath);

  // 探测动作（reprobe）要在返回值里带出去：界面「重新检测」靠它
  const probe = useChatEffects(store, loadSessions);

  return {
    ...pickChatView(store),
    loadSessions,
    openSession,
    createSession,
    removeSession,
    clearSession,
    reprobeChannels: probe.reprobe,
    ...actions,
  };
}

/** 内置角色模板读取（「添加角色」时预填） */
export async function loadBuiltinTemplates(): Promise<BuiltinAgentTemplate[]> {
  const bridge = getBridge();
  if (!bridge) return [];
  return bridge.builtinAgents();
}
