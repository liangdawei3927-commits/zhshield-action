/**
 * 自动续跑与收束的驱动（主进程侧）。
 *
 * 判定逻辑在 `src/agent-chat/`（纯函数，可单测）；这里只按结论开轮、
 * 把轮次落库、并在用户停止时立刻收手。
 *
 * ## 什么时候停（四条，任一成立即停）
 *
 * 1. 用户点了收束 → 补一轮只出三项结论的收束轮
 * 2. 用户点了中止 → abort，半截作废、不出结论
 * 3. 连续两轮「无新增论据」→ 提前收（需求稿第二节）
 * 4. 到达 10 轮硬顶 → 最后一轮本身就是收束轮
 *
 * ## 为什么轮次写库放在**每轮收尾之后**
 *
 * 写库的唯一时机是「本轮全员发言均已落库」。写早了会把没跑完的轮次记成已完成
 * （上限被提前耗尽，用户少看两轮）；等整个循环结束再写，则中途崩溃后轮次归零，
 * 恢复后又能白跑 10 轮。每轮写一次是唯一两头都能兜住的位置。
 *
 * ## 收束与中止是两条路
 *
 * - **收束**：不打断当前轮，等它跑完后**再补一轮**只出三项结论的收束轮。
 *   用户点「停止」多半是想保住已经等到的内容，直接 abort 会把它们全丢掉。
 * - **中止**：abort 当前轮，半截发言作废、不出结论。
 *
 * ## 判定不出来时不提前停
 *
 * 没有中立模型可用、判定调用失败、回复格式跑偏，一律按「本轮有新增」处理。
 * 代价是多跑几轮到硬顶；反过来（判不了就当无新增）会提前掐断一场真在收敛的辩论，
 * 而那才是这个功能要防的事。
 */
import { setChatSessionRound } from '@zh/db';
import { nextAutoRound } from '../../src/agent-chat/chat-autorun';
import {
  DEFAULT_CHAT_BUDGET,
  budgetBreaches,
  budgetNote,
  type BudgetBreach,
  type ChatBudgetLimits,
} from '../../src/agent-chat/chat-budget';
import {
  namedChain,
  parseHandoff,
  validateHandoff,
  type HandoffLink,
  type HandoffProposal,
} from '../../src/agent-chat/chat-handoff';
import {
  needsConvergenceJudge,
  repeatedAgainst,
  shouldStopByConvergence,
  statementsOf,
} from '../../src/agent-chat/chat-converge';
import { CHAT_MAX_ROUNDS, roundPhase } from '../../src/agent-chat/chat-session-mode';
import {
  parseVerdict,
  pipelineProgressNote,
  pipelineStopAfter,
  type VerdictSignal,
} from '../../src/agent-chat/chat-pipeline';
import { parseTaskSignal, type TaskSignal } from '../../src/agent-chat/chat-task';
import type { ChatAgent, ChatMessage } from '../../src/agent-chat/chat-core';
import { orderFromMessages } from '../../src/agent-chat/chat-order';
import {
  profileProposalFromMessages,
  type ProfileProposal,
} from '../../src/agent-chat/chat-profile';
import type { ColdStartHooks } from '../../src/agent-chat/chat-cold-start';
import { runVerdict } from './chat-judge';
import { runRound, type RoundOpts, type RoundSummary } from './chat-round';
import { markColdStartAsked, withStaffProfilePrompt } from './staff-round-prompt';
import { recordRoundOutcomeFromMarks } from './chat-round-summary';

export type AutoDiscussionOpts = Omit<RoundOpts, 'round' | 'autoTurn' | 'closing'> &
  ColdStartHooks & {
    /** 检测到档案提案时回调（主进程用它落审计；测试可不传） */
    onProfileProposal?: (proposal: ProfileProposal) => void;
  /**
   * 用户触发轮的序号：取「已落库轮次」与「用户发言条数」的大者 + 1。
   *
   * 取大者是为了兼容 020 迁移之前的旧会话：那些会话 `round_seq` 是 0，
   * 但用户已经聊过若干轮，按 0 算会把它们重置回第 1 轮。
   */
  startingRound: number;
  /** 用户是否已请求收束；每轮收尾后查一次 */
  shouldConclude: () => boolean;
  /**
   * 本场讨论的预算与墙钟硬限；缺省用 `DEFAULT_CHAT_BUDGET`。
   *
   * 放在调用方（而不是写死在循环里）是为了让测试用小上限验证
   * 「到了上限真的停」，而不必真的花掉 5 美元。
   */
  limits?: ChatBudgetLimits;
  /** 可注入时钟（测试墙钟用）；缺省 `Date.now` */
  clock?: () => number;
  /** 本场讨论已发生的交接边（防环与上限用），由主进程的内存表传入 */
  handoffChain?: readonly HandoffLink[];
  /**
   * 判定者不可用时是否启用「重复度规则」降级（C4）。
   *
   * 默认关闭：旧行为是判不出来就跑到硬顶，规则只是**可选**的第二道刹车。
   * 发送路径显式传 true 才生效；传 false 或不传即回到旧行为。
   */
  ruleConvergence?: boolean;
};

/** 广播轮次指示（第 N/有效上限 轮 + 阶段 + 本轮说明）；没有模式（旧调用方）时不发 */
function announceRound(
  opts: AutoDiscussionOpts,
  round: number,
  closing = false,
  note?: string,
): void {
  const { win, emit, mode } = opts;
  if (mode === undefined) return;
  // 上限取有效值（硬顶 + 手动解除的额度）：徽标上的分母若还写 10，
  // 用户点了「再续 10 轮」之后会看到「第 11/10 轮」，等于告诉他自己续的没用
  const cap = opts.roundCap ?? CHAT_MAX_ROUNDS;
  emit(win, {
    type: 'round-phase',
    round,
    cap,
    phase: closing ? 'closing' : roundPhase(mode, round, cap),
    mode,
    note,
  });
}

/** 用户提前收束：补一轮只出三项的结论。不写 round_seq（它不占用户轮次） */
async function runClosingRound(
  opts: AutoDiscussionOpts,
  round: number,
  roundOpts: RoundOpts,
): Promise<void> {
  announceRound(opts, round, true);
  await runRound({ ...roundOpts, userInput: '', round, autoTurn: true, closing: true });
}

/** 本轮最后一段有效发言（执行者自报 / 审查者验收标记都在它末尾） */
/** 本轮最后一条有效发言的整条消息（自报标记与交接标记都在它末尾） */
function lastMessageOf(messages: readonly ChatMessage[]): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m.failed && m.content.trim() !== '') return m;
  }
  return undefined;
}

/** 只要正文：标记解析的入参。基于 `lastMessageOf`，两处不会各判一套「有效」 */
export function lastStatementOf(messages: readonly ChatMessage[]): string {
  return lastMessageOf(messages)?.content ?? '';
}

/**
 * 从一轮的总结里识别交接提案。
 *
 * 返回 null = 没有交接；`{ ok:false }` = 写了标记但校验不过（不产生任何动作，
 * 调用方按普通轮次继续）；`{ ok:true }` = 合法提案，交给界面确认。
 *
 * 导出给 `chat.ts` 的确认流复用：两条路径必须用同一套解析与校验，
 * 否则「界面上确认了、主进程却按另一套规则放行」只是时间问题。
 */
export function detectHandoffFromSummary(
  summary: RoundSummary,
  speakers: readonly ChatAgent[],
  chain: readonly HandoffLink[] = [],
): { ok: true; proposal: HandoffProposal } | { ok: false; reason: string } | null {
  const msg = lastMessageOf(summary.messages);
  if (!msg) return null;
  const handoff = parseHandoff(msg.content);
  if (!handoff) return null;
  const from = speakers.find((s) => s.key === msg.agentKey);
  if (!from) return null;

  const decision = validateHandoff({ handoff, from, agents: speakers, chain });
  if (!decision.ok) return { ok: false, reason: decision.reason };
  return {
    ok: true,
    proposal: {
      fromKey: from.key,
      fromName: from.name,
      targetKey: decision.target.key,
      targetName: decision.target.name,
      reason: handoff.reason,
      next: handoff.next,
      requiresConfirm: decision.requiresConfirm,
      // 已发生的链一起下发：用户要能看出这是第几次交接、有没有来回绕
      chain: namedChain(chain, speakers),
    },
  };
}

/** 识别并把「为什么拒绝」播给用户；没有交接或校验不过都返回 null */
function proposeHandoff(
  opts: AutoDiscussionOpts,
  round: number,
  summary: RoundSummary,
): HandoffProposal | null {
  // 用全员名单校验：流水线的目标（审查者）不在本轮 speakers 里
  const d = detectHandoffFromSummary(
    summary,
    opts.groupAgents ?? opts.speakers,
    opts.handoffChain ?? [],
  );
  if (d === null) return null;
  if (!d.ok) {
    announceRound(opts, round, false, `交接被拒绝：${d.reason}，按普通轮次继续`);
    return null;
  }
  return d.proposal;
}

/**
 * 执行档：读执行者自报的 `TASK: DONE / CONTINUE`。
 *
 * 解析不出来按「未完成」：宁可多跑一轮，也不能把一个改了半截的任务
 * 当成已完成收工（见 chat-task.ts 的取舍说明）。
 */
function taskOf(summary: RoundSummary): TaskSignal {
  return parseTaskSignal(lastStatementOf(summary.messages));
}

/** 流水线的验收结论；其他档不做这件事（它们的结束条件与验收无关） */
function verdictOf(opts: AutoDiscussionOpts, summary: RoundSummary): VerdictSignal {
  return opts.mode === 'pipeline'
    ? parseVerdict(lastStatementOf(summary.messages))
    : { kind: 'unknown' };
}

/** 把这一轮的自报结论落进摘要卡（细节与取舍见 `chat-round-summary.ts`） */
function recordOutcomeOf(
  opts: AutoDiscussionOpts,
  summary: RoundSummary,
  extraCostUsd: number,
): void {
  recordRoundOutcomeFromMarks({
    db: opts.db,
    roundId: summary.roundId,
    mode: opts.mode,
    lastStatement: lastStatementOf(summary.messages),
    aborted: opts.signal.aborted,
    extraCostUsd,
  });
}

/**
 * 本轮是否「无新增论据」+ 给用户看的一句话说明。
 *
 * 判定不出来一律当有新增（见文件头最后一段）。说明走 `round-phase` 的
 * `note` 而不是 `error`：判定结论是过程信息，不是故障，红色错误条会让用户
 * 以为出了问题。它也是「为什么提前停了」的唯一解释来源，必须能看到。
 */
async function checkConvergence(
  opts: AutoDiscussionOpts,
  round: number,
  summary: RoundSummary,
  prior?: RoundSummary,
): Promise<{ noNew: boolean; note?: string; costUsd: number }> {
  if (!needsConvergenceJudge(opts.mode) || round >= (opts.roundCap ?? CHAT_MAX_ROUNDS)) {
    return { noNew: false, costUsd: 0 };
  }
  // needsConvergenceJudge 只接受 string，这里再显式收窄一次，避免 as 断言
  if (opts.mode !== 'debate' && opts.mode !== 'rebut') return { noNew: false, costUsd: 0 };
  const verdict = await runVerdict({
    db: opts.db,
    sessionId: opts.sessionId,
    mode: opts.mode,
    messages: summary.messages,
    speakerProviders: opts.speakers.map((s) => s.provider),
    projectPath: opts.projectPath,
    signal: opts.signal,
  });
  if (verdict === null) {
    // C4 规则降级：没有中立判定者时，只有「本轮每条发言都几乎逐字重复上一轮」
    // 才算无新增。默认关闭（见 AutoDiscussionOpts.ruleConvergence），
    // 避免把旧行为「判不出来就跑满硬顶」悄悄改掉。
    if (opts.ruleConvergence === true && prior) {
      const rule = repeatedAgainst(statementsOf(summary.messages), statementsOf(prior.messages));
      if (rule.repeated) {
        return {
          noNew: true,
          costUsd: 0,
          note: `本轮未做收敛判定：没有可用的中立模型；${rule.reason}，按重复度规则收束`,
        };
      }
    }
    return {
      noNew: false,
      costUsd: 0,
      note: '本轮未做收敛判定：没有可用的中立模型，将与硬顶一起兜底',
    };
  }
  return {
    noNew: !verdict.hasNewEvidence,
    // 判定确实花了钱；预算硬限必须把它算进去，否则每轮都判定的会话会低估成本
    costUsd: verdict.costUsd ?? 0,
    note: verdict.hasNewEvidence
      ? `本轮有新增：${verdict.reason}`
      : `本轮无新增：${verdict.reason}`,
  };
}

/** 执行档「打转」时给用户的解释 */
const NO_PROGRESS_NOTE =
  '连续两步没有改动任何文件，已停下：请把任务拆小，或直接在消息里告诉它下一步做什么';

/**
 * 一轮跑完后的滚动状态。
 *
 * 主循环只做「再来一轮 / 收尾 / 收工」的决定，状态怎么变交给 `advanceOneRound`，
 * 免得一个函数同时背着判定、落库、广播三件事（曾因此圈复杂度到 19）。
 */
interface LoopState {
  round: number;
  summary: RoundSummary;
  task: TaskSignal;
  /** 执行档连续「没改动任何文件」的步数 */
  noProgress: number;
  /** 连续「无新增论据」的轮数 */
  noNewStreak: number;
  /** 本场讨论已花掉的费用（发言 + 收敛判定）；预算硬限据此判断 */
  spentUsd: number;
  /** 本轮提出的合法交接；非 null 时停止自动续跑，等用户确认 */
  handoff: HandoffProposal | null;
  /** 流水线：本轮审查者给出的验收结论 */
  verdict: VerdictSignal;
}

/** 把本轮的收敛结论并进连击数，顺带把「为什么这样判」播给用户 */
function absorbConvergence(
  opts: AutoDiscussionOpts,
  round: number,
  check: { noNew: boolean; note?: string },
  streak: number,
): number {
  if (check.note !== undefined) announceRound(opts, round, false, check.note);
  return check.noNew ? streak + 1 : 0;
}

/**
 * 每轮开跑前的终止判定；返回 undefined 表示还能再跑一轮。
 *
 * 顺序有意如此：用户收束在调用方先判（它连第一条都要能拦住）；
 * 这里先看「执行者自报完成」，再看「打转」，最后才是「无新增」——
 * 自报完成比收敛更确定，打转比收敛更该早停。
 */
function terminalAction(
  opts: AutoDiscussionOpts,
  state: LoopState,
): 'done' | 'no-progress' | 'converged' | undefined {
  if (opts.mode === 'execute' && state.task.status === 'done') return 'done';
  if (opts.mode === 'execute' && state.noProgress >= 2) return 'no-progress';
  if (shouldStopByConvergence(state.noNewStreak)) return 'converged';
  return undefined;
}

/**
 * 本轮若有合法档案提案 / 拟令，挂给界面等用户处理。
 *
 * 两者同一次扫描完成：都是「参谋发言末尾的结构化出口」，都只认参谋本人
 * （`staffAgentKey` 缺省 = 项目群，不产生任何提案）。档案提案要用户点确认
 * 才写盘；拟令只是给界面上一条可复制的指令，主进程不发 IPC、不跨群开轮
 * （签发权在用户手里，见 `chat-order.ts`）。
 */
function announceStaffOutputs(opts: AutoDiscussionOpts, summary: RoundSummary): void {
  if (!opts.staffAgentKey) return;
  const proposal = profileProposalFromMessages(summary.messages, {
    staffAgentKey: opts.staffAgentKey,
  });
  if (proposal) {
    opts.emit(opts.win, { type: 'profile-proposal', profileProposal: proposal });
    opts.onProfileProposal?.(proposal);
  }
  const order = orderFromMessages(summary.messages, { staffAgentKey: opts.staffAgentKey });
  if (order) opts.emit(opts.win, { type: 'staff-order', order });
}

/** 再跑一轮并返回新状态；被中止时返回 undefined（半截轮次不写库） */
async function advanceOneRound(
  opts: AutoDiscussionOpts,
  roundOpts: RoundOpts,
  state: LoopState,
): Promise<LoopState | undefined> {
  const round = state.round + 1;
  // 流水线的「为什么还要再跑」挂在开轮指示上：同一轮不再另发一条 round-phase
  announceRound(
    opts,
    round,
    false,
    opts.mode === 'pipeline' ? pipelineProgressNote(state.verdict) : undefined,
  );
  const summary = await runRound({
    ...roundOpts,
    userInput: '',
    round,
    autoTurn: true,
    // 执行档要把上一轮自报的「下一步」带进这一轮，否则模型会从头再来
    taskNextStep: state.task.nextStep,
  });
  if (opts.signal.aborted) return undefined;
  announceStaffOutputs(opts, summary);
  setChatSessionRound(opts.db, opts.sessionId, round);
  const task = taskOf(summary);
  // 只有执行档用这个刹车：讨论档一轮没产出可能是正常的一问一答
  const noProgress =
    opts.mode === 'execute'
      ? summary.changedFiles === 0
        ? state.noProgress + 1
        : 0
      : state.noProgress;
  // 有交接就不再花一次收敛判定的钱：这一轮已经确定要停下来等用户确认
  const handoff = proposeHandoff(opts, round, summary);
  const check = handoff
    ? { noNew: false, costUsd: 0 }
    : await checkConvergence(opts, round, summary, state.summary);
  // 结论回写摘要：`TASK:` / `VERDICT:` 只有策略层解析得出来（执行器收尾时
  // 还不知道要不要再跑一轮），所以这里补。收敛判定者的花费也一并算进这一轮，
  // 否则卡片上的钱少于真实账单
  recordOutcomeOf(opts, summary, check.costUsd);
  // 验收结论只解析一次：回写与循环状态用的是同一个值，
  // 两处各 parse 一遍会让「卡片说通过、循环说没通过」成为可能
  const verdict = verdictOf(opts, summary);
  return {
    round,
    summary,
    task,
    noProgress,
    noNewStreak: absorbConvergence(opts, round, check, state.noNewStreak),
    spentUsd: state.spentUsd + summary.costUsd + check.costUsd,
    handoff,
    verdict,
  };
}

/** 首轮跑完后的起步状态 */
interface OpeningState {
  opts: AutoDiscussionOpts;
  round: number;
  opening: RoundSummary;
  firstCheck: { noNew: boolean; costUsd: number };
  handoff: HandoffProposal | null;
}

/**
 * 首轮的收尾：滚动状态 + 结论回写。
 *
 * 「循环只关心现在处在哪一步、还剩多少」，回写摘要只是顺带的一步。
 * 抽出来是为了让 `runAutoDiscussion` 只表达「开轮 → 循环」这两步 ——
 * 那里已经有预算、收束、交接、流水线四条终止线。
 *
 * 首轮在循环之外，续跑轮走 `advanceOneRound` —— **两处都要回写**，
 * 漏了首轮的话「用户发的第一句」那张卡永远没有结论。
 */
function initialState({ opts, round, opening, firstCheck, handoff }: OpeningState): LoopState {
  recordOutcomeOf(opts, opening, firstCheck.costUsd);
  return {
    round,
    summary: opening,
    task: taskOf(opening),
    // 执行档的「无进展刹车」：连续两步一个文件都没改，说明它在打转
    noProgress: opts.mode === 'execute' && opening.changedFiles === 0 ? 1 : 0,
    noNewStreak: absorbConvergence(opts, round, firstCheck, 0),
    spentUsd: opening.costUsd + firstCheck.costUsd,
    handoff,
    verdict: verdictOf(opts, opening),
  };
}

/**
 * 用户点了收束：先过硬限，再补一轮只出三项的结论。返回 true 表示已处理。
 *
 * 硬限优先于收束：预算 / 墙钟已用尽时连收束轮也不补，否则「硬上限」
 * 会被用户点一次停止就突破，等于上限不存在。
 */
async function handleConclude({
  opts,
  state,
  hit,
  limits,
  roundOpts,
}: {
  opts: AutoDiscussionOpts;
  state: LoopState;
  hit: readonly BudgetBreach[];
  limits: ChatBudgetLimits;
  roundOpts: RoundOpts;
}): Promise<boolean> {
  if (!opts.shouldConclude()) return false;
  if (hit.length > 0) {
    announceRound(opts, state.round, false, budgetNote(hit, limits));
    return true;
  }
  await runClosingRound(opts, state.round, roundOpts);
  return true;
}

/**
 * 流水线的终止判定：验收通过就停。返回 true 表示已停。
 *
 * 不按步数判停（见 `pipelineStopAfter`）：任务跑到验收通过为止，来回打转
 * 由用户点停止与预算 / 墙钟兜底。
 *
 * 「为什么还要再跑」不在这里播：它挂在下一轮开跑的那条轮次指示上
 * （见 `advanceOneRound`），免得同一轮发出两条 round-phase。
 */
function stopByPipeline(opts: AutoDiscussionOpts, state: LoopState): boolean {
  if (opts.mode !== 'pipeline') return false;
  const stop = pipelineStopAfter(state.verdict);
  if (!stop.stop) return false;
  announceRound(opts, state.round, false, stop.reason);
  return true;
}

/** 讨论档的三条终止（完成 / 打转 / 收敛）。返回 true 表示已停 */
async function handleTerminal(
  opts: AutoDiscussionOpts,
  state: LoopState,
  roundOpts: RoundOpts,
): Promise<boolean> {
  const terminal = terminalAction(opts, state);
  if (terminal === 'done') return true;
  if (terminal === 'no-progress') {
    announceRound(opts, state.round, false, NO_PROGRESS_NOTE);
    return true;
  }
  if (terminal === 'converged') {
    await runClosingRound(opts, state.round, roundOpts);
    return true;
  }
  return false;
}

export async function runAutoDiscussion(opts: AutoDiscussionOpts): Promise<void> {
  const { startingRound, limits: limitsIn, clock, ...roundOptsBase } = opts;
  const roundOpts: RoundOpts = {
    ...roundOptsBase,
    speakers: withStaffProfilePrompt(opts),
  };
  const { db, sessionId, signal } = opts;
  const limits = limitsIn ?? DEFAULT_CHAT_BUDGET;
  const now = clock ?? Date.now;
  const startedAt = now();

  announceRound(opts, startingRound);
  const opening = await runRound({ ...roundOpts, round: startingRound, autoTurn: false });
  // 被用户中止的轮次不算完成：它可能只落了几家的发言，记进去会让
  // 「10 轮封顶」提前耗尽，用户少看几轮
  if (!signal.aborted) setChatSessionRound(db, sessionId, startingRound);
  if (!signal.aborted) announceStaffOutputs(opts, opening);
  await markColdStartAsked({ ...opts, opening });

  const handoff = proposeHandoff(opts, startingRound, opening);
  const firstCheck = handoff
    ? { noNew: false, costUsd: 0 }
    : await checkConvergence(opts, startingRound, opening);
  let state = initialState({ opts, round: startingRound, opening, firstCheck, handoff });

  /** 当前已触发的硬限；空数组表示还能再开一轮 */
  const breachesOf = (s: LoopState): BudgetBreach[] =>
    budgetBreaches({ spentUsd: s.spentUsd, elapsedMs: now() - startedAt }, limits);

  for (;;) {
    const hit = breachesOf(state);
    // 收束优先于「该不该续」：交流档一轮即止，但用户点了收束仍要出三项结论。
    // 而硬限优先于收束：预算/墙钟已用尽时连收束轮也不补，否则「硬上限」
    // 会被用户点一次停止就突破，等于上限不存在。
    if (await handleConclude({ opts, state, hit, limits, roundOpts })) return;
    // 硬限优先于一切「还要不要再跑」的判断：预算/墙钟用尽时，连交接也不能开新轮
    if (hit.length > 0) {
      announceRound(opts, state.round, false, budgetNote(hit, limits));
      return;
    }
    // 合法交接：停止自动续跑，把「要不要花下一轮的钱」交给用户确认。
    // 放在 terminal 之前是刻意的 —— 执行者自报 DONE 后交接给审查者，
    // 正是这个功能的主路径，不能被 done 提前吞掉。
    if (state.handoff) {
      opts.emit(opts.win, { type: 'handoff-proposed', proposal: state.handoff });
      return;
    }
    // 流水线结束于「验收通过」而不是「收敛」：只认结构化标记
    if (stopByPipeline(opts, state)) return;
    if (await handleTerminal(opts, state, roundOpts)) return;
    const action = nextAutoRound({
      mode: opts.mode,
      rounds: state.round,
      cap: opts.roundCap,
      aborted: signal.aborted,
      allFailed: state.summary.allFailed,
    });
    if (action === 'stop') return;

    const next = await advanceOneRound(opts, roundOpts, state);
    if (next === undefined) return;
    state = next;
  }
}
