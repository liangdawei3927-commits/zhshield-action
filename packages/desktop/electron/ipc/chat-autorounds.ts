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
import { concludedOutcome, STOPPED_OUTCOME as STOPPED, type DiscussionOutcome } from '../../src/agent-chat/chat-discussion-outcome';
import { nextAutoRound } from '../../src/agent-chat/chat-autorun';
import {
  DEFAULT_CHAT_BUDGET,
  budgetBreaches,
  budgetNote,
  type BudgetBreach,
  type ChatBudgetLimits,
} from '../../src/agent-chat/chat-budget';
import {
  detectHandoffFromMessages,
  type HandoffLink,
  type HandoffProposal,
} from '../../src/agent-chat/chat-handoff';
import { shouldStopByConvergence, statementsOf } from '../../src/agent-chat/chat-converge';
import { roundPhase } from '../../src/agent-chat/chat-session-mode';
import { escalationForRound } from '../../src/agent-chat/discussion-escalate';
import { isHighRisk } from '../../src/agent-chat/discussion-high-risk';
import {
  pipelineProgressNote,
  pipelineStopAfter,
  tracksFileProgress,
  type VerdictSignal,
} from '../../src/agent-chat/chat-pipeline';
import type { TaskSignal } from '../../src/agent-chat/chat-task';
import { orderFromMessages } from '../../src/agent-chat/chat-order';
import { isAutoPermission } from '../../src/agent-chat/chat-permission';
import {
  profileProposalFromMessages,
  type ProfileProposal,
} from '../../src/agent-chat/chat-profile';
import type { ColdStartHooks } from '../../src/agent-chat/chat-cold-start';
import {
  checkConvergence,
  recordOutcomeOf,
  taskOf,
  verdictOf,
} from './chat-autorounds-signals';
import { runRound, type RoundOpts, type RoundSummary } from './chat-round';
import { markColdStartAsked, withStaffProfilePrompt } from './staff-round-prompt';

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
  /**
   * 本场讨论不自动升档（辩论 → 反驳）。
   *
   * 核实群专用：核实提示词要求「属实的问题给出修复方案」，而反驳档的规则是
   * 「不许提新方案」—— 自动升档会让核实群只剩互相证伪，永远给不出修复方案
   * （2026-12-08 现场：核实群第 9 轮仍在反驳，执行者只做只读分析）。
   */
  noEscalate?: boolean;
  /**
   * 群里是否至少有一个流水线席位（执行者 / 审查者 / 顾问）。
   *
   * 决定「讨论耗尽预算 / 墙钟时，要不要把结论转交流水线修复」。没有席位时转了也没人干，
   * 只能照旧停手 —— 与 `relayAutoHandoff` 判「目标在不在群里」是同一类前置条件。
   */
  canRepair?: boolean;
  /**
   * 自动模式下的交接触发（2026-12-06 用户要求）。
   *
   * 用户已在自动模式明确授权「Agent 自行决定改哪些文件、跑哪些命令」，
   * 此时再挂一张「确认交接」横幅，等于让用户为同一份授权点第二次头：
   * Codex 开发完 → Claude 测试 / 审查 / 合并推送这条主路径必须无人值守。
   *
   * 只在 `permission === 'auto'` 时调用；手动 / 规划档仍走横幅确认，
   * 那条「执行者交接必须人点头」的安全边界原样保留。
   */
  autoHandoff?: (proposal: HandoffProposal) => void;
};

/** 广播轮次指示（第 N 轮 + 阶段 + 本轮说明）；没有模式（旧调用方）时不发 */
function announceRound(
  opts: AutoDiscussionOpts,
  round: number,
  closing = false,
  note?: string,
): void {
  const { win, emit, mode } = opts;
  if (mode === undefined) return;
  emit(win, {
    type: 'round-phase',
    round,
    phase: closing ? 'closing' : roundPhase(mode, round),
    mode,
    note,
  });
}

/** 用户提前收束：补一轮只出三项的结论。不写 round_seq（它不占用户轮次） */
async function runClosingRound(
  opts: AutoDiscussionOpts,
  round: number,
  roundOpts: RoundOpts,
): Promise<RoundSummary> {
  announceRound(opts, round, true);
  return runRound({ ...roundOpts, userInput: '', round, autoTurn: true, closing: true });
}

/** 识别并把「为什么拒绝」播给用户；没有交接或校验不过都返回 null */
function proposeHandoff(
  opts: AutoDiscussionOpts,
  round: number,
  summary: RoundSummary,
): HandoffProposal | null {
  // 用全员名单校验：流水线的目标（审查者）不在本轮 speakers 里
  const d = detectHandoffFromMessages(
    summary.messages,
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
 * 这里先看「打转」，最后才是「无新增」—— 打转比收敛更该早停，
 * 而流水线停在验收通过（`stopByPipeline`），不由这里判。
 */
function terminalAction(
  opts: AutoDiscussionOpts,
  state: LoopState,
): 'no-progress' | 'converged' | undefined {
  // 流水线接这道打转刹车：它是一步一步写文件的档位，只认验收通过
  // 而没有别的刹车时，被只读约束卡住的执行步会无限复述同一个阻塞
  if (tracksFileProgress(opts.mode) && state.noProgress >= 2) return 'no-progress';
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
    { ...opts, mode: roundOpts.mode },
    round,
    false,
    roundOpts.mode === 'pipeline' ? pipelineProgressNote(state.verdict) : undefined,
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
  // 只有执行与流水线用这个刹车：讨论档一轮没产出可能是正常的一问一答
  const noProgress = tracksFileProgress(opts.mode)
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
    // 执行 / 流水线的「无进展刹车」：连续两步一个文件都没改，说明它在打转
    noProgress: tracksFileProgress(opts.mode) && opening.changedFiles === 0 ? 1 : 0,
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
}): Promise<DiscussionOutcome | null> {
  if (!opts.shouldConclude()) return null;
  if (hit.length > 0) {
    announceRound(opts, state.round, false, budgetNote(hit, limits));
    return STOPPED;
  }
  await runClosingRound(opts, state.round, roundOpts);
  // 用户主动点收束只是要结论，不自动转流水线：那是用户的决定，不是系统替他开工
  return STOPPED;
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

/**
 * 讨论因子预算 / 墙钟收手时，把已有结论转交流水线修复。
 *
 * ## 为什么必须有这一条
 *
 * 讨论档的自动转流水线此前**只有一条路**：连续两轮无新增、判定者确认收敛
 * （`handleTerminal` 的 `converged` 分支）。但真实的分析型讨论里，各家每轮都在
 * 补新数据（196→147→158 对……），判定者几乎永远说「有新增」，于是讨论一路续到
 * 预算 / 墙钟硬限，收手时只返回 `STOPPED`，永远走不到修复。2026-12-09 现场：
 * 核实群跑了 7 轮、花了十几美元、改了 0 个业务文件，用户连问「修复了没有」都只能
 * 得到「没修，一处没动」。
 *
 * 硬限的正确含义是「讨论该收手了」，不是「这件事到此为止」。群里有执行者席位时，
 * 收手就该把结论交给执行者接着干 —— 这正是用户说的「有系统和我决定吧」：轮数不设上限，
 * 但系统不能把「讨论的钱花完了」当成「任务完成了」。
 *
 * ## 两条边界
 *
 * 1. 只在**讨论档**（非 pipeline）生效：pipeline 本身就在修复，再转只会自接力成环。
 * 2. 必须有**可交接的结论**（最后一轮确有过发言），空讨论转过去只会让执行者空跑。
 *
 * 返回非 null 表示已决定转修复（调用方据此返回 `concludedOutcome`，由
 * `startAutoDiscussion` 的收尾把它接力进流水线）。
 */
function handoffOnLimit(opts: AutoDiscussionOpts, state: LoopState): DiscussionOutcome | null {
  if (!opts.canRepair) return null;
  if (opts.mode === undefined || opts.mode === 'pipeline') return null;
  const plan = statementsOf(state.summary.messages).join('\n\n').trim();
  if (plan === '') return null;
  announceRound(
    opts,
    state.round,
    false,
    '讨论预算 / 时长已到上限：结论已作为修复任务转交流水线，执行者开始修复',
  );
  return concludedOutcome(plan);
}

/**
 * 讨论档的三条终止（完成 / 打转 / 收敛）。返回非 null 表示已停。
 *
 * 收敛与另外两条不同：它不是「停下来等用户」，而是**补一轮收束、拿到方案
 * 原文**，交给调用方自动转进流水线（2026-12-08 用户要求）。所以这里要把
 * 方案文本带出去，不能只返回一个布尔。
 */
async function handleTerminal(
  opts: AutoDiscussionOpts,
  state: LoopState,
  roundOpts: RoundOpts,
): Promise<DiscussionOutcome | null> {
  const terminal = terminalAction(opts, state);
  if (terminal === 'no-progress') {
    announceRound(opts, state.round, false, NO_PROGRESS_NOTE);
    return STOPPED;
  }
  if (terminal === 'converged') {
    const closing = await runClosingRound(opts, state.round, roundOpts);
    const plan = statementsOf(closing.messages).join('\n\n').trim();
    if (plan === '') return STOPPED;
    announceRound(
      opts,
      state.round,
      false,
      '讨论已收敛：结论与方案已转交流水线，执行者开始修复，审查者随后验收',
    );
    return concludedOutcome(plan);
  }
  return null;
}

/**
 * 辩论档自动升级（M1）：本轮出现定向攻击或高风险 → 后续轮改用严格证伪(rebut)。
 *
 * 只辩论档参与 —— effectiveMode 仅「辩论→反驳」会升，其他档原样返回，波及面天然最小。
 * 抽成独立函数而不是循环里的闭包：闭包的两个分支会把 `runAutoDiscussion`
 * 的圈复杂度推过门禁阈值，而这段逻辑与循环本身无关（只读一轮产出、回写模式）。
 * ⚠ 这是唯一改真实多轮行为的主进程逻辑，需真机跑一轮辩论验证。
 */
function maybeEscalateDebate(
  opts: AutoDiscussionOpts,
  roundOpts: Pick<RoundOpts, 'mode'>,
  state: { done: boolean },
  summary: RoundSummary,
): void {
  if (opts.noEscalate || opts.mode !== 'debate' || state.done) return;
  const texts = summary.messages.filter((m) => m.kind === 'agent').map((m) => m.content);
  const esc = escalationForRound({
    texts,
    baseMode: 'debate',
    highRisk: texts.some((t) => isHighRisk(t)),
    escalatedOnce: false,
  });
  if (esc.mode !== 'rebut') return;
  state.done = true;
  roundOpts.mode = 'rebut';
  opts.emit(opts.win, { type: 'mode-escalated', mode: 'rebut' });
}

export async function runAutoDiscussion(opts: AutoDiscussionOpts): Promise<DiscussionOutcome> {
  // 交接上下文只属于开轮：自动续轮每轮重念「上一轮 X 交给你」会让模型反复重新开始
  const { startingRound, limits: limitsIn, clock, handoff: openingHandoff, ...roundOptsBase } = opts;
  const roundOpts: RoundOpts = {
    ...roundOptsBase,
    speakers: withStaffProfilePrompt(opts),
  };

  const escalated = { done: false };
  const { db, sessionId, signal } = opts;
  const limits = limitsIn ?? DEFAULT_CHAT_BUDGET;
  const now = clock ?? Date.now;
  const startedAt = now();

  announceRound(opts, startingRound);
  const opening = await runRound({ ...roundOpts, round: startingRound, autoTurn: false, handoff: openingHandoff });
  maybeEscalateDebate(opts, roundOpts, escalated, opening);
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
    // 收束优先于「该不该续」：用户点了收束，即使硬限已到也先把结论补出来。
    // 硬限优先于其他一切「还要不要再跑」的判断：预算/墙钟用尽时不再开新轮。
    const concluded = await handleConclude({ opts, state, hit, limits, roundOpts });
    if (concluded !== null) return concluded;
    if (hit.length > 0) {
      // 讨论耗尽预算 / 墙钟时，若群里有执行者席位，把结论转交流水线继续修复，
      // 而不是停在「讨论的钱花完了」就收工（见 `handoffOnLimit` 的取舍说明）
      const handoff = handoffOnLimit(opts, state);
      if (handoff !== null) return handoff;
      announceRound(opts, state.round, false, budgetNote(hit, limits));
      return STOPPED;
    }
    // 合法交接：停止自动续跑。自动模式下直接交给主进程开下一轮（无人值守
    // 流水线的主路径）；手动 / 规划档仍挂提案等用户点头。
    // 放在 terminal 之前是刻意的 —— 执行者自报 DONE 后交接给审查者，
    // 正是这个功能的主路径，不能被 done 提前吞掉。
    if (state.handoff) {
      if (opts.autoHandoff && isAutoPermission(opts.permission)) {
        opts.autoHandoff(state.handoff);
        return STOPPED;
      }
      opts.emit(opts.win, { type: 'handoff-proposed', proposal: state.handoff });
      return STOPPED;
    }
    // 流水线结束于「验收通过」而不是「收敛」：只认结构化标记
    if (stopByPipeline(opts, state)) return STOPPED;
    const terminal = await handleTerminal(opts, state, roundOpts);
    if (terminal !== null) return terminal;
    const action = nextAutoRound({
      mode: opts.mode,
      rounds: state.round,
      aborted: signal.aborted,
      allFailed: state.summary.allFailed,
    });
    if (action === 'stop') return STOPPED;

    const next = await advanceOneRound(opts, roundOpts, state);
    if (next === undefined) return STOPPED;
    maybeEscalateDebate(opts, roundOpts, escalated, next.summary);
    state = next;
  }
}
