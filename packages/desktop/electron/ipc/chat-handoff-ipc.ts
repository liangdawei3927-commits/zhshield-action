/**
 * 交接确认的 IPC（从 `chat.ts` 拆出：它把那个文件推过 400 行门禁）。
 *
 * ## 权威来源是库里的最后一条发言
 *
 * 提案只是当时的一条事件；用户点确认时历史可能已经变了（撤回、新发言）。
 * 这里重新读库、重新解析、重新校验，保证「确认的就是屏幕上看到的那一条」，
 * 也避免渲染层伪造目标。
 *
 * ## 交接链为什么是内存态
 *
 * 深度 / 次数 / 防环由主进程校验，链本身按 sessionId 记在内存里。
 * 应用重启后清零：那只可能让用户多确认一次交接，不会把写权限放给
 * 没人确认的目标 —— 目标是执行者时，界面本来就要人点头。
 */
import { ipcMain, BrowserWindow } from 'electron';
import {
  appendChatHandoffLink,
  clearChatHandoffLinks,
  getChatSession,
  getChatSessionRound,
  listChatHandoffLinks,
  listChatMessages,
  setChatSessionRound,
} from '@zh/db';
import { ensureAgents, toChatMessage } from './chat-agents';
import { runAutoDiscussion } from './chat-autorounds';
import { runRound, type RoundSummary } from './chat-round';
import { recordRoundOutcome, verdictSignalToOutcome } from './chat-round-summary';
import {
  detectHandoffFromMessages,
  lastStatementOf,
  parseHandoff,
  validateHandoff,
  type Handoff,
  type HandoffLink,
  type HandoffProposal,
} from '../../src/agent-chat/chat-handoff';
import { normalizeChatPermission, type ChatAgent, type ChatMessage } from '../../src/agent-chat/chat-core';
import { normalizeSessionMode, roundPhase } from '../../src/agent-chat/chat-session-mode';
import { parseVerdict, pipelineStopAfter } from '../../src/agent-chat/chat-pipeline';
import type { ConfirmHandoffPayload } from '../../src/agent-chat/chat-contract';
import type { ChatEvent } from './chat-events-type';
import type { PreparedMcp } from '../mcp-prepare';
import type { McpTier } from '../mcp-tier';
import type { RunningRegistry } from './running-registry';
import { requireDbReady } from '../ipc-context';
type Db = NonNullable<Parameters<typeof listChatMessages>[0]>;

/**
 * 交接链落库（迁移 023）。
 *
 * 这条链同时约束防环、深度与次数，早先是主进程内存态 —— 重启即清零，
 * 等于「上限可以靠关掉再开重置」。落库之后三个上限才真正是硬边界，
 * 也让「Codex → Claude」这条链能在会话里被看到与审计。
 */

/**
 * 用户中止：这一场的交接链作废（需求稿六第 128 行）。
 *
 * 需求稿六：用户中止时「交接链作废」。中止之后用户若再发话，那是一次**新**
 * 的尝试，不该被上一场残留的深度 / 次数上限卡住 —— 否则「A→B 被中止，
 * 重来一次」会直接被判「交接深度已到上限」，而这一次什么都还没发生。
 *
 * 只清**真的在跑的那个会话**：会话 id 由停表在 stop 之前取好传进来，
 * 拿不到时根本不调用 —— 宁可不清也不能清错，清错会抹掉另一个话题的防环记录。
 */
export function invalidateChainOnStop(db: Db, sessionId: string): void {
  clearChatHandoffLinks(db, sessionId);
}

/** 用户亲自发新消息 = 新任务：上一场的交接链到此为止 */
export function resetHandoffChain(db: Db, sessionId: string): void {
  clearChatHandoffLinks(db, sessionId);
}

/** 当前场的交接链（只读视图；调用方不能原地改） */
export function handoffChainOf(db: Db, sessionId: string): readonly HandoffLink[] {
  return listChatHandoffLinks(db, sessionId).map((r) => ({ from: r.from_key, to: r.to_key }));
}

/** 交接确认所需的注入依赖（都来自 `chat.ts`，避免两处各建一份） */
export interface HandoffIpcDeps {
  running: RunningRegistry;
  /** 第三个参数是这条事件所属的会话；渲染层靠它隔离后台群正在跑的轮次 */
  emit: (win: BrowserWindow, e: ChatEvent, sessionId: string) => void;
  /** 落盘 MCP 配置；失败时内部降级，不抛错 */
  prepareMcp: (permission: ReturnType<typeof normalizeChatPermission>) => Promise<{
    prepared: PreparedMcp;
    tier: McpTier;
  }>;
  /** 群公告（每轮现读；没有群 / 没写公告时为空串） */
  announcementOf: (db: Db, groupId: string | null | undefined) => string;
}

interface ResolvedHandoff {
  from: ChatAgent;
  handoff: Handoff;
  chain: readonly HandoffLink[];
  /** 本次读到的完整历史：确认轮直接复用它，不再查第二遍 */
  messages: ChatMessage[];
}

/**
 * 从库里解析并校验交接。
 *
 * 失败返回 `{ error }`，成功返回解析出的三方信息与历史快照。
 * 拆成独立函数是为了让主流程的复杂度留在「开轮」这一件事上。
 */
function resolveHandoff(
  db: Db,
  sessionId: string,
  agents: readonly ChatAgent[],
  targetKey: string,
): ResolvedHandoff | { error: string } {
  const messages = listChatMessages(db, sessionId).map(toChatMessage);
  let last: ChatMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m.failed && m.agentKey && m.content.trim() !== '') {
      last = m;
      break;
    }
  }
  if (!last) return { error: '还没有可交接的发言' };
  const handoff = parseHandoff(last.content);
  if (!handoff) return { error: '最近一条发言没有交接标记' };
  const from = agents.find((a) => a.key === last.agentKey);
  if (!from) return { error: '发起交接的参与者不在群里' };

  const chain = handoffChainOf(db, sessionId);
  const decision = validateHandoff({ handoff, from, agents, chain });
  if (!decision.ok) return { error: decision.reason };
  if (decision.target.key !== targetKey) {
    return { error: '交接目标与当前提案不一致，请刷新后重试' };
  }
  return { from, handoff, chain, messages };
}

/**
 * 确认交接的业务主体：校验通过后只唤醒目标，开一轮并计入总轮次。
 *
 * 目标权限按角色推导（审查者 / 顾问一律只读），与普通轮次同一口径。
 */
/** 确认轮跑完之后要交代给界面的东西（落库 + 又一次交接 + 验收结论） */
interface ConfirmRoundContext {
  db: Db;
  win: BrowserWindow;
  sessionId: string;
  mode: ReturnType<typeof normalizeSessionMode>;
  round: number;
  agents: readonly ChatAgent[];
  emit: (win: BrowserWindow, e: ChatEvent) => void;
}

/**
 * 把确认轮的收尾摊平：交接优先（它会把下一次唤醒交给用户确认），
 * 其次是流水线的验收结论。抽成独立函数只为把主流程的嵌套降下来。
 */
function reportConfirmRound(ctx: ConfirmRoundContext, summary: RoundSummary): void {
  setChatSessionRound(ctx.db, ctx.sessionId, ctx.round);
  // 这一轮若又提出交接，同样停下来等下一次确认。
  // 用全员名单校验：审查者退回执行者时，执行者不在本轮 speakers 里
  const next = detectHandoffFromMessages(
    summary.messages,
    ctx.agents,
    handoffChainOf(ctx.db, ctx.sessionId),
  );
  if (next?.ok) {
    ctx.emit(ctx.win, { type: 'handoff-proposed', proposal: next.proposal });
    return;
  }
  if (ctx.mode !== 'pipeline') return;
  // 验收步：没有交接就把结论播出来，用户要看到「为什么停 / 为什么还要再跑」
  const verdict = parseVerdict(lastStatementOf(summary.messages));
  // 结论同时落进摘要卡：确认轮是用户点出来的，它不在自动续跑那条路径上，
  // 少了这一处「验收通过」就只出现在轮次指示里，重开会话后查不到
  const outcome = verdictSignalToOutcome(verdict);
  recordRoundOutcome({
    db: ctx.db,
    roundId: summary.roundId,
    signal: outcome.signal,
    signalNote: outcome.signalNote,
  });
  const stop = pipelineStopAfter(verdict);
  ctx.emit(ctx.win, {
    type: 'round-phase',
    round: ctx.round,
    phase: roundPhase(ctx.mode, ctx.round),
    mode: ctx.mode,
    note: stop.stop ? stop.reason : '这一步没有给出验收结论，可点确认继续下一步',
  });
}

/**
 * 确认交接的读取与校验：会话 → 群成员 → 目标 → 交接链。
 *
 * 抽出来是为了把 `handleConfirmHandoff` 压在长方法门禁阈值内 ——
 * 那个函数的主体是开轮参数与执行，前置校验各占一行才看得清。
 */
async function resolveConfirmTargets(db: Db, payload: ConfirmHandoffPayload) {
  const session = getChatSession(db, payload.sessionId);
  if (!session) return { ok: false as const, error: '会话不存在' };
  const agents = await ensureAgents(db, payload.sessionId, session.group_id);
  const target = agents.find((a) => a.key === payload.targetKey);
  if (!target) return { ok: false as const, error: '交接目标不在群里' };

  const resolved = resolveHandoff(db, payload.sessionId, agents, target.key);
  if ('error' in resolved) return { ok: false as const, error: resolved.error };
  // chain 不在这里取：新边直接落库（appendChatHandoffLink），校验时读的是库里的现行值
  const { from, handoff, messages, chain } = resolved;
  return { ok: true as const, session, agents, target, from, handoff, messages, chain };
}

/**
 * 自动流水线的交接轮：把交接目标当作这一段（执行步 / 验收步）继续跑自动循环。
 *
 * ## 为什么不能只跑一轮
 *
 * 自动接力承诺的是「全程自动、不需要我授权」。只跑一轮的话，审查者给出
 * `VERDICT: FAIL` 或干脆没给结论时，流程停在最后一条发言上等用户点按钮 ——
 * 用户看到的是「讨论完了、执行者也交接了，但一行代码没修」（2026-12-08 现场）。
 * 交给 `runAutoDiscussion` 才能拿到验收通过、打转刹车、预算 / 墙钟三道收尾。
 *
 * 返回下一跳交接提案（由调用方在释放 running 槽位后接力）；没有则 null。
 */
async function runAutoPipelineLoop(args: {
  db: Db;
  win: BrowserWindow;
  sessionId: string;
  projectPath: string | null;
  target: ChatAgent;
  from: ChatAgent;
  handoff: Handoff;
  chain: readonly HandoffLink[];
  agents: readonly ChatAgent[];
  history: readonly ChatMessage[];
  startingRound: number;
  announcement: string;
  mcp: { prepared: PreparedMcp; tier: McpTier };
  signal: AbortSignal;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
}): Promise<HandoffProposal | null> {
  let next: HandoffProposal | null = null;
  await runAutoDiscussion({
    win: args.win,
    db: args.db,
    sessionId: args.sessionId,
    projectPath: args.projectPath,
    speakers: [args.target],
    groupAgents: args.agents,
    history: args.history,
    userInput: '',
    attachments: [],
    signal: args.signal,
    permission: 'auto',
    mode: 'pipeline',
    startingRound: args.startingRound,
    handoff: { fromName: args.from.name, reason: args.handoff.reason, next: args.handoff.next },
    handoffChain: args.chain,
    announcement: args.announcement,
    mcp: args.mcp,
    emit: args.emit,
    // 自动流水线里没有「收束」按钮可点：收手靠停止键（abort）与预算 / 打转兜底
    shouldConclude: () => false,
    autoHandoff: (p) => {
      next = p;
    },
  });
  return next;
}

/**
 * 确认交接的业务主体：用户点按钮走 IPC，自动模式下由 `chat.ts` 直接调用。
 *
 * 导出是为了让自动触发复用同一套「读库 → 重新解析 → 校验 → 开轮」，
 * 而不是另写一条只信事件内容的捷径：两条路径若各有一套规则，
 * 「界面上确认了、自动的是另一套」只是时间问题。
 */
/** 一次交接确认的运行上下文：主流程与分支共用，避免长参数列表到处重复 */
interface ConfirmRun {
  db: Db;
  win: BrowserWindow;
  payload: ConfirmHandoffPayload;
  deps: HandoffIpcDeps;
  emitForSession: (win: BrowserWindow, e: ChatEvent) => void;
  controller: AbortController;
  session: NonNullable<ReturnType<typeof getChatSession>>;
  agents: readonly ChatAgent[];
  target: ChatAgent;
  from: ChatAgent;
  handoff: Handoff;
  messages: readonly ChatMessage[];
  startingRound: number;
  mode: ReturnType<typeof normalizeSessionMode>;
  permission: ReturnType<typeof normalizeChatPermission>;
  chain: readonly HandoffLink[];
  mcp: { prepared: PreparedMcp; tier: McpTier };
}

/** 记账 + 读链 + 准备 MCP + 装配运行上下文 */
async function prepareConfirmRun(input: {
  db: Db;
  win: BrowserWindow;
  payload: ConfirmHandoffPayload;
  deps: HandoffIpcDeps;
  targets: {
    session: ConfirmRun['session'];
    agents: readonly ChatAgent[];
    target: ChatAgent;
    from: ChatAgent;
    handoff: Handoff;
    messages: readonly ChatMessage[];
  };
  controller: AbortController;
}): Promise<ConfirmRun> {
  const { db, win, payload, deps, controller } = input;
  const { session, agents, target, from, handoff, messages } = input.targets;
  // 先记账再开跑：即使这一轮抛错，「这次交接已经发生过」也不该被抹掉
  appendChatHandoffLink(db, {
    sessionId: payload.sessionId,
    fromKey: from.key,
    toKey: target.key,
  });
  // 链要在记账**之后**读：自动循环里目标若马上交回发起者，防环判据必须
  // 看得见刚发生的这条边，否则「A→B→A」会被当成一条全新的链放过去
  const chain = handoffChainOf(db, payload.sessionId);
  const permission = normalizeChatPermission(payload.permission);
  return {
    db,
    win,
    payload,
    deps,
    emitForSession: (t, e) => deps.emit(t, e, payload.sessionId),
    controller,
    session,
    agents,
    target,
    from,
    handoff,
    messages,
    startingRound: getChatSessionRound(db, payload.sessionId) + 1,
    mode: normalizeSessionMode(payload.mode),
    permission,
    chain,
    mcp: await deps.prepareMcp(permission),
  };
}

/** 确认轮：自动流水线走循环，手动档只跑一轮并报告结论 */
async function runConfirmRound(c: ConfirmRun): Promise<HandoffProposal | null> {
  const announcement = c.deps.announcementOf(c.db, c.session.group_id);
  // 自动档的流水线交接不是「一锤子」：执行者与审查者会来回交接多次，
  // 直到验收通过。手动档仍只跑这一轮，结论与下一步交给用户点。
  if (c.mode === 'pipeline' && c.permission === 'auto') {
    return runAutoPipelineLoop({
      db: c.db,
      win: c.win,
      sessionId: c.payload.sessionId,
      projectPath: c.payload.projectPath ?? null,
      target: c.target,
      from: c.from,
      handoff: c.handoff,
      chain: c.chain,
      agents: c.agents,
      history: c.messages,
      startingRound: c.startingRound,
      announcement,
      mcp: c.mcp,
      signal: c.controller.signal,
      emit: c.emitForSession,
    });
  }
  const summary = await runRound({
    win: c.win,
    db: c.db,
    sessionId: c.payload.sessionId,
    projectPath: c.payload.projectPath ?? null,
    speakers: [c.target],
    groupAgents: c.agents,
    history: c.messages,
    userInput: '',
    signal: c.controller.signal,
    permission: c.permission,
    mode: c.mode,
    round: c.startingRound,
    handoff: { fromName: c.from.name, reason: c.handoff.reason, next: c.handoff.next },
    announcement,
    mcp: c.mcp,
    emit: c.emitForSession,
  });
  if (!c.controller.signal.aborted) {
    reportConfirmRound(
      {
        db: c.db,
        win: c.win,
        sessionId: c.payload.sessionId,
        mode: c.mode,
        round: c.startingRound,
        agents: c.agents,
        emit: c.emitForSession,
      },
      summary,
    );
  }
  return null;
}

/** 收尾：有下一跳就接力（不先发 run-end），否则结束这一场 */
function finishConfirmRun(c: ConfirmRun, nextHandoff: HandoffProposal | null): void {
  c.deps.running.done(c.win.id);
  if (nextHandoff === null || c.controller.signal.aborted) {
    c.emitForSession(c.win, { type: 'run-end' });
    return;
  }
  // 自动流水线的下一跳交接：不先发 run-end，由下一场自带起止，
  // 否则按钮会在两个事件之间闪一下（与 `chat-send-round` 同一纪律）
  relayAutoHandoff({
    db: c.db,
    win: c.win,
    proposal: nextHandoff,
    payload: {
      sessionId: c.payload.sessionId,
      targetKey: nextHandoff.targetKey,
      permission: 'auto',
      mode: 'pipeline',
      projectPath: c.payload.projectPath,
    },
    deps: c.deps,
    emit: c.emitForSession,
  });
}

export async function handleConfirmHandoff(
  db: Db,
  win: BrowserWindow,
  payload: ConfirmHandoffPayload,
  deps: HandoffIpcDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const targets = await resolveConfirmTargets(db, payload);
  if (!targets.ok) return { ok: false, error: targets.error };
  const controller = deps.running.start(win.id, payload.sessionId);
  if (!controller) return { ok: false, error: '上一轮还在进行，请稍候或先停止' };
  const run = await prepareConfirmRun({ db, win, payload, deps, targets, controller });

  // 确认轮同样是一整场运行：渲染层据此把暂停 / 收束按钮放回输入框
  // （自动接力时上一场故意没发 run-end，靠这对事件接续运行态）
  run.emitForSession(win, { type: 'run-start' });
  let nextHandoff: HandoffProposal | null = null;
  try {
    nextHandoff = await runConfirmRound(run);
    return { ok: true };
  } finally {
    finishConfirmRun(run, nextHandoff);
  }
}

/**
 * 自动模式下的交接接力：一轮结束后由 `chat.ts` 调用，把提案直接跑成下一轮。
 *
 * 只在 `permission === 'auto'` 时到达这里（判断在 `chat-autorounds.ts`）。
 * 调用方必须保证 `running.done` 已经执行 —— 同一窗口只允许一个进行中的任务，
 * 提前接力会被「上一轮还在进行」挡回来。
 */
export function relayAutoHandoff(opts: {
  db: Db;
  win: BrowserWindow;
  proposal: HandoffProposal;
  payload: ConfirmHandoffPayload;
  deps: HandoffIpcDeps;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
}): void {
  const { proposal } = opts;
  opts.emit(opts.win, {
    type: 'notice',
    level: 'info',
    message: `自动模式：${proposal.fromName} 把下一步交给 ${proposal.targetName}（${
      proposal.reason !== '' ? proposal.reason : '继续推进'
    }），正在自动开始下一轮。`,
  });
  void handleConfirmHandoff(opts.db, opts.win, opts.payload, opts.deps)
    .then((res) => {
      if (!res.ok) {
        opts.emit(opts.win, { type: 'error', message: `自动交接失败：${res.error}` });
        // 校验在开轮前失败时 handleConfirmHandoff 没发过起止事件，
        // 而上一场又跳过了 run-end —— 不在这里补，运行态会永远挂着
        opts.emit(opts.win, { type: 'run-end' });
      }
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      opts.emit(opts.win, { type: 'error', message: `自动交接失败：${msg}` });
      opts.emit(opts.win, { type: 'run-end' });
    });
}

export function registerHandoffIpc(deps: HandoffIpcDeps): void {
  ipcMain.handle('chat:confirmHandoff', async (event, payload: ConfirmHandoffPayload) => {
    const db = await requireDbReady();
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!db || !win) return { ok: false, error: '数据库或窗口不可用' };
    return handleConfirmHandoff(db, win, payload, deps);
  });
}
