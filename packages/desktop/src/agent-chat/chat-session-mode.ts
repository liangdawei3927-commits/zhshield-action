/**
 * 群聊会话模式：交流 / 辩论 / 反驳（三档）与轮次上限。
 *
 * ## 为什么要换掉「并发 / 串行」二档
 *
 * 并发与串行描述的是**调度方式**（同时答 vs 后者看前者），不是**这一轮在干什么**。
 * 用户真正要区分的是「给我结论」「把分歧摆出来」「只找漏洞」，这三档各有不同的
 * 输出约束与结束条件；只换名字不换约束的话，三档观感上完全一样。
 *
 * 调度由模式推导：辩论必须看到同轮前者的立场才能挑漏洞，故串行；
 * 交流与反驳并发即可 —— 反驳针对的是**历史里已有**的主张，不需要看同轮。
 *
 * ## 为什么轮次上限用「历史里用户发言条数」算
 *
 * 每一条用户发言就是一轮。数历史不需要额外存字段，会话重新打开、换机器
 * 都能算出一致的轮次，也不会因为重启而把已经聊了 9 轮的会话重置成第 1 轮。
 *
 * ## 三档的默认轮次与上限不是一回事
 *
 * 默认轮次是**建议**：到这个轮数还没收敛，后面基本只剩重复，提示词会要求
 * 「只补新论据，没有就明说已收敛」。上限 10 是**硬顶**：到了就是收束轮，
 * 按需求稿第五节固定产出三项。把建议当上限会让辩论在第 3 轮被硬掐断，
 * 把上限当建议则会让一场没有收敛的辩论无限拖长。
 */
import { normalizeChatAgentRole } from './chat-role';

/**
 * 五档会话模式：交流 / 辩论 / 反驳 / 执行 / 流水线。
 *
 * 前三档都在「讨论」，第四档「执行」是唯一会改文件的一档：指定一个主理人
 * 直接干到任务完成，其他人默认沉默。用户 2026-11-28 的要求是「像 IDE 里那样，
 * 一个任务自己直接干完」—— 讨论模式给不了这个，因为它每轮只要求每家说一段。
 *
 * 第五档「流水线」补的是执行档的缺口：执行者自报完成后**没人验收**。
 * 它按交接顺序让执行者干完、审查者只读验收，结束于「验收通过」而不是
 * 「收敛」—— 这是需求稿第五节对「模式的区别在结束条件」的延伸。
 */
export type ChatSessionMode = 'exchange' | 'debate' | 'rebut' | 'execute' | 'pipeline';

/** 缺档：交流（最省时的一档，默认不逼模型互相挑） */
export const DEFAULT_CHAT_SESSION_MODE: ChatSessionMode = 'exchange';

/** 一轮 = 一条用户发言；10 轮是**总轮次**硬顶，不是每档各 10 轮 */
export const CHAT_MAX_ROUNDS = 10;

/**
 * 手动解除上限时，一次续上的轮次数（迁移 026）。
 *
 * 为什么是「按步续」而不是「一解除即无限」：硬顶挡的是「停不下来地烧钱」，
 * 一个永久开关会把这道护栏整块拆掉。按步续费让用户每次都能明确地为
 * 「再聊十轮」买单，也保留了「续两次就够了吧」的自我提醒。
 *
 * 取与 `CHAT_MAX_ROUNDS` 同一个数：用户心里那把尺就是「再聊十轮」，
 * 换成 5 或 20 都会让「第几轮 / 还能聊几轮」变成一道要现算的题。
 */
export const CHAT_ROUND_EXTEND_STEP = CHAT_MAX_ROUNDS;

/**
 * 有效轮次上限：硬顶 + 本会话手动解除得到的额外额度。
 *
 * 入参取 `unknown` 而不是 `number`：它来自数据库列（脏库 / 回滚后的旧文件
 * 都可能给出 `null` / `undefined` / 负数）。脏值一律归零 —— 算错了方向是
 * 「上限比预期的还小」，那会让一个正常的话题在第 10 轮之后寸步难行。
 */
export function effectiveRoundCap(extra: unknown): number {
  const n = typeof extra === 'number' && Number.isFinite(extra) ? Math.floor(extra) : 0;
  return CHAT_MAX_ROUNDS + (n > 0 ? n : 0);
}

/**
 * 执行档的步数上限。
 *
 * 执行档不套用讨论的 10 轮封顶：10 轮封顶是为「别吵不完」设的，而任务是
 * 干完才算完 —— 一个需要改十几个文件的任务跑 12 步很正常，在第 10 步
 * 强行收束等于半途而废（用户 2026-11-28 的原话：「执行模式下不应该受轮巡限制」）。
 *
 * 40 步不是产品约束，是**死循环保险**：正常任务 5–15 步收口；到 40 步还
 * 没报完成，多半是任务没拆清楚或模型在打转，这时停下来让用户拆任务，
 * 比继续烧钱更有用。
 */
export const CHAT_EXECUTE_MAX_STEPS = 40;

/** 本档建议轮次：超过即进入「只补新论据」阶段，而不是硬停 */
export const CHAT_MODE_DEFAULT_ROUNDS: Readonly<Record<ChatSessionMode, number>> = {
  exchange: 3,
  debate: 5,
  rebut: 3,
  // 执行档按「任务轮」数：一轮 = 执行者干一段 + 自报是否完成。5 轮够修完
  // 一个中等目标；再多通常是任务没拆清楚，提示词会要求它先收敛目标
  execute: 5,
  // 流水线按「交接步」数：执行 → 验收 → 退回修补 → 再验收，4 步覆盖一次
  // 完整的「干完并被验过」；超过通常是任务本身没拆清楚
  pipeline: 4,
};

/** 三档的顺序：界面胶囊与递进轮转共用这一份，避免两处顺序漂移 */
export const CHAT_SESSION_MODES: readonly ChatSessionMode[] = [
  'exchange',
  'debate',
  'rebut',
  'execute',
  'pipeline',
];

const MODES = CHAT_SESSION_MODES;

/** 脏值一律归一化到默认档：持久化/跨版本读回来的值不可信 */
export function normalizeSessionMode(value: unknown): ChatSessionMode {
  return MODES.includes(value as ChatSessionMode)
    ? (value as ChatSessionMode)
    : DEFAULT_CHAT_SESSION_MODE;
}

/** 界面显示名 */
export function chatModeLabel(mode: ChatSessionMode): string {
  if (mode === 'debate') return '辩论';
  if (mode === 'rebut') return '反驳';
  if (mode === 'execute') return '执行';
  if (mode === 'pipeline') return '流水线';
  return '交流';
}

/** 悬停说明：写清「这一档允许做什么」，而不是只重复名字 */
export function chatModeHint(mode: ChatSessionMode): string {
  if (mode === 'debate') {
    return '辩论：各自立论并挑对方漏洞；漏洞要给出反例/数据，讲不清的当没提';
  }
  if (mode === 'rebut') return '反驳：只找问题和证伪路径，不许提新方案';
  if (mode === 'execute') {
    return '@ 一个 Agent 由它直接改文件、跑命令、自检，干到任务完成；其他人默认不发言';
  }
  if (mode === 'pipeline') {
    return '流水线：执行者干完 → 交接给审查者只读验收；任一时刻只有一个人在写，结束于验收通过';
  }
  return '交流：只出结论和下一步，不互相挑毛病';
}

/**
 * 换话题 / 新建话题时的模式回落：执行档降回交流，其余不动。
 *
 * 执行档是唯一会改文件的一档，且它会顺带把权限抬到「手动」。换话题时
 * 权限已被强制退回规划，模式若还停在「执行」，界面就会出现「执行 + 规划」
 * 这种自相矛盾的组合，下一句话直接空转。另外三档只是讨论，跨话题继承无害。
 */
export function modeOnSessionSwitch(mode: ChatSessionMode): ChatSessionMode {
  return mode === 'execute' || mode === 'pipeline' ? DEFAULT_CHAT_SESSION_MODE : mode;
}

/**
 * 是否走串行调度：辩论要看到同轮前者，流水线任一时刻只允许一个发言人在写。
 *
 * 流水线串行不是为了「看前者」，而是**写互斥**：执行者与审查者若并发，
 * 审查者读到的是改了一半的工作区，验收结论没有意义。
 */
export function chatModeSerial(mode: ChatSessionMode): boolean {
  return mode === 'debate' || mode === 'pipeline';
}

/**
 * 递进轮转的档位顺序：交流 → 辩论 → 反驳 → 执行。
 *
 * **不含流水线**：它不是「执行档的下一步」，而是另一种工作方式（多了验收），
 * 由用户直接选。把它排进递进，会让自动轮转在某档跑完后悄悄换成一个用户
 * 没选过的档位；而流水线本来就需要执行者与审查者配合才成立。
 */
const PROGRESSION: readonly ChatSessionMode[] = ['exchange', 'debate', 'rebut', 'execute'];

/**
 * 递进到下一档。
 *
 * 末档之后返回 null —— 该进收束轮，**不回环到交流**。回环会让「最后一轮」
 * 伪装成一次普通交流，用户看到的最后一条消息既不是结论也不是分歧清单。
 */
export function advanceSessionMode(mode: ChatSessionMode): ChatSessionMode | null {
  const i = PROGRESSION.indexOf(mode);
  return i < 0 ? null : (PROGRESSION[i + 1] ?? null);
}

/** 轮次所处的阶段：正常 / 超出建议轮次 / 收束轮 */
export type RoundPhase = 'normal' | 'overdue' | 'closing';

export function roundPhase(
  mode: ChatSessionMode,
  round: number,
  cap: number = CHAT_MAX_ROUNDS,
): RoundPhase {
  // 执行档没有「收束轮」：中途收束只会打断还没做完的改动。它只有
  // 「正常 / 超过建议步数」两种状态，结束由执行者自报 DONE 或用户停止决定。
  if (mode === 'execute') {
    return round > CHAT_MODE_DEFAULT_ROUNDS.execute ? 'overdue' : 'normal';
  }
  // 流水线同样不设收束轮：验收结论由审查者给出，塞一轮「三项收束」进去
  // 会让用户分不清这是验收意见还是系统强行总结
  if (mode === 'pipeline') {
    return round > CHAT_MODE_DEFAULT_ROUNDS.pipeline ? 'overdue' : 'normal';
  }
  if (isRoundCapReached(round, cap)) return 'closing';
  if (round > CHAT_MODE_DEFAULT_ROUNDS[mode]) return 'overdue';
  return 'normal';
}

/** 全部出现过的用户发言条数（含本轮） */
export function countUserRounds(messages: readonly { kind: 'user' | 'agent' }[]): number {
  let n = 0;
  for (const m of messages) if (m.kind === 'user') n += 1;
  return n;
}

/** 是否已达轮次上限（`cap` 缺省为硬顶；手动解除过的会话传进来的是加上额度的有效上限） */
export function isRoundCapReached(rounds: number, cap: number = CHAT_MAX_ROUNDS): boolean {
  return rounds >= cap;
}

/** 本轮还能不能再发：上限是确定性判据，不靠模型自觉 */
export function roundBudgetRejection(
  rounds: number,
  mode?: ChatSessionMode,
  cap: number = CHAT_MAX_ROUNDS,
  /**
   * 是否参谋会话（一对一常驻顾问）。
   *
   * ## 为什么参谋不受轮次硬顶约束
   *
   * 10 轮封顶来自 12 号稿，它挡的是**多模型辩论停不下来地烧钱**。参谋是
   * 1 对 1 常驻角色，复用群聊基础设施时把这条护栏一并带了进来 —— 结果是
   * 一个每天要问几十句的顾问，聊到第十句就被拦住，而它既没有「新开话题」
   * 这条出路（参谋群不可删、一个群 = 一个会话），只能反复点「再续 10 轮」。
   *
   * 参谋真正该管的是**费用与墙钟**（`chat-budget.ts`，按单次发言计，不累计），
   * 那两道在 `runAutoDiscussion` 里照旧生效，与这里无关。
   */
  staff = false,
): string | null {
  // 参谋先于所有模式判断：即使哪天放开了它的模式选择，也不该再吃 10 轮封顶
  if (staff) return null;
  if (mode === 'pipeline') {
    // 流水线用的就是执行档那套步数预算：它同样是「干完才算完」的任务，
    // 只是多了一道验收。套 10 轮封顶会让一个正常任务在验收前被掐断。
    return rounds >= CHAT_EXECUTE_MAX_STEPS
      ? `这个任务已经跑了 ${CHAT_EXECUTE_MAX_STEPS} 步仍未验收通过，先停下：把任务拆小一些再发。`
      : null;
  }
  if (mode === 'execute') {
    return rounds >= CHAT_EXECUTE_MAX_STEPS
      ? `这个任务已经跑了 ${CHAT_EXECUTE_MAX_STEPS} 步仍未完成，先停下：把任务拆小一些再发。`
      : null;
  }
  // 文案里必须给出「除了新开话题还有别的出路」：只说「请新开话题」时，
  // 用户唯一能做的就是把背景重讲一遍（各家的 CLI 会话全部失忆），
  // 那正是「再续十轮」这个功能要替他省掉的事。
  return isRoundCapReached(rounds, cap)
    ? `已达 ${cap} 轮上限，本会话不再接收新发言。可点「再续 ${CHAT_ROUND_EXTEND_STEP} 轮」手动解除上限，或新开话题另起一段讨论。`
    : null;
}

/** 三要素缺项时的统一口径：辩论的「达标漏洞」与反驳的「证伪路径」共用 */
const EVIDENCE_RULE =
  '必须给三项：① 点名被反驳的主张；② 说清失效机制；③ 给出可复现触发（反例/数据/可操作场景）。缺一项当没提。';

/**
 * 这一档的约束段，拼进提示词。
 *
 * 放在 `buildChatPrompt` 里而不是另写一份提示词：两种模式的措辞口径若分散，
 * 改一处忘另一处就会变成「界面写着辩论、模型收到的是交流」。
 */
export function chatModePromptBlock(
  mode: ChatSessionMode,
  round: number,
  agentRole?: string,
  cap: number = CHAT_MAX_ROUNDS,
): string {
  return modeRule(mode, agentRole) + roundTail(mode, round, cap);
}

/** 执行档的收尾标记：由执行者自报，主进程据此决定还要不要再来一轮 */
export const TASK_DONE_MARKER = 'TASK: DONE';
export const TASK_CONTINUE_PREFIX = 'TASK: CONTINUE';

/**
 * 执行档的固定规则。
 *
 * 三条都是「否则干不完」的实证结论：
 * - 不说「直接改文件」，模型会退化成给建议（讨论档就是这么要求的）；
 * - 不说「每轮末尾必须报标记」，主进程无法判断何时停，只能跑满硬顶；
 * - 不说「不要重做已完成部分」，续跑时会从头再改一遍，改动账本里出现重复文件。
 */
function executeRule(): string {
  return (
    '本轮是执行模式：你是这个任务的执行者，不是评审员。' +
    '直接改文件、运行命令、按需自检，不要只给建议、不要等人同意、不要分点罗列方案。' +
    '已经完成的部分不要重做；先读再改，改完读回确认。\n' +
    `轮次末尾**必须**单独一行写 \`${TASK_DONE_MARKER}\`（任务已达成且自检通过）` +
    `或 \`${TASK_CONTINUE_PREFIX} <下一步>\`（还差什么）。不要两个都写。\n`
  );
}

/**
 * 流水线的固定规则。
 *
 * 与执行档同一套自报标记（`TASK: DONE / CONTINUE`），外加一条交接要求：
 * 干完必须把活交给审查者，否则「验收通过」这个结束条件永远触发不了。
 *
 * 「任一时刻只有一个人在写」写进提示词而不是只靠调度：串行调度只保证
 * 不会并发调用，审查者若在正文里假装改了文件，用户仍会以为工作区被两个人动过。
 */
function pipelineRule(agentRole: string | undefined): string {
  const isReviewer = normalizeChatAgentRole(agentRole) !== 'executor';
  if (isReviewer) {
    return (
      '本轮是流水线模式的**验收步**：你是审查者，只读。' +
      '不要改任何文件、不要运行会写盘的命令；读代码、跑只读检查、给出结论。' +
      '结论固定为三项：① 验了什么（读了哪些文件 / 跑了哪些检查）；② 通过或不通过；' +
      '③ 不通过时，需要谁改什么（具体到文件与行为）。\n' +
      '末尾**必须**单独一行写结论标记：\n' +
      '`VERDICT: PASS`（验收通过）或 `VERDICT: FAIL <一句话理由>`（不通过）。\n' +
      '不通过且该退回执行者时，再在最后单独一行写：\n' +
      'HANDOFF: 执行者名 | 不通过的原因 | 要它改什么\n'
    );
  }
  return (
    '本轮是流水线模式的**执行步**：你是执行者。' +
    '直接改文件、运行命令、按需自检，不要只给建议。已经完成的部分不要重做；先读再改，改完读回确认。' +
    '任一时刻只有你一个人在写，验收的全部是只读审查者。\n' +
    `干完后**必须**把活交给审查者验收：最后单独一行写 ` +
    '`HANDOFF: 审查者名 | 做了什么 | 请验收什么`。' +
    `若这一步还没做完，改写 \`${TASK_CONTINUE_PREFIX} <下一步>\`，不要两个都写。\n`
  );
}

/** 五档各自的允许 / 禁止 */
function modeRule(mode: ChatSessionMode, agentRole?: string): string {
  if (mode === 'execute') return executeRule();
  if (mode === 'pipeline') return pipelineRule(agentRole);
  if (mode === 'debate') {
    return (
      '本轮是辩论模式：各方地位对等，先立论，再针对别人的立场挑漏洞。' +
      `${EVIDENCE_RULE}\n`
    );
  }
  if (mode === 'rebut') {
    return (
      '本轮是反驳模式：只针对被指定的主张做证伪，只找问题和证伪路径' +
      '（用什么数据/场景能推翻它），不许提新方案，不许重开辩论，不许扩大攻击范围。' +
      `给不出证伪路径就明说「无法证伪」。${EVIDENCE_RULE}\n`
    );
  }
  return '本轮是交流模式：只给结论和下一步，不要挑别人毛病，不要发起反驳。\n';
}

/** 收束轮的固定三项产出（到上限与用户点「收束」共用同一段措辞） */
const CLOSING_TAIL =
  '这是收束轮，停止新论证，只输出三项 —— ① 已收敛的结论；' +
  '② 未收敛的分歧（各方立场与未达标点）；③ 下一步由谁、用什么数据裁决。';

/**
 * 执行档的收束产出项。
 *
 * 不能复用讨论那三项：执行档没有「分歧」可列，用户要的是「改了什么、
 * 还差什么、下一步做什么」——照着讨论模板输出会让交付说明变成一段空话。
 */
const EXECUTE_CLOSING_TAIL =
  '这是收束轮，停止新的改动，只输出三项 —— ① 已完成的改动（改了哪些文件、行为有什么变化）；' +
  '② 未完成的部分及原因；③ 下一步要做的具体一步。';

/**
 * 流水线的收尾产出项（用户点收束时用）。
 *
 * 与执行档不同：流水线的价值在「验过」，只报「改了什么」会让用户以为
 * 验收已经发生。三项固定为做了什么 / 验了什么 / 未通过项与下一步。
 */
const PIPELINE_CLOSING_TAIL =
  '这是收束轮，停止新的改动与验收，只输出三项 —— ① 做了什么（改了哪些文件、行为有什么变化）；' +
  '② 验了什么（读了哪些文件、跑了哪些检查、结论是通过还是不通过）；' +
  '③ 未通过项与下一步（谁、改什么）。';

function closingTail(mode: ChatSessionMode): string {
  if (mode === 'execute') return EXECUTE_CLOSING_TAIL;
  if (mode === 'pipeline') return PIPELINE_CLOSING_TAIL;
  return CLOSING_TAIL;
}

/**
 * 用户提前收束时的模式段：规则不变，收尾换成固定三项。
 *
 * 与 `chatModePromptBlock` 共用同一段 `CLOSING_TAIL`，避免「到 10 轮自动收束」
 * 与「用户点收束」两处措辞漂移成两种产出格式。
 */
export function chatModeClosingBlock(
  mode: ChatSessionMode,
  round: number,
  agentRole?: string,
  cap: number = CHAT_MAX_ROUNDS,
): string {
  const where =
    mode === 'execute' || mode === 'pipeline'
      ? `第 ${round} 步`
      : `第 ${round}/${cap} 轮`;
  return `${modeRule(mode, agentRole)}本轮是${where}，用户要求收束。${closingTail(mode)}`;
}

/** 轮次阶段对应的收束要求 */
function roundTail(mode: ChatSessionMode, round: number, cap: number = CHAT_MAX_ROUNDS): string {
  const hint = CHAT_MODE_DEFAULT_ROUNDS[mode];
  const phase = roundPhase(mode, round, cap);
  // 执行档说「步」不说「轮」：它没有封顶与收束轮，写「第 3/10 轮」会让
  // 执行者以为还有「到点收束」这回事，从而在第 10 步草草收工
  if (mode === 'execute') {
    if (phase === 'overdue') {
      return (
        `这是第 ${round} 步，已超过建议的 ${hint} 步：` +
        '先说明为什么还没完成，再继续；不要重复已经做过的改动。'
      );
    }
    return `这是第 ${round} 步（本档建议 ${hint} 步内完成）。`;
  }
  if (mode === 'pipeline') {
    if (phase === 'overdue') {
      return (
        `这是第 ${round} 步，已超过建议的 ${hint} 步：` +
        '先说明卡在哪（执行没完 / 验收不通过的具体项），再继续；不要重复已做过的改动。'
      );
    }
    return `这是第 ${round} 步（流水线建议 ${hint} 步内完成执行与验收）。`;
  }
  if (phase === 'closing') {
    return `这是第 ${round}/${cap} 轮，已到上限：${closingTail(mode)}`;
  }
  if (phase === 'overdue') {
    return (
      `这是第 ${round}/${cap} 轮，已超过本档建议的 ${hint} 轮：` +
      '只补新论据，没有新论据就明说「本轮无新增」，不要重复已说过的话。'
    );
  }
  return `这是第 ${round}/${cap} 轮（本档建议 ${hint} 轮内收束）。`;
}
