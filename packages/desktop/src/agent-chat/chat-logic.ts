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
import type { ChatAgent, ChatMessage, ChatPermission } from './chat-core';
import { upsertAgentList } from './chat-events';
import { getBridge, getGroupsBridge, type ChatBridge } from './chat-bridge-types';

// 保持对外入口不变：既有调用方（chat-groups-logic 等）仍从本文件取群聊桥
export { getGroupsBridge };
import { useChannelProbe, useChatEventSubscription } from './chat-subscriptions';
import type {
  BuiltinAgentTemplate,
  ChannelProbeInfo,
  ChatEventPayload,
  ChatGroupSummary,
  GroupMember,
  RemoveAgentPayload,
  SendPayload,
  SessionSummary,
  UndoRoundReply,
  UpsertAgentPayload,
  WriteLedgerState,
} from './chat-contract';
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
 * 取「当前可用的 bridge 与话题 id」。
 *
 * 四个动作（发送 / 停止 / 保存参与者 / 移除参与者）都以这一段开场，
 * 抽出来的同时把「拿不到就当无事发生」这条语义固定在一处。
 */
function currentSession(ctx: {
  activeIdRef: React.MutableRefObject<string | null>;
}): { bridge: NonNullable<ReturnType<typeof getBridge>>; sessionId: string } | null {
  const bridge = getBridge();
  const sessionId = ctx.activeIdRef.current;
  if (!bridge || !sessionId) return null;
  return { bridge, sessionId };
}

/** `useChatActions` 的入参（显式声明，避免辅助函数引用后定义的函数） */
interface ChatActionsOpts {
  projectPath: string;
  serial: boolean;
  permission: ChatPermission;
  activeIdRef: React.MutableRefObject<string | null>;
  agentsRef: React.MutableRefObject<ChatAgent[]>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setAgents: React.Dispatch<React.SetStateAction<ChatAgent[]>>;
  setRunning: (v: boolean) => void;
  setThinking: (v: { key: string; name: string } | null) => void;
  setStreaming: (v: StreamingMap) => void;
  setError: (v: string | null) => void;
  /** 撤销成功后清掉「可撤销」提示；null 表示当前没有待撤销的轮次 */
  setWriteLedger: (v: WriteLedgerState | null) => void;
}

/** 保存（新增或更新）一名参与者 */
async function persistAgent(
  opts: ChatActionsOpts,
  refs: {
    activeIdRef: React.MutableRefObject<string | null>;
    agentsRef: React.MutableRefObject<ChatAgent[]>;
  },
  agent: ChatAgent,
): Promise<boolean> {
  const live = currentSession(refs);
  if (!live) return false;

  const res = await live.bridge.upsertAgent({
    sessionId: live.sessionId,
    agentKey: agent.key,
    provider: agent.provider,
    model: agent.model ?? null,
    name: agent.name,
    duty: agent.duty,
    systemPrompt: agent.systemPrompt,
    sortOrder: refs.agentsRef.current.findIndex((a) => a.key === agent.key),
  });
  if (!res.ok) {
    opts.setError(res.error ?? '保存参与者失败');
    return false;
  }
  opts.setAgents((prev) => upsertAgentList(prev, agent));
  return true;
}

/**
 * 移除当前话题里的参与者。只删会话侧这一行；组配置由页面层用
 * `groups.removeMember` 同步删，两者合成一个不可分的动作。
 * 失败时不改本地状态，避免「界面上人没了、库里还在」。
 */
async function persistRemoveAgent(
  opts: ChatActionsOpts,
  refs: { activeIdRef: React.MutableRefObject<string | null> },
  agentKey: string,
): Promise<boolean> {
  const live = currentSession(refs);
  if (!live) return false;
  const res = await live.bridge.removeAgent({ sessionId: live.sessionId, agentKey });
  if (!res.ok) {
    opts.setError(res.error ?? '移除参与者失败');
    return false;
  }
  opts.setAgents((prev) => prev.filter((a) => a.key !== agentKey));
  return true;
}

/** 发言与角色保存（从 useChat 拆出，压缩 hook 体量） */
/**
 * 把撤销结果落到界面上。
 *
 * ## 为什么只有「全部退回」才清掉提示
 *
 * 部分成功时（某个文件在轮后被外部改过，或备份已缺失）如果把提示清掉，
 * 界面就变成「什么都没发生」，而用户去 `git status` 仍会看到残留 ——
 * 那正是本仓反复拒绝的假开关。所以只有 `skipped` 为空才清，否则用
 * 横幅逐条说明哪几个没退成、为什么。
 */
function applyUndoResult(opts: ChatActionsOpts, res: UndoRoundReply): void {
  const done = res.restored.length + res.removed.length;
  if (done === 0) {
    opts.setError(res.error ?? '撤销未成功：没有任何文件被退回');
    return;
  }
  if (res.skipped.length > 0) {
    opts.setError(
      `已退回 ${done} 个文件，但以下未能退回：${formatSkipped(res.skipped)}。请手动核对。`,
    );
    return;
  }
  // 全退回：清掉提示与横幅，界面回到「没有待撤销改动」
  opts.setWriteLedger(null);
  opts.setError(null);
}

/** 未退成的文件清单；最多列 5 个，其余折成计数（横幅只有一行，列全了反而看不清） */
function formatSkipped(skipped: UndoRoundReply['skipped']): string {
  const rows = skipped
    .slice(0, 5)
    .map((s) => `${s.path}（${s.reason}）`)
    .join('、');
  return skipped.length > 5 ? `${rows} 等 ${skipped.length} 个` : rows;
}

function useChatActions(opts: ChatActionsOpts) {
  const { projectPath, serial, permission, activeIdRef, agentsRef } = opts;

  const send = useCallback(
    async (text: string, mention: string[]) => {
      const bridge = getBridge();
      const sessionId = activeIdRef.current;
      if (!bridge || !sessionId) return;

      opts.setError(null);
      opts.setRunning(true);
      const res = await bridge.send({
        sessionId,
        text,
        mention,
        projectPath: projectPath || null,
        serial,
        permission,
      });
      if (!res.ok) {
        opts.setRunning(false);
        opts.setError(res.error ?? '发送失败');
        return;
      }
      if (res.userMessage) {
        opts.setMessages((prev) => [...prev, res.userMessage as ChatMessage]);
      }
    },
    [projectPath, serial, permission, activeIdRef, opts],
  );

  const stop = useCallback(async () => {
    await getBridge()?.stop();
    opts.setRunning(false);
    opts.setThinking(null);
    opts.setStreaming({});
  }, [opts]);

  /** 写入 / 更新参与者（自定义厂商或改提示词） */
  const saveAgent = useCallback(
    async (agent: ChatAgent) => persistAgent(opts, { activeIdRef, agentsRef }, agent),
    [activeIdRef, agentsRef, opts],
  );

  const removeAgent = useCallback(
    async (agentKey: string) => persistRemoveAgent(opts, { activeIdRef }, agentKey),
    [activeIdRef, opts],
  );

  /**
   * 整轮撤销改动账本。结果如何呈现交给 {@link applyUndoResult}。
   *
   * 失败不重试：失败原因（备份缺失 / 路径越界 / 磁盘被外部改动）重试也是同样
   * 的结果，而自动重试会变成反复写盘。把话说明白，让用户自己判断。
   */
  const undoRound = useCallback(
    async (roundId: string) => {
      const bridge = getBridge();
      if (!bridge) {
        opts.setError('当前版本未启用群聊接口，请重启应用。');
        return;
      }
      applyUndoResult(opts, await bridge.undoWriteRound(roundId));
    },
    [opts],
  );

  return { send, stop, saveAgent, removeAgent, undoRound };
}

/** 三个订阅型副作用：拉列表 / 探测通道 / 事件推送 */
function useChatEffects(store: ChatStore, loadSessions: () => Promise<void>): void {
  const {
    setLoading,
    setChannels,
    setStreaming,
    setThinking,
    setMessages,
    setTotalCost,
    setTotalTokens,
    setRunning,
    setError,
    setWriteLedger,
  } = store;

  useEffect(() => {
    void loadSessions().finally(() => setLoading(false));
  }, [loadSessions, setLoading]);

  // 通道探测与事件订阅（见 chat-subscriptions.ts）
  // getBridge 是模块级函数、引用恒定，传下去不会触发 effect 重跑
  useChannelProbe(getBridge, setChannels);
  useChatEventSubscription({
    getBridge,
    setStreaming,
    setThinking,
    setMessages,
    setTotalCost,
    setTotalTokens,
    setRunning,
    setError,
    setWriteLedger,
    loadSessions,
  });
}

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
    streaming: store.streaming,
    thinking: store.thinking,
    running: store.running,
    error: store.error,
    writeLedger: store.writeLedger,
    totalCost: store.totalCost,
    totalTokens: store.totalTokens,
    loading: store.loading,
    serial: store.serial,
    channels: store.channels,
    permission: store.permission,
    setSerial: store.setSerial,
    setPermission: store.setPermission,
    setError: store.setError,
  };
}

export function useChat(projectPath: string) {
  const store = useChatStore();
  const {
    setSessions,
    setError,
    setLoading,
    activeIdRef,
    resetSession,
    loadSessionData,
    agentsRef,
    setMessages,
    setAgents,
    setRunning,
    setThinking,
    setStreaming,
    setWriteLedger,
    serial,
    permission,
  } = store;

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

  useChatEffects(store, loadSessions);

  const { send, stop, saveAgent, removeAgent, undoRound } = useChatActions({
    projectPath,
    serial,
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
  });

  return {
    ...pickChatView(store),
    loadSessions,
    openSession,
    createSession,
    removeSession,
    clearSession,
    send,
    stop,
    saveAgent,
    removeAgent,
    undoRound,
  };
}

/** 内置角色模板读取（「添加角色」时预填） */
export async function loadBuiltinTemplates(): Promise<BuiltinAgentTemplate[]> {
  const bridge = getBridge();
  if (!bridge) return [];
  return bridge.builtinAgents();
}
