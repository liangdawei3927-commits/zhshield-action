/**
 * 群聊的动作层：发送 / 停止 / 收束 / 参与者增删 / 整轮撤销。
 *
 * 从 `chat-logic.ts` 拆出（那个文件 542 行，被门禁判为 oversized-file）。
 * 这一层只做 IPC 调用与「结果怎么落到界面上」，不含任何状态容器 ——
 * 状态在 `chat-store.ts`，事件迁移在 `chat-events.ts`，接线在 `chat-logic.ts`。
 *
 * 拆开的好处不只是行数：动作的失败语义（哪个动作只是弹条错误、哪个必须
 * 保留横幅说明部分失败）现在集中在一处，改一处不会漏掉下游。
 */
import { useCallback } from 'react';
import type { ChatAgent, ChatMessage, ChatPermission } from './chat-core';
import type {
  TodoItemView,
  RoundCapBlock,
  ToolProgressItem,
  UndoRoundReply,
  WriteLedgerState,
} from './chat-contract';
import type { PendingAttachment } from './chat-attachments';
import type { ChatSessionMode } from './chat-session-mode';
import type { ProfileProposal } from './chat-profile';
import type { OrderProposal } from './chat-order';
import type { StreamingMap } from './chat-logic';
import { upsertAgentList } from './chat-events';
import { leaveWorking, type AgentStatusMap } from './agent-status';
import { getBridge } from './chat-bridge-types';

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
  /** 会话模式：交流 / 辩论 / 反驳。调度由主进程按模式推导，这里只负责送出去 */
  mode: ChatSessionMode;
  permission: ChatPermission;
  activeIdRef: React.MutableRefObject<string | null>;
  agentsRef: React.MutableRefObject<ChatAgent[]>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setAgents: React.Dispatch<React.SetStateAction<ChatAgent[]>>;
  setRunning: (v: boolean) => void;
  setThinking: (v: { key: string; name: string } | null) => void;
  setStreaming: (v: StreamingMap) => void;
  setError: (v: string | null) => void;
  /**
   * 「已达轮次上限」的可解除状态（null = 没有）。
   *
   * 与 `setError` 分开：错误条没有出路，这条要带一颗「再续 N 轮」的按钮。
   */
  setCapBlock: (v: RoundCapBlock | null) => void;
  /** 撤销成功后清掉「可撤销」提示；null 表示当前没有待撤销的轮次 */
  setWriteLedger: (v: WriteLedgerState | null) => void;
  /** 发新任务时清空上一条任务的工具进度时间线 */
  setToolProgress: (v: Record<string, ToolProgressItem[]>) => void;
  /** 发新任务时清空待办清单（旧任务的清单不该挂在新任务上） */
  setTodos: (v: Record<string, TodoItemView[]>) => void;
  /** 清除待确认交接（发出新消息 / 交接已确认或忽略） */
  setHandoff: (v: null) => void;
  /** 清除待确认档案提案（发出新消息 / 已确认或忽略） */
  setProfileProposal: (v: ProfileProposal | null) => void;
  /** 清除参谋拟令（发出新消息；横幅不是暂停点，只在换任务时作废） */
  setOrder: (v: OrderProposal | null) => void;
  /** 写入成功后的过程提示（与错误条分开） */
  setNotice: (v: string | null) => void;
  /** 参与者运行状态：中止时把仍在工作的退回 idle */
  setAgentStatus: (fn: (prev: AgentStatusMap) => AgentStatusMap) => void;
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
    role: agent.role ?? 'executor',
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
  // 新任务、新时间线：不清会让人以为这一条任务还在跑（它已经是上一件事了）
  opts.setToolProgress({});
  opts.setTodos({});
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

/**
 * 撤回自己发起的一轮（用户气泡下方的「撤回」按钮）。
 *
 * ## 为什么删的是一批而不是一条（2026-12-02）
 *
 * 主进程现在连带删掉本轮所有 Agent 回复。渲染层如果只按 `messageId` 过滤，
 * 屏上会剩下几条 AI 在回答一个已经不存在的问题 —— 而且刷新一下它们才消失，
 * 看起来像「撤回没成功」。
 *
 * 所以这里用的是主进程回传的 `deletedIds`，而不是自己猜哪几条属于这一轮：
 * 边界（`seq` 顺序）只有主进程知道，渲染层再推一遍必然与库不一致。
 *
 * ## 为什么成功后直接从本地列表里移除，而不是重新拉整个会话
 *
 * 本地按 id 过滤即可；重新走一趟 `getSession` 会把所有消息重建一遍（多一次
 * IPC，也会把正在流式的状态冲掉）。库里的删除才是真源，本地只是跟随。
 */
async function dispatchRetract(opts: ChatActionsOpts, messageId: string): Promise<boolean> {
  const live = currentSession({ activeIdRef: opts.activeIdRef });
  if (!live) return false;
  const res = await live.bridge.retractMessage({ sessionId: live.sessionId, messageId });
  if (!res.ok) {
    opts.setError(res.error ?? '撤回失败');
    return false;
  }
  // 老版本主进程不回这个字段（灰区只可能出现在升级当口）：退回只删自己那条，
  // 至少不会把整屏消息一起抹掉
  const gone = new Set(res.deletedIds ?? [Number(messageId)]);
  opts.setMessages((prev) => prev.filter((m) => !gone.has(Number(m.id))));
  return true;
}

/**
 * 发送一条用户发言。
 *
 * 只把「源文件路径 + 展示名」送给主进程：落盘由它在发送时完成，
 * 渲染层不碰用户磁盘。
 */
/**
 * 发送时带哪个模式。
 *
 * `null` = **明确不带模式**（参谋单聊）。这一档不能简写成「省略参数让默认值兜底」：
 * JS 的默认值只对 `undefined` 生效，而 `undefined` 恰恰就是「不带模式」要表达的值，
 * 两者在语言层面分不开 —— 少写这个 `null`，参谋就会重新带上项目群留下的
 * 「执行 / 流水线」偏好，被主进程一句 `staffModeRejection` 拦住，而参谋界面
 * 又把模式切换器藏起来了，用户没有任何办法改回来（2026-12-04 截图现场）。
 */
type SendMode = ChatSessionMode | null;

/** 一次发送的全部输入（打包成对象：四个散参已经超出「读得懂」的范围） */
export interface SendArgs {
  text: string;
  mention: string[];
  attachments: PendingAttachment[];
  /** 见 {@link SendMode}：`null` = 明确不带模式（参谋单聊） */
  sendMode: SendMode;
}

async function dispatchSend(opts: ChatActionsOpts, args: SendArgs): Promise<void> {
  const bridge = getBridge();
  const sessionId = opts.activeIdRef.current;
  if (!bridge || !sessionId) return;

  opts.setError(null);
  opts.setRunning(true);
  // 发得出去就说明上限已经不挡路了（可能刚续过额度）：横幅必须收掉，
  // 否则界面会一直挂着「已达上限」，而用户明明已经发出去了
  opts.setCapBlock(null);
  const res = await bridge.send({
    sessionId,
    text: args.text,
    mention: args.mention,
    projectPath: opts.projectPath || null,
    // 用调用方给的那一档，不是 `opts.mode`：参谋单聊传的是 `null`（不带模式），
    // 而 `opts.mode` 是应用级偏好，会把它又带回去 —— 见 `SendMode` 的注释
    mode: args.sendMode ?? undefined,
    permission: opts.permission,
    attachments: args.attachments.map(({ name, path, size, kind }) => ({
      name,
      path,
      size,
      kind,
    })),
  });
  if (!res.ok) {
    opts.setRunning(false);
    // 上限拦截：这句话**没有**落库（拦截早于落库），正文只剩这里的一份，
    // 所以把它交给 `capBlock` 让用户点完按钮后能拿回原文；其余失败照旧走错误条
    // （那类失败的用户发言其实已经落库，正文不会丢）。
    if (res.capReached === true) {
      opts.setCapBlock({
        message: res.error ?? '已达本会话的轮次上限',
        cap: typeof res.cap === 'number' ? res.cap : 0,
        text: args.text,
      });
      return;
    }
    opts.setError(res.error ?? '发送失败');
    return;
  }
  if (res.userMessage) {
    opts.setMessages((prev) => [...prev, res.userMessage as ChatMessage]);
  }
}

/**
 * 手动解除轮次上限（「再续 10 轮」）。
 *
 * 只解锁，不重发：被拦下的正文已经退回输入框（`capBlock.text`），
 * 用户点完按钮往往想改一句再发。解除成功后清掉横幅与错误条，
 * 输入框里那句话可直接按发送。
 */
async function dispatchReleaseRoundCap(opts: ChatActionsOpts): Promise<void> {
  const live = currentSession({ activeIdRef: opts.activeIdRef });
  const bridge = getBridge();
  if (!live || !bridge) {
    opts.setError('当前版本未启用解除上限接口，请重启应用。');
    return;
  }
  const res = await bridge.extendRoundCap({ sessionId: live.sessionId });
  if (!res.ok) {
    opts.setError(res.error ?? '解除上限失败');
    return;
  }
  opts.setError(null);
  opts.setCapBlock(null);
}

/**
 * 停止当前轮：中止不得留任何闪烁（13 号稿 2.2）。
 *
 * 还停在 working / stalled 的立刻回 idle；done / failed 保留 —— 它们是刚刚
 * 真实发生的事实，抹掉会让用户以为这一轮根本没发生过。
 */
async function dispatchStop(opts: ChatActionsOpts): Promise<void> {
  await getBridge()?.stop();
  opts.setRunning(false);
  opts.setThinking(null);
  opts.setStreaming({});
  opts.setAgentStatus(leaveWorking);
}

/**
 * 发新消息前先作废待确认的交接与上一轮的结构化出口：用户亲自说了新要求，
 * 上一份提案不该压在新任务上。
 */
function sendResettingHandoff(opts: ChatActionsOpts, args: SendArgs): Promise<unknown> {
  opts.setHandoff(null);
  // 用户亲自说了新要求：上一份档案提案不该继续挂在新任务上
  opts.setProfileProposal(null);
  // 拟令同理：旧指令留在横幅上，用户可能把它当新任务的结果复制走
  opts.setOrder(null);
  return dispatchSend(opts, args);
}

/**
 * 确认交接：只唤醒目标，并按目标角色下发权限（主进程会再做一次校验）。
 *
 * 失败不重试：校验失败的原因（目标不在群里 / 成环 / 达上限）重试也是同样的
 * 结果；把原因写进错误横幅，让用户自己判断下一步。
 */
async function persistConfirmHandoff(
  opts: ChatActionsOpts,
  activeIdRef: React.MutableRefObject<string | null>,
  targetKey: string,
): Promise<void> {
  const live = currentSession({ activeIdRef });
  const bridge = getBridge();
  if (!live || !bridge) {
    opts.setError('当前版本未启用交接接口，请重启应用。');
    return;
  }
  const res = await bridge.confirmHandoff({
    sessionId: live.sessionId,
    targetKey,
    permission: opts.permission,
    mode: opts.mode,
    projectPath: opts.projectPath,
  });
  if (!res.ok) {
    opts.setError(res.error ?? '交接失败');
    return;
  }
  opts.setHandoff(null);
}

/**
 * 确认档案提案：主进程按消息 id 重新读库、重新解析，再写档案。
 *
 * 不在渲染层缓存提案内容：缓存一份“当时看到的”再传回去，等于把权威来源
 * 交给界面。失败不重试——原因（重复 ID / 条目已有结果 / 档案不存在）重试也
 * 是同一结果，把话说明白让用户自己判断。
 */
async function persistConfirmProfileProposal(
  opts: ChatActionsOpts,
  activeIdRef: React.MutableRefObject<string | null>,
  messageId: string,
): Promise<void> {
  const live = currentSession({ activeIdRef });
  if (!live) {
    opts.setError('当前版本未启用档案提案接口，请重启应用。');
    return;
  }
  const res = await live.bridge.confirmProfileProposal({
    sessionId: live.sessionId,
    messageId,
  });
  if (!res.ok) {
    opts.setError(res.error ?? '写入档案失败');
    return;
  }
  opts.setProfileProposal(null);
  opts.setNotice(`已写入档案：${res.entryId ?? ''}`);
}

export function useChatActions(opts: ChatActionsOpts) {
  // 这三个都通过 `opts` 传给下面的辅助函数，本函数体里不再单取
  const { activeIdRef, agentsRef } = opts;

  const send = useCallback(async (args: SendArgs) => sendResettingHandoff(opts, args), [opts]);

  const confirmHandoff = useCallback(
    async (targetKey: string) => persistConfirmHandoff(opts, activeIdRef, targetKey),
    [activeIdRef, opts],
  );

  const confirmProfileProposal = useCallback(
    async (messageId: string) => persistConfirmProfileProposal(opts, activeIdRef, messageId),
    [activeIdRef, opts],
  );

  const stop = useCallback(async () => dispatchStop(opts), [opts]);

  /**
   * 收束：不动 running / streaming 状态 —— 当前轮还在跑，结论随后才来。
   *
   * 提前把 running 置 false 会让暂停按钮变回发送键，用户可以再发一轮，
   * 而那会把「正在补的收束轮」撞掉（同一窗口只允许一个登记）。
   */
  const conclude = useCallback(async () => {
    await getBridge()?.conclude();
  }, []);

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
    // 返回结果本身（不只是 void）：任务卡要按「哪几个文件真退回去了」更新，
    // 失败时**不能**标成已撤销 —— 那会让界面谎报一次没发生的动作
    async (roundId: string) => {
      const bridge = getBridge();
      if (!bridge) return opts.setError('当前版本未启用群聊接口，请重启应用。');
      const res = await bridge.undoWriteRound(roundId);
      applyUndoResult(opts, res);
      return res;
    },
    [opts],
  );

  /** 撤回自己的一条发言（用户气泡下方的「返回」按钮） */
  const retractMessage = useCallback(
    async (messageId: string) => dispatchRetract(opts, messageId),
    [opts],
  );

  /** 手动解除轮次上限（「再续 10 轮」按钮） */
  const releaseRoundCap = useCallback(async () => dispatchReleaseRoundCap(opts), [opts]);

  return {
    send,
    stop,
    conclude,
    saveAgent,
    removeAgent,
    undoRound,
    retractMessage,
    confirmHandoff,
    confirmProfileProposal,
    releaseRoundCap,
  };
}
