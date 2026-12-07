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
  getChatSessionRoundCapExtra,
  listChatHandoffLinks,
  listChatMessages,
  setChatSessionRound,
} from '@zh/db';
import { ensureAgents, toChatMessage } from './chat-agents';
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
import {
  effectiveRoundCap,
  normalizeSessionMode,
  roundBudgetRejection,
  roundPhase,
} from '../../src/agent-chat/chat-session-mode';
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
  /** 本会话的有效轮次上限（硬顶 + 手动解除额度），徽标分母要用它 */
  cap: number;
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
    cap: ctx.cap,
    phase: roundPhase(ctx.mode, ctx.round, ctx.cap),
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
  const { from, handoff, messages } = resolved;
  return { ok: true as const, session, agents, target, from, handoff, messages };
}

/**
 * 确认交接的业务主体：用户点按钮走 IPC，自动模式下由 `chat.ts` 直接调用。
 *
 * 导出是为了让自动触发复用同一套「读库 → 重新解析 → 校验 → 开轮」，
 * 而不是另写一条只信事件内容的捷径：两条路径若各有一套规则，
 * 「界面上确认了、自动的是另一套」只是时间问题。
 */
export async function handleConfirmHandoff(
  db: Db,
  win: BrowserWindow,
  payload: ConfirmHandoffPayload,
  deps: HandoffIpcDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const targets = await resolveConfirmTargets(db, payload);
  if (!targets.ok) return { ok: false, error: targets.error };
  const { session, agents, target, from, handoff, messages } = targets;

  const startingRound = getChatSessionRound(db, payload.sessionId) + 1;
  const mode = normalizeSessionMode(payload.mode);
  // 有效上限要跟着会话走：用户手动解除过上限时，交接确认不能还按 10 轮拦
  const roundCap = effectiveRoundCap(getChatSessionRoundCapExtra(db, payload.sessionId));
  const capError = roundBudgetRejection(startingRound - 1, mode, roundCap);
  if (capError) return { ok: false, error: capError };

  const controller = deps.running.start(win.id, payload.sessionId);
  if (!controller) return { ok: false, error: '上一轮还在进行，请稍候或先停止' };

  // 确认轮的事件同样要归属到这条会话：用户切群时不能画进别的群
  const emitForSession = (target: BrowserWindow, e: ChatEvent) =>
    deps.emit(target, e, payload.sessionId);

  const permission = normalizeChatPermission(payload.permission);
  // 先记账再开跑：即使这一轮抛错，「这次交接已经发生过」也不该被抹掉
  appendChatHandoffLink(db, {
    sessionId: payload.sessionId,
    fromKey: from.key,
    toKey: target.key,
  });
  const mcp = await deps.prepareMcp(permission);

  // 确认轮同样是一整场运行：渲染层据此把暂停 / 收束按钮放回输入框
  // （自动接力时上一场故意没发 run-end，靠这对事件接续运行态）
  emitForSession(win, { type: 'run-start' });
  try {
    const summary = await runRound({
      win,
      db,
      sessionId: payload.sessionId,
      projectPath: payload.projectPath ?? null,
      speakers: [target],
      groupAgents: agents,
      history: messages,
      userInput: '',
      signal: controller.signal,
      permission,
      mode,
      round: startingRound,
      roundCap,
      handoff: { fromName: from.name, reason: handoff.reason, next: handoff.next },
      announcement: deps.announcementOf(db, session.group_id),
      mcp,
      emit: emitForSession,
    });
    if (!controller.signal.aborted) {
      reportConfirmRound(
        {
          db,
          win,
          sessionId: payload.sessionId,
          mode,
          round: startingRound,
          cap: roundCap,
          agents,
          emit: emitForSession,
        },
        summary,
      );
    }
    return { ok: true };
  } finally {
    deps.running.done(win.id);
    emitForSession(win, { type: 'run-end' });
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
