/**
 * 群聊事件分发（从 useChat 拆出）。
 *
 * 事件处理本身是一组独立的状态迁移，塞进 useChat 会让那个 hook 变成
 * 239 行的巨型闭包（重构门禁实测复杂度 28，阈值 15）。
 * 拆出来后每类事件的处理规则独立可读，也便于单独断言。
 */
import type { ChatAgent, ChatMessage, ChatPermission } from './chat-core';
import type { ChatSessionMode } from './chat-session-mode';
import type {
  ChatEventPayload,
  RoundInfo,
  TodoItemView,
  ToolProgressItem,
  WriteLedgerState,
} from './chat-contract';
import type { HandoffProposal } from './chat-handoff';
import type { ProfileProposal } from './chat-profile';
import type { OrderProposal } from './chat-order';
import type { StreamingMap } from './chat-logic';
import {
  leaveWorking,
  markFinished,
  markWorking,
  resetAllIdle,
  resetRoundStatus,
  touchAgent,
  type AgentStatusMap,
} from './agent-status';
import type { DiscussionState } from './discussion-contract';
import { parseSignals } from './discussion-parse';
import { reduceDiscussion } from './discussion-state';

/** 事件处理所需的状态写入器 */
export interface EventSink {
  setStreaming: (fn: (prev: StreamingMap) => StreamingMap) => void;
  /**
   * 「某人正在思考」的等待态；只存一家。
   *
   * 收函数而不只是收值：某一家说完时要先看这个槽里是不是**它自己**，
   * 否则并发档里先答完的那家会把还等着首字的另一家一起清掉 ——
   * 表现是「它明明还在跑，界面上却什么都没有了」。
   */
  setThinking: (v: React.SetStateAction<{ key: string; name: string } | null>) => void;
  appendMessage: (m: ChatMessage) => void;
  /**
   * 讨论三态累积（M1，仍不显示）。
   *
   * 可选：只有生产端那一处 sink 提供；老测试 sink 不提供也不影响 ——
   * 「为一条消息加派生量，不改既有调用方」（承 25 号稿纪律）。
   */
  setDiscussion?: (fn: (prev: DiscussionState) => DiscussionState) => void;
  addCost: (delta: number) => void;
  addTokens: (delta: number) => void;
  setRunning: (v: boolean) => void;
  /**
   * 同步输入区的模式 / 权限档（可选）。
   *
   * 主进程会**自己**改档：辩论升反驳、讨论收敛后转流水线并把权限抬到自动。
   * 不同步的话，顶部徽标已是「流水线」，底部胶囊还停在「交流」，用户下一条
   * 消息会带着旧档位发出去，把自动流水线悄悄降回讨论（2026-12-08 现场）。
   * 标成可选是为了不逼既有测试 sink 补桩 —— 与 `setDiscussion` 同一条纪律。
   */
  setMode?: (m: ChatSessionMode) => void;
  setPermission?: (p: ChatPermission) => void;
  setError: (msg: string | null) => void;
  reloadSessions: () => void;
  /** 本轮改动账本；null 表示当前没有可撤销的轮次 */
  setWriteLedger: (v: WriteLedgerState | null) => void;
  /** 轮次指示：第 N/10 轮与阶段 */
  setRoundInfo: (v: RoundInfo | null) => void;
  /** 工具调用进度：执行档的「做了什么」 */
  setToolProgress: (fn: (prev: ProgressMap) => ProgressMap) => void;
  /** 待办清单快照（全量覆盖） */
  setTodos: (fn: (prev: TodoMap) => TodoMap) => void;
  /** 待确认的交接提案；null 表示没有 */
  setHandoff: (v: HandoffProposal | null) => void;
  /** 待确认的档案提案；null 表示没有 */
  setProfileProposal: (v: ProfileProposal | null) => void;
  /** 参谋拟令；null 表示没有（它不是暂停点，只是可复制的指令） */
  setOrder: (v: OrderProposal | null) => void;
  /**
   * 参与者运行状态（13 号稿五态）。
   *
   * 与 `streaming` / `thinking` 分开：那两个是**本轮消息**的临时渲染态，
   * 轮次结束就清空；状态是**成员条上持续可见**的东西，`done` 要留到下一轮开始。
   * 混在一起会导致「跑完这一轮，成员条立刻变回一片灰」。
   */
  setAgentStatus: (fn: (prev: AgentStatusMap) => AgentStatusMap) => void;
  /**
   * 过程提示（能力正常降级，不是故障）。
   *
   * 与 `setError` 分开：错误条是红的，用户会去查「是不是没装好」；
   * 而这条要说的往往是「它重开了一条新会话，所以忘了刚才的话」。
   */
  setNotice: (v: string | null) => void;
}

/** 每名执行者的待办清单；键是 agentKey */
export type TodoMap = Record<string, TodoItemView[]>;

/** 每名参与者本轮的工具调用时间线；键是 agentKey */
export type ProgressMap = Record<string, ToolProgressItem[]>;

/**
 * 时间线上限：超过就丢最早的一条。
 *
 * 必须封顶。一个执行档任务可能跑几十步、几百次工具调用，
 * 不封顶的话每次事件都要复制整个数组，界面会越用越卡。
 *
 * 27 号稿起时间线跨轮保留（工作台按轮分段），不再是「每轮 200 条」——
 * 取 500 大致相当于两轮半的满额步骤，既留住「上一轮干了什么」，
 * 又不会让 8GB 本机在长任务里为一次渲染复制上千条记录。
 */
const PROGRESS_CAP = 500;

/**
 * 一条推送事件该怎么处理：写进当前视图 / 只刷新侧栏 / 直接丢掉。
 *
 * 后台会话（用户切走了但那一轮还在跑）的事件必须挡住：它们属于另一个
 * 话题的消息、费用与运行状态，混进来就是「参谋群里冒出 Gemini/GLM」。
 * 但它的 `agent-done` / `round-done` 仍要刷新侧栏，否则用户切回来时
 * 会话列表停在旧摘要、红点也不更新。
 *
 * 没有 sessionId 的事件一律不写视图（主进程现在每条都带，缺了就是漏绑）。
 */
export type EventViewScope = 'apply' | 'refresh-sessions' | 'ignore';

export function eventViewScope(
  e: ChatEventPayload,
  activeSessionId: string | null,
): EventViewScope {
  if (activeSessionId !== null && e.sessionId === activeSessionId) return 'apply';
  if (e.type === 'agent-done' || e.type === 'round-done') return 'refresh-sessions';
  return 'ignore';
}

/** 清掉某个角色的流式临时内容 */
function dropStreaming(prev: StreamingMap, key: string): StreamingMap {
  const next = { ...prev };
  delete next[key];
  return next;
}

/**
 * 被动挂载类事件：只把载荷挂到对应状态槽，不改运行态。
 *
 * - `handoff-proposed`：只落提案，不自动开轮（确认动作在用户点按钮之后；
 *   自动模式不产生这条事件，主进程直接开确认轮）；
 * - `profile-proposal`：确认后主进程才写档案，自动续跑不为它停下；
 * - `staff-order`：只挂横幅供复制带走，不跨群派发（签发权在用户手里）；
 * - `notice`：降级提示只是告知，**不碰 running / streaming / agentStatus** ——
 *   把它当成故障收尾会打断正在进行的输出。
 */
function applyMountedEvent(e: ChatEventPayload, sink: EventSink): void {
  switch (e.type) {
    case 'handoff-proposed':
      sink.setHandoff(e.proposal ?? null);
      return;
    case 'profile-proposal':
      sink.setProfileProposal(e.profileProposal ?? null);
      return;
    case 'staff-order':
      sink.setOrder(e.order ?? null);
      return;
    default:
      sink.setNotice(e.message ?? null);
  }
}

/**
 * 主进程自动改档：把输入区的模式 / 权限胶囊同步到实际下发的档位。
 *
 * - `mode-escalated`（辩论 → 反驳）：另有被动提示，非故障；
 * - `mode-changed`（讨论收敛 → 流水线）：只做状态同步，转流水线自己会发 notice，
 *   两句话叠在一条通知里反而看不清。
 */
function applyModeEvent(e: ChatEventPayload, sink: EventSink): void {
  if (e.type === 'mode-escalated') {
    sink.setMode?.(e.mode ?? 'rebut');
    sink.setNotice('已自动升级：本轮出现真分歧，后续轮改为严格证伪（只找漏洞）。');
    return;
  }
  if (e.mode) sink.setMode?.(e.mode);
  if (e.permission) sink.setPermission?.(e.permission);
}

/**
 * 处理一条群聊事件。
 *
 * 关键：**流式内容与正式消息是两套状态**。
 * 一条正在生成的消息每个增量都会变，塞进 messages 会让整列表每帧重算；
 * 等 agent-done 才合并成正式消息，并清掉临时态（否则界面上会出现两条一样的）。
 *
 * 各分支主体在下面的 `handle*` 里：这里只留分派表，扫一眼就能看完「有哪些事件、
 * 各归哪个处理函数」，不必在长 switch 里翻找某条事件到底改了哪些状态。
 */
export function applyChatEvent(e: ChatEventPayload, sink: EventSink): void {
  switch (e.type) {
    case 'agent-start':
    case 'agent-done':
      handleAgentLifecycle(e, sink);
      return;
    case 'agent-delta':
      sink.setStreaming((prev) => ({ ...prev, [e.agentKey ?? '']: e.text ?? '' }));
      // 增量是「还在干活」最直接的证据：不刷新计时，90 秒后仍会被标成
      // 「暂无响应」，哪怕流一直没断（用户 2026-12-02 报障）
      sink.setAgentStatus((prev) => touchAgent(prev, e.agentKey ?? ''));
      return;
    // agent-done 与 agent-start 合并在上面处理（同一段发言的开始 / 收尾）
    case 'round-phase':
      handleRoundPhase(e, sink);
      return;
    case 'run-start':
    case 'run-end':
      // 整场讨论的起止共用一个运行态槽：确认交接、自动续跑等不由用户发送
      // 发起的轮次靠它把暂停 / 收束按钮放回输入框；round-done 是每轮都发的，
      // 用它清会让续跑期间的停止入口消失。
      sink.setRunning(e.type === 'run-start');
      return;
    case 'round-done':
      handleRoundDone(e, sink);
      return;
    case 'handoff-proposed':
    case 'profile-proposal':
    case 'staff-order':
    case 'notice':
      applyMountedEvent(e, sink);
      return;
    case 'mode-escalated':
    case 'mode-changed':
      applyModeEvent(e, sink);
      return;
    default:
      // 其余事件（执行过程 / 写文件账本 / 错误）：归一组处理，把分派表里的
      // 空间留给用户与轮次级关键事件（整场运行事件加入后这里曾超复杂度门禁）
      handleSecondaryEvent(e, sink);
      return;
  }
}

/**
 * 次级事件：执行过程（工具开始 / 结果 / 待办）、写文件账本、错误。
 *
 * 由 `applyChatEvent` 的 default 分派到这里 —— 分派表只留需要一眼看见的
 * 关键事件，圈复杂度也守住阈值。
 */
function handleSecondaryEvent(e: ChatEventPayload, sink: EventSink): void {
  switch (e.type) {
    case 'tool-progress':
      handleToolProgress(e, sink);
      return;
    case 'tool-result':
      handleToolResult(e, sink);
      return;
    case 'todo-list':
      // 全量替换：执行者重写清单，谁被删掉就该从界面上消失
      sink.setTodos((prev) => ({ ...prev, [e.agentKey ?? '']: e.todos ?? [] }));
      // 重写清单也是它还在推进的证据：执行档长时间不吐正文时，靠这类事件续命
      sink.setAgentStatus((prev) => touchAgent(prev, e.agentKey ?? ''));
      return;
    case 'write-ledger':
      handleWriteLedger(e, sink);
      return;
    case 'error':
      handleError(e, sink);
      return;
    default:
      return;
  }
}

/** 一段发言的开始 / 收尾共用一个入口（合并 case，避免主 switch 继续膨胀） */
function handleAgentLifecycle(e: ChatEventPayload, sink: EventSink): void {
  if (e.type === 'agent-start') handleAgentStart(e, sink);
  else handleAgentDone(e, sink);
}

/** 某家开口了：挂上「正在思考」的气泡，并给它开一个空的流式缓冲 */
function handleAgentStart(e: ChatEventPayload, sink: EventSink): void {
  const key = e.agentKey ?? '';
  sink.setThinking({ key, name: e.name ?? '' });
  sink.setStreaming((prev) => ({ ...prev, [key]: '' }));
  // working 的起点是「请求已受理」而不是用户点发送：连不上的厂商
  // 根本不会走到这里，也就不会一直闪成「在工作」（13 号稿 2.2）
  sink.setAgentStatus((prev) => markWorking(prev, key));
}

/** 某家说完了：流式缓冲合并成正式消息并清掉临时态，顺带记账 */
function handleAgentDone(e: ChatEventPayload, sink: EventSink): void {
  const key = e.agentKey ?? '';
  // 只清自己那格：并发档里先答完的这家若把槽一并清空，还在等首字的
  // 另一家的「正在思考」会凭空消失，看起来像它被中止了
  sink.setThinking((cur) => (cur !== null && cur.key === key ? null : cur));
  sink.setStreaming((prev) => dropStreaming(prev, key));
  // 库 id 优先、缺字段退回临时 id；同一条 id 既给气泡、也作讨论主张的 key ——
  // 这样「ATTACK target」和用户看得到的那条消息永远是同一个 id。
  const messageId = e.messageId ?? `live_${key}_${Date.now()}`;
  const content = e.text ?? '';
  sink.appendMessage({
    // 真实库 id 优先：用户撤回这一轮时，主进程回传的 deletedIds 是库里的
    // id，拿自造的临时 id 去比永远对不上 —— 表现就是「用户的话删了，
    // Agent 的回复还留在屏上，刷新一次才消失」（2026-12-06 截图现场）。
    // 主进程缺字段时（升级当口的灰区）退回临时 id，至少不丢气泡。
    id: messageId,
    kind: 'agent',
    agentKey: key,
    name: e.name ?? key,
    content,
    failed: e.failed === true,
    createdAt: Date.now(),
    // AI 的发言不带附件：附件是用户随本轮消息发出的材料
    attachments: [],
  });
  // 讨论三态（M1，仍不显示）：把这条发言解析成 CLAIM/ATTACK/ECHO 累积进内存态。
  // 解析是纯函数、无标记即空数组；执行/流水线发言不带标记 → reducer 空转，
  // 故这里无需按模式门控。setDiscussion 可选：老测试 sink 不提供则整段跳过。
  if (sink.setDiscussion) {
    const signals = parseSignals(content, messageId);
    const speaker = e.name ?? key;
    sink.setDiscussion((prev) =>
      reduceDiscussion(prev, { messageId, speaker, signals }),
    );
  }
  // done / failed 由主进程的成败结论决定，不由界面推断
  sink.setAgentStatus((prev) => markFinished(prev, key, e.failed === true));
  if (e.costUsd) sink.addCost(e.costUsd);
  if (e.tokens) sink.addTokens(e.tokens);
}

/** 工具调用进度：每家的列表各自封顶，避免长任务把内存与渲染都拖垮 */
function handleToolProgress(e: ChatEventPayload, sink: EventSink): void {
  const key = e.agentKey ?? '';
  const item: ToolProgressItem = {
    agentKey: key,
    name: e.name ?? key,
    provider: e.provider ?? '',
    providerLabel: e.providerLabel ?? '',
    kind: e.kind ?? 'other',
    detail: e.detail ?? '',
    // 时刻在渲染层打：主进程发事件时打时间戳会跨进程时钟偏差，
    // 而且这里就是用户看到它出现的时刻，语义更准
    at: Date.now(),
    stepId: e.stepId,
    startedAt: e.startedAt,
    round: e.round,
    status: 'unknown',
    addedLines: e.addedLines,
    removedLines: e.removedLines,
    diffExcerpt: e.diffExcerpt,
    fileCount: e.fileCount,
  };
  sink.setToolProgress((prev) => {
    const list = [...(prev[key] ?? []), item];
    return { ...prev, [key]: list.slice(-PROGRESS_CAP) };
  });
  // 工具调用开始同样是真实活动（执行档里往往没有正文增量），要刷新停滞计时
  sink.setAgentStatus((prev) => touchAgent(prev, key));
}

/**
 * 工具结果：按 stepId 原地合并到开始态（27 号稿 §4.3）。
 *
 * 找不到对应开始态时忽略并留日志 —— 升级灰区里旧事件可能没有 stepId，
 * 此时宁可不显示结果，也不凭空造一条没有「做了什么」的结果行。
 */
function handleToolResult(e: ChatEventPayload, sink: EventSink): void {
  const stepId = e.stepId ?? '';
  if (stepId === '') return;
  let matched = false;
  sink.setToolProgress((prev) => {
    const next: ProgressMap = {};
    for (const [key, list] of Object.entries(prev)) {
      next[key] = list.map((it) => {
        if (it.stepId !== stepId) return it;
        matched = true;
        return {
          ...it,
          status: e.status ?? 'unknown',
          exitCode: e.exitCode,
          durationMs: e.durationMs,
          // 结果侧给的值优先（编辑片段的最终版）；缺省沿用开始态
          addedLines: e.addedLines ?? it.addedLines,
          removedLines: e.removedLines ?? it.removedLines,
          diffExcerpt: e.diffExcerpt ?? it.diffExcerpt,
          outputTail: e.outputTail,
        };
      });
    }
    return next;
  });
  if (!matched) {
    console.warn(`[chat] tool-result 找不到对应步骤：${stepId}`);
    return;
  }
  // 结果到达同样是活动心跳：长命令跑完前后都可能长时间没有正文
  sink.setAgentStatus((prev) => touchAgent(prev, e.agentKey ?? ''));
}

/** 轮次指示：缺字段一律兜底，IPC 是 any，少了轮次不该让界面显示 NaN */
function handleRoundPhase(e: ChatEventPayload, sink: EventSink): void {
  // 按轮重置：上一轮的 done 若跨轮保持，就看不出这一轮谁在工作（13 号稿 2.2）
  sink.setAgentStatus(resetRoundStatus);
  sink.setRoundInfo({
    round: e.round ?? 1,
    phase: e.phase ?? 'normal',
    mode: e.mode ?? 'exchange',
    note: e.note,
  });
}

/**
 * 一轮结束。
 *
 * `round-done` 带的是本轮汇总；逐条的 `agent-done` 已经累加过，
 * 这里只用来兜底与刷新会话列表。
 *
 * **不在这里清 `running`**：它是「整场讨论」的运行态，而 `round-done` 每轮
 * 都发。自动续跑时在轮次之间清掉，暂停 / 收束按钮会在续跑全程消失
 * （2026-12-07 现场）。整场结束由 `run-end` 负责，见 `applyChatEvent`。
 */
function handleRoundDone(e: ChatEventPayload, sink: EventSink): void {
  // 一轮收尾：还停在 working 的（被中止 / 没回话的）不能留在闪烁态
  sink.setAgentStatus(leaveWorking);
  sink.setThinking(null);
  sink.setStreaming(() => ({}));
  sink.reloadSessions();
  // 写档的范围核对结论走这里：不冒充「讨论失败」，但必须让用户看见
  if (e.warning) sink.setError(e.warning);
}

/**
 * 本轮改动账本。
 *
 * 规划档与「没动文件」的轮次主进程根本不发这条，故这里不必再判空。
 * 单独一条状态而不是塞进 error：可撤销提示不是错误，混进错误横幅会让
 * 用户以为这轮讨论失败了。
 */
function handleWriteLedger(e: ChatEventPayload, sink: EventSink): void {
  sink.setWriteLedger({
    roundId: e.roundId ?? '',
    files: (e.files ?? []).map((f) => ({
      path: f.path,
      changeKind: f.changeKind ?? 'modified',
    })),
    unavailableReason: e.unavailableReason ?? null,
    skippedFiles: e.skippedFiles,
  });
}

/** 整体故障：清干净流式态，别让半截气泡留在界面上 */
function handleError(e: ChatEventPayload, sink: EventSink): void {
  // 整体故障不是某一家的错：给全员标红会让用户以为五家都坏了（13 号稿 2.2）
  sink.setAgentStatus(resetAllIdle);
  sink.setThinking(null);
  sink.setRunning(false);
  sink.setStreaming(() => ({}));
  sink.setError(e.message ?? '群聊异常');
}

/** 把「角色列表更新」统一成 upsert 语义：同 key 原地改，不新增 */
export function upsertAgentList(prev: ChatAgent[], next: ChatAgent): ChatAgent[] {
  const idx = prev.findIndex((a) => a.key === next.key);
  if (idx === -1) return [...prev, next];
  const copy = [...prev];
  // 保留既有会话 uuid：改名不该让 Agent 失忆
  copy[idx] = { ...next, sessionId: prev[idx]?.sessionId ?? next.sessionId };
  return copy;
}
