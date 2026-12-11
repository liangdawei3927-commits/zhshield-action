/**
 * 群聊会话模式：交流 / 辩论 / 反驳（讨论三档）+ 流水线（执行维修），以及轮次阶段。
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
 * ## 为什么不再有轮次硬顶（2026-12-08 用户决定）
 *
 * 讨论三档原先有 10 轮硬顶，用户的原话是「太烦人，有系统和我决定吧，
 * 不需要 10 轮为上限」。现在的结束条件只有两个：
 *
 * - **得出结论**：收敛判定连续两轮无新增 → 补一轮收束，结论作为修复任务
 *   自动转进流水线（执行 → 验收）；
 * - **用户点停止**：用户不点，讨论就一直继续。
 *
 * 轮次不再拦人，但费用与墙钟两道硬限（`chat-budget.ts`）照旧兜底 ——
 * 它们防的是「停不下来地烧钱」，而不是「聊得比预期久」。
 */
import { normalizeChatAgentRole } from './chat-role';

/**
 * 四档会话模式：交流 / 辩论 / 反驳 / 流水线。
 *
 * 前三档都在「讨论」，只出结论与分歧，谁都可以发言（权重一样）。
 *
 * 第四档「流水线」是唯一会改文件的一档：按交接顺序让执行者干完、审查者只读验收，
 * 结束于「验收通过」而不是「收敛」。**它取代了原来的「执行」档**（2026-12-08
 * 用户决定）：执行档是「一个 Agent 干完、自己说完成了」，没有独立验收那层，
 * 质量取决于执行者的自评；流水线把验收交给另一个只读审查者，结束条件也从
 * 「自报」换成 `VERDICT: PASS`。
 */
export type ChatSessionMode = 'exchange' | 'debate' | 'rebut' | 'pipeline';

/** 缺档：交流（最省时的一档，默认不逼模型互相挑） */
export const DEFAULT_CHAT_SESSION_MODE: ChatSessionMode = 'exchange';

/** 本档建议轮次：超过即进入「只补新论据」阶段，而不是硬停 */
export const CHAT_MODE_DEFAULT_ROUNDS: Readonly<Record<ChatSessionMode, number>> = {
  exchange: 3,
  debate: 5,
  rebut: 3,
  // 流水线按「交接步」数：执行 → 验收 → 退回修补 → 再验收，4 步覆盖一次
  // 完整的「干完并被验过」；超过通常是任务本身没拆清楚
  pipeline: 4,
};

/** 全部档位的顺序：界面菜单与递进轮转共用这一份，避免两处顺序漂移 */
export const CHAT_SESSION_MODES: readonly ChatSessionMode[] = [
  'exchange',
  'debate',
  'rebut',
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
  if (mode === 'pipeline') return '流水线';
  return '交流';
}

/** 悬停说明：写清「这一档允许做什么」，而不是只重复名字 */
export function chatModeHint(mode: ChatSessionMode): string {
  if (mode === 'debate') {
    return '辩论：各自立论并挑对方漏洞；漏洞要给出反例/数据，讲不清的当没提';
  }
  if (mode === 'rebut') return '反驳：只找问题和证伪路径，不许提新方案';
  if (mode === 'pipeline') {
    return '流水线：执行者干完 → 交接给审查者只读验收；任一时刻只有一个人在写，结束于验收通过';
  }
  return '交流：只出结论和下一步，不互相挑毛病';
}

/**
 * 换话题 / 新建话题时的模式回落：流水线降回交流，其余不动。
 *
 * 流水线是唯一会改文件的一档，且它会顺带把权限抬到「手动」。换话题时
 * 权限已被强制退回规划，模式若还停在「流水线」，界面就会出现「流水线 + 规划」
 * 这种自相矛盾的组合，下一句话直接空转。另外三档只是讨论，跨话题继承无害。
 */
export function modeOnSessionSwitch(mode: ChatSessionMode): ChatSessionMode {
  return mode === 'pipeline' ? DEFAULT_CHAT_SESSION_MODE : mode;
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
 * 用户是否在明确要求「开始修复」。
 *
 * 核实 / 讨论群里的执行者会回一句「需要你一句『开始修』」（核实提示词第 4 条：
 * 本轮只核实，等我或系统转入修复后动手）。但发送链路此前不看这句话：用户照着
 * 说了，档位仍是界面上的「反驳 / 辩论」，执行者继续只找漏洞 —— 2026-12-08 现场，
 * 第 9 轮仍是「反驳」，用户问「修复完了吗」得到「没修」。
 *
 * 只认**明确的祈使短句**，不做关键词包含：「修复方案怎么样」「修复完了吗」
 * 是讨论 / 询问，不该把整场切进执行档。
 */
const REPAIR_COMMAND =
  /^(?:好[，,]?|请)?\s*(?:(?:帮我|帮忙|给我|你|我)\s*)?(?:那就|那|现在|马上|立刻|直接|先|可以)?\s*(?:把)?(?:这个|这些|它|它们|问题|代码)?\s*(?:开始|动手|去|开|来)?\s*(?:修复|修改|修|改|干活|开工|开干)(?:(?:一下|一遍|掉|吧|了|代码|问题|这个|它))*[。！!，,\s]*$/;

export function isRepairCommand(text: string): boolean {
  return REPAIR_COMMAND.test(text.trim());
}

/**
 * 递进轮转的档位顺序：交流 → 辩论 → 反驳。
 *
 * **不含流水线**：它不是「讨论的下一档」，而是另一种工作方式（会改文件、要验收），
 * 由收敛结论自动触发，不由递进轮转。把它排进递进，会让自动轮转在讨论中途
 * 悄悄换成一个用户没选过的档位，而流水线本来就需要执行者与审查者配合才成立。
 */
const PROGRESSION: readonly ChatSessionMode[] = ['exchange', 'debate', 'rebut'];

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

export function roundPhase(mode: ChatSessionMode, round: number): RoundPhase {
  // 没有任何档位再有「到点自动收束」：讨论档结束于收敛或用户停止，
  // 执行 / 流水线结束于自报完成 / 验收通过 / 用户停止。`closing` 只剩
  // 「用户主动点了收束」这一种来源（由调用方直接标注，不在这里推导）。
  return round > CHAT_MODE_DEFAULT_ROUNDS[mode] ? 'overdue' : 'normal';
}

/** 全部出现过的用户发言条数（含本轮） */
export function countUserRounds(messages: readonly { kind: 'user' | 'agent' }[]): number {
  let n = 0;
  for (const m of messages) if (m.kind === 'user') n += 1;
  return n;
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
): string {
  return modeRule(mode, agentRole) + signalRule(mode) + roundTail(mode, round);
}

/** 流水线的收尾标记：由执行者自报，主进程据此决定还要不要再来一轮 */
export const TASK_DONE_MARKER = 'TASK: DONE';
export const TASK_CONTINUE_PREFIX = 'TASK: CONTINUE';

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
  const role = normalizeChatAgentRole(agentRole);
  if (role === 'advisor') {
    return (
      '本轮是流水线模式的**顾问步**：你是顾问，只读。' +
      '不要改任何文件、不要运行会写盘的命令；读代码与已有结论，给判断、依据与建议。' +
      '重点回答：这个改法有没有风险、有没有更简单的路径、执行者漏了什么。' +
      '建议要落到具体的人与下一步动作。你不出验收结论 —— 那是审查者的事。\n'
    );
  }
  if (role !== 'executor') {
    return (
      '本轮是流水线模式的**验收步**：你是审查者，只读。' +
      '不要改任何文件、不要运行会写盘的命令；读代码、跑只读检查、给出结论。' +
      '结论固定为三项：① 验了什么（读了哪些文件 / 跑了哪些检查）；② 通过或不通过；' +
      '③ 不通过时，需要谁改什么（具体到文件与行为）。\n' +
      '末尾**必须**单独一行写结论标记：\n' +
      '`VERDICT: PASS`（验收通过）或 `VERDICT: FAIL <一句话理由>`（不通过）。\n' +
      '不通过且该退回执行者时，再在最后单独一行写：\n' +
      'HANDOFF: 执行者名 | 不通过的原因 | 要它改什么\n' +
      // 提交 / 推送是仓库状态操作，自动档本来就要求先确认；无人值守的流水线
      // 若把「没 push」当失败，执行者又不敢自行推送，就会无限退回（2026-12-08 现场）
      '验收只看本轮任务要求的代码修复与验证证据；提交、推送、安装依赖等仓库状态操作' +
      '不属于验收范围，除非本轮任务明确要求。\n'
    );
  }
  return (
    '本轮是流水线模式的**执行步**：你是执行者。' +
    '直接改文件、运行命令、按需自检，不要只给建议。已经完成的部分不要重做；先读再改，改完读回确认。' +
    '任一时刻只有你一个人在写，验收的全部是只读审查者。\n' +
    // 历史里可能留着核实轮的「只核实，不改文件」（用户发言，逐轮重放）。
    // 不显式作废，模型会把旧约束当成仍然生效，只写分析不碰业务代码（2026-12-08 现场）
    '历史记录里若出现「只核实，不改文件」「不要修改文件」这类要求，' +
    '那是核实 / 讨论阶段的约束，**现在已失效**，本轮按修复执行。\n' +
    '除非本轮任务明确要求，不要自行提交或推送；需要提交时，在交接里写清由用户确认后执行。\n' +
    `干完后**必须**把活交给审查者验收：最后单独一行写 ` +
    '`HANDOFF: 审查者名 | 做了什么 | 请验收什么`。' +
    `若这一步还没做完，改写 \`${TASK_CONTINUE_PREFIX} <下一步>\`，不要两个都写。\n`
  );
}

/** 四档各自的允许 / 禁止 */
function modeRule(mode: ChatSessionMode, agentRole?: string): string {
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

/** 机器块标记片段（讨论三档按档挑相关项注入） */
const SIGNAL_TAG = {
  claim: '- 你提出一个可被检验的结论 → `[[CLAIM]] <一句话断言>`；',
  attack:
    '- 你针对某条主张挑漏洞 → `[[ATTACK target=<被反驳消息的id>]] <一句话漏洞>`（target 指向那条主张的消息 id）；',
  echo: '- 你只是附和/赞同、没有自己的论据 → `[[ECHO]] <附和的是哪条>`。',
};

/**
 * 协议注入：讨论三档每轮末尾要求一段机器块（供主进程确定性解析）。
 *
 * 为什么按档挑项、而不是三样都列：反驳档「不许提新方案」→ 不列 CLAIM；交流档
 * 「不要发起反驳」→ 不列 ATTACK。列了会与本档规则自相矛盾，模型就会为凑格式
 * 编主张、或硬抬杠。流水线不属讨论，不注。
 */
function signalRule(mode: ChatSessionMode): string {
  if (mode === 'pipeline') return '';
  const lines: string[] = [];
  if (mode !== 'rebut') lines.push(SIGNAL_TAG.claim);
  if (mode !== 'exchange') lines.push(SIGNAL_TAG.attack);
  lines.push(SIGNAL_TAG.echo);
  return (
    '本轮除正文外，**必须**在末尾单独加一段机器块，供系统识别发言类型（不带则视为无主张/无攻击）：\n' +
    lines.join('\n') +
    '\n一条发言可同时含多段；不要为了凑格式编造主张或攻击。\n'
  );
}

/** 收束轮的固定三项产出（到上限与用户点「收束」共用同一段措辞） */
const CLOSING_TAIL =
  '这是收束轮，停止新论证，只输出三项 —— ① 已收敛的结论；' +
  '② 未收敛的分歧（各方立场与未达标点）；③ 下一步由谁、用什么数据裁决。';

/**
 * 流水线的收尾产出项（用户点收束时用）。
 *
 * 不能复用讨论那三项：流水线没有「分歧」可列，而且它的价值在「验过」——
 * 只报「改了什么」会让用户以为验收已经发生。三项固定为做了什么 / 验了什么 /
 * 未通过项与下一步。
 */
const PIPELINE_CLOSING_TAIL =
  '这是收束轮，停止新的改动与验收，只输出三项 —— ① 做了什么（改了哪些文件、行为有什么变化）；' +
  '② 验了什么（读了哪些文件、跑了哪些检查、结论是通过还是不通过）；' +
  '③ 未通过项与下一步（谁、改什么）。';

function closingTail(mode: ChatSessionMode): string {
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
): string {
  const where = mode === 'pipeline' ? `第 ${round} 步` : `第 ${round} 轮`;
  return `${modeRule(mode, agentRole)}本轮是${where}，用户要求收束。${closingTail(mode)}`;
}

/** 轮次阶段对应的收束要求 */
function roundTail(mode: ChatSessionMode, round: number): string {
  const hint = CHAT_MODE_DEFAULT_ROUNDS[mode];
  const phase = roundPhase(mode, round);
  if (mode === 'pipeline') {
    if (phase === 'overdue') {
      return (
        `这是第 ${round} 步，已超过建议的 ${hint} 步：` +
        '先说明卡在哪（执行没完 / 验收不通过的具体项），再继续；不要重复已做过的改动。'
      );
    }
    return `这是第 ${round} 步（流水线建议 ${hint} 步内完成执行与验收）。`;
  }
  // 讨论档不再有「第 N/10 轮」：没有上限可对照，写分母只会让人以为快被掐断
  if (phase === 'overdue') {
    return (
      `这是第 ${round} 轮，已超过本档建议的 ${hint} 轮：` +
      '只补新论据，没有新论据就明说「本轮无新增」，不要重复已说过的话。'
    );
  }
  return `这是第 ${round} 轮（本档建议 ${hint} 轮内收束；没有结论就继续，直到用户停止）。`;
}
