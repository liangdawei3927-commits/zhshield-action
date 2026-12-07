/**
 * 群聊一轮讨论的执行器（主进程侧）。
 *
 * ## 默认并发
 *
 * 跨厂商群聊的价值在于「同时看多家观点」，故默认并发：所有被选中的参与者
 * 同时开跑，一轮耗时 = 最慢那家，而不是各家之和。
 *
 * 代价是首轮「各说各话」——它们看不到本轮别人的话。这是用户明确选择的取舍：
 * 想要互相反驳就用第二轮（那时各家会话里已有上一轮内容），或切到串行模式。
 *
 * 串行模式保留：`serial: true` 时后者能看到前者。适合「就想看它们互掐」，
 * 但 N 家一轮可能 2-3 分钟。
 *
 * ## 失败处理
 *
 * 单个参与者失败不中断整轮：记一条失败占位继续，只要还有人能说话讨论仍有价值。
 * 全部失败才报整体错误。失败原因必须可操作（未登录 / 找不到命令 / 超时各不同）。
 */
import type { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  addChatSessionCost,
  appendChatMessage,
  type ChatAttachmentRef,
  type ChatRoundStatus,
} from '@zh/db';
import {
  buildChatPrompt,
  shouldRunSerial,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
  type TurnShape,
} from '../../src/agent-chat/chat-core';
import {
  chatModeSerial,
  DEFAULT_CHAT_SESSION_MODE,
} from '../../src/agent-chat/chat-session-mode';
import { canWriteFiles } from '../../src/agent-chat/chat-permission';
import { speakerPermission } from '../../src/agent-chat/chat-role';
import { providerLabel, verifyCommand } from '../agent-channels/registry';
import type { TodoItem } from '../agent-channels/types';
import { mcpConfigPathFor, type PreparedMcp } from '../mcp-prepare';
import { mcpPromptNote } from '../agent-channels/mcp-injection';
import type { McpTier } from '../mcp-tier';
import { finishWriteAudit, snapshotWorkspace, type WorkspaceSnapshot } from './chat-write-audit';
import { makeAttribution, trackSpeakerChanges } from './chat-round-attribution';
import { recordWriteLedger } from './chat-round-ledger';
import { beginWriteRound, type RoundAttribution, type RoundCapture } from './chat-write-ledger';
import type { ChatEvent } from './chat-events-type';
import { makeRoundSinks, makeTodoCollector, type RoundSinks } from './chat-round-sinks';
import { beginRoundSummary, finishRoundSummary } from './chat-round-summary';
import { createStepWriter, type StepWriter } from './chat-round-steps';
import { speakOnce, type SpokenResult } from './chat-round-speak';
import { toChatMessage } from './chat-agents';
import { staffMemoryFor } from './staff-speaker-scope';

export { toChatMessage };
// 发言执行整体搬到了 `chat-round-speak.ts`；这两个名字曾被外部引用，保留出口
export { speakOnce, type SpokenResult, type SpeakOpts } from './chat-round-speak';

// 失败文案的合成与压缩已抽到 `chat-round-failure.ts`（那一层全是纯函数，
// 不需要 db / win / spawn）。这里保留同名导出，既有调用方与单测不用改。
import { reasonLines } from './chat-round-failure';
export { failedContent, failureLine, reasonLines } from './chat-round-failure';

/**
 * 一轮跑完后的结果摘要（自动续跑策略的入参）。
 *
 * 只回传策略需要的三件事：费用与 token（记账与预算）、是否全员失败。
 * 具体每条发言已通过事件推给界面并落库，不需要在这里再带一份。
 */
export interface RoundSummary {
  /**
   * 这一轮的 id（与改动账本同值，见迁移 027）。
   *
   * 策略层拿它回写收尾结论（`TASK:` / `VERDICT:` 在那边才解析得出来）——
   * 不给的话，卡片上永远只有「跑完了」，没有「干成没干成」。
   */
  roundId: string;
  costUsd: number;
  tokens: number;
  /** 全员失败：续跑只会重复失败、照样烧钱，策略必须据此收手 */
  allFailed: boolean;
  /** 本轮落库的发言（收敛判定的输入；失败轮为空数组） */
  messages: ChatMessage[];
  /**
   * 本轮实际改动的文件数（写账本的条目数）。
   *
   * 执行档的「无进展刹车」靠它：连续几步一个文件都没改，说明模型在打转
   * （读文件、复述计划、说「我将要改…」），再跑只是烧钱。
   */
  changedFiles: number;
}

export interface RoundOpts extends TurnShape {
  win: BrowserWindow;
  db: NonNullable<Parameters<typeof appendChatMessage>[0]>;
  sessionId: string;
  projectPath: string | null;
  /** 覆盖工作目录（参谋专用）；缺省沿用 `projectPath`。见 `SpeakOpts.workDir` */
  workDir?: string;
  /**
   * 上面两项只属于哪一位发言人（参谋的 `agent_key`）；缺省 = 本轮无人可用。
   *
   * 原先是整轮参数，会下发给所有 speaker —— 参谋会话一旦混进别的 Agent，
   * 它就同时拿到档案内容和档案目录（2026-12-02 实测）。判据见
   * `staff-speaker-scope.ts`。
   */
  staffAgentKey?: string;
  /** 每轮注入的记忆片段（参谋专用）；空串时提示词逐字不变 */
  memoryBlock?: string;
  /** 每轮注入的项目态势卡（参谋专用，26 号稿 S1）；空串时提示词逐字不变 */
  situationBlock?: string;
  speakers: readonly ChatAgent[];
  /**
   * 群里全部参与者（不只是本轮发言的这几个）。
   *
   * 流水线的交接目标不在本轮 `speakers` 里（执行者与审查者按步轮换），
   * 没有这份全集，`HANDOFF: 审查者` 会被误判成「目标不在群里」。
   */
  groupAgents?: readonly ChatAgent[];
  history: readonly ChatMessage[];
  userInput: string;
  /** 用户本轮随发言带来的附件（只在提示词里给路径，见 chat-attachments.ts） */
  attachments?: readonly ChatAttachmentRef[];
  signal: AbortSignal;
  /** @deprecated 请改用 `mode`；仅在没有 `mode` 时生效 */
  serial?: boolean;
  /** 任何写档都会强制串行，故这里只存用户选的档位，不存最终调度方式 */
  permission?: ChatPermission;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
  /**
   * 本轮已落盘的 MCP 配置；缺省表示不接码盾 MCP。
   *
   * 由调用方（`chat-ipc`）在开轮前用 `prepareMcpConfigs` 准备好传进来。
   * 放这里而不是让 `runRound` 自己落盘：落盘要用 `app.getPath('temp')`，
   * 而本模块被单测直接 import —— 顶层碰 Electron API 会让测试加载失败
   * （与 `docs-scan` / `docs-files` 拆分同一条理由）。
   */
  mcp?: { prepared: PreparedMcp; tier: McpTier };
}

/** 并发模式：同时开跑，各自基于「本轮之前的历史 + 用户原话」独立回答 */

/** 提示词构造器：串行时要把本轮已发言者带进去 */
type PromptBuilder = (agent: ChatAgent, roundSoFar: readonly ChatMessage[]) => string;

async function runConcurrent(
  opts: RoundOpts,
  buildPrompt: PromptBuilder,
  sinks: RoundSinks,
): Promise<SpokenResult[]> {
  const { win, db, sessionId, speakers, emit } = opts;

  for (const agent of speakers) {
    emit(win, {
      type: 'agent-start',
      agentKey: agent.key,
      name: agent.name,
      provider: agent.provider,
      providerLabel: providerLabel(agent.provider),
    });
  }

  const results = await Promise.all(
    speakers.map((agent) =>
      speakOnce({
        db,
        sessionId,
        agent,
        prompt: buildPrompt(agent, []),
        projectPath: opts.projectPath,
        ...staffMemoryFor(opts, agent.key),
        signal: opts.signal,
        // 按发言人下发：审查者 / 顾问即使本轮选了写档也只读
        permission: speakerPermission(agent.role, opts.permission),
        mcp: opts.mcp,
        onStream: sinks.stream,
        onTool: sinks.tool,
        onToolResult: sinks.toolResult,
        onTodo: sinks.todo,
      }).then((r) => {
        // 谁先说完就先推谁：攒到整轮结束再推，先答完的那家会在界面上一直
        // 挂着「生成中」，成员条的心跳也停在那儿，90 秒后被看门狗判成
        // 「暂无响应」（用户 2026-12-02 报障，六家串行时必然复现）
        emitSpoken(opts, r);
        return r;
      }),
    ),
  );

  // 按 speakers 顺序返回，不按完成顺序：否则界面上的发言顺序每轮都在跳
  return results;
}

/** 串行模式：逐个发言，后者能看到前者并反驳 */
async function runSerial(
  opts: RoundOpts,
  buildPrompt: PromptBuilder,
  sinks: RoundSinks,
  /** 多执行者时逐人快照：写档强制串行，故「这一位在跑」= 这段时间 */
  attribution?: RoundAttribution,
): Promise<SpokenResult[]> {
  const { win, db, sessionId, speakers, emit } = opts;
  const done: SpokenResult[] = [];

  for (const agent of speakers) {
    if (opts.signal.aborted) return done;

    emit(win, {
      type: 'agent-start',
      agentKey: agent.key,
      name: agent.name,
      provider: agent.provider,
      providerLabel: providerLabel(agent.provider),
    });

    const r = await speakOnce({
      db,
      sessionId,
      agent,
      prompt: buildPrompt(
        agent,
        done.map((d) => d.message),
      ),
      projectPath: opts.projectPath,
      ...staffMemoryFor(opts, agent.key),
      signal: opts.signal,
      permission: speakerPermission(agent.role, opts.permission),
      mcp: opts.mcp,
      onStream: sinks.stream,
      onTool: sinks.tool,
      onToolResult: sinks.toolResult,
      onTodo: sinks.todo,
    });
    done.push(r);
    // 串行时这一家之后还有六家要跑，若也攒到整轮结束，「已完成」要等几分钟
    // 才出现，而它这期间一直挂在「生成中」（同 runConcurrent 的理由）
    emitSpoken(opts, r);
    // 只有能写的人值得一次快照：审查者 / 顾问只读，不会改动任何文件
    if (attribution && canWriteFiles(speakerPermission(agent.role, opts.permission))) {
      await trackSpeakerChanges(opts.projectPath as string, attribution, agent.key);
    }
  }

  return done;
}

/**
 * 跑完一轮。
 *
 * 并发与串行的差异只在「提示词里带不带本轮已发言者」以及「是否等待」，
 * 其余（失败处理、记账、推送）共用同一套，避免两种模式行为漂移。
 */
/**
 * 推送「这一家说完了」。
 *
 * 必须在**它自己说完的那一刻**发，不能攒到整轮结束：一轮里六家串行要跑几分钟，
 * 先答完的那家若还挂着「生成中」，用户会以为它卡住了；而它的心跳也停在那里，
 * 90 秒后被看门狗判成「暂无响应」（用户 2026-12-02 报障，重启后仍复现）。
 */
function emitSpoken(opts: RoundOpts, r: SpokenResult): void {
  opts.emit(opts.win, {
    type: 'agent-done',
    agentKey: r.agent.key,
    name: r.agent.name,
    provider: r.agent.provider,
    providerLabel: providerLabel(r.agent.provider),
    // 库里的真实行 id：渲染层气泡按它挂 id，撤回连带删除时才能把气泡一起摘掉
    messageId: r.message.id,
    text: r.message.content,
    costUsd: r.costUsd,
    tokens: r.tokens,
    failed: r.message.failed,
    error: r.message.failed ? '未给出回应' : undefined,
  });
}

/** 逐条推送的收尾只省「失忆提示」：逐条内容已在各家说完时推过 */
function emitDone(opts: RoundOpts, results: SpokenResult[]): void {
  // 失忆提示（17 号稿附录 D.3）：会话被重开导致上下文归零，必须让用户知道。
  //
  // 用 `notice` 而不是 `error`：这不是故障，是能力正常降级。画成红条会让
  // 用户去查「是不是没装好」，而真实原因只是原会话在那边被清理了。
  // 一次只发一条：同一轮里多家都重开时，逐条弹没意义。
  const reset = results.filter((r) => r.sessionReset);
  if (reset.length > 0) {
    opts.emit(opts.win, {
      type: 'notice',
      level: 'info',
      message:
        `${reset.map((r) => r.agent.name).join('、')} 的原会话已失效，已自动重开新会话。` +
        `上下文从头开始——它不记得重启前的对话了，需要的话把关键背景再说一遍。`,
    });
  }
}

/**
 * 全员失败的提示：先指界面动作，再把终端命令当「备选」。
 *
 * 顺序是刻意的（15 号稿 §6.2 第 3 条）：非技术用户无法执行终端命令，
 * 把 `claude -p "hi"` 放在第一句等于让他卡在这里。界面上现在有真正的出路 ——
 * 「群管理」里每一家都有「重新检测」，装好 / 登录后点一下就能变绿，
 * 不必重启应用。终端命令仍保留，但明确降级为「想自己查原因时用」。
 *
 * 返回 true 表示已告知用户并提前结束本轮（不该再推 round-done）。
 */
function reportAllFailed(opts: RoundOpts, results: SpokenResult[], warning: string | null): boolean {
  const failureCount = results.filter((d) => d.message.failed).length;
  if (results.length === 0 || failureCount !== results.length) return false;

  const cmds = [...new Set(results.map((r) => r.agent.provider))]
    .map((p) => verifyCommand(p))
    .filter((c): c is string => c !== null);
  const names = [...new Set(results.map((r) => r.agent.name))].join('、');
  const howTo =
    cmds.length > 0
      ? `\n如需自己排查，可在终端运行 ${cmds.map((c) => '`' + c + '`').join(' / ')}。`
      : '';
  // 每家的原话：少了这一段，「模块缺失 / 缺 Key / 额度用完 / 没登录」在界面上
  // 是同一句话，用户只能一家家手测才知道该修谁（2026-12-04 现场）。
  const reasons = reasonLines(results);
  opts.emit(opts.win, {
    type: 'error',
    message:
      `所有参与者均未返回结果（${names}）。` +
      '打开「群管理」，对其中一家点「重新检测」：装好或登录后即可直接重试，不必重启应用。' +
      reasons +
      howTo +
      (warning ? `\n${warning}` : ''),
  });
  return true;
}

/**
 * 开轮前的两份留底：范围核对的轮前快照，与改动账本的轮前备份。
 *
 * 两者**必须共用同一份快照**（都靠 `git status -uall`，各跑一次等于白付一次
 * 全仓遍历），且都必须早于任何一家开跑 —— 等 Agent 动过文件再备份，备份到的
 * 就是它改完之后的样子，那个账本毫无意义。
 *
 * 规划档两者都不做：它跑的是只读 CLI，不会动文件；留个空账本只会让撤销列表
 * 里多出一堆点不动的轮次。
 */
async function openRound(opts: RoundOpts): Promise<RoundContext> {
  // 无条件先分配：只读档 / 没绑项目目录的轮次也要有摘要行（迁移 027）。
  // 从前只在可写分支里生成，于是「什么都没干」的那些轮次在历史里完全不存在
  const roundId = randomUUID();
  if (!canWriteFiles(opts.permission) || !opts.projectPath) {
    return { roundId, before: null, capture: null };
  }
  const before = await snapshotWorkspace(opts.projectPath);
  const capture = await beginWriteRound({
    projectPath: opts.projectPath,
    roundId,
    snapshot: before,
  });
  return { roundId, before, capture };
}

/**
 * 提示词构造器。
 *
 * MCP 未接入 / 接入失败时必须明说「本次无检测数据」，否则模型会编造
 * 「我检查了诊断报告」这种不存在的事实。缺省（外部调用方未传 mcp）时
 * 保持提示词逐字不变，避免旧用例与线上行为漂移。
 */
function makePromptBuilder(
  opts: RoundOpts,
  peers: readonly string[],
): (agent: ChatAgent, roundSoFar: readonly ChatMessage[]) => string {
  return (agent, roundSoFar) => {
    const base = buildChatPrompt({
      agent,
      history: opts.history,
      roundSoFar,
      userInput: opts.userInput,
      attachments: opts.attachments,
      firstTime: agent.sessionId === null,
      peers,
      // 流水线才给交接入口：其余模式没有「交给谁接着干」这回事，
      // 挂上去只会让模型在讨论里也冒出一行 HANDOFF
      handoffCandidates:
        opts.mode === 'pipeline'
          ? (opts.groupAgents ?? []).filter((a) => a.key !== agent.key).map((a) => ({
              name: a.name,
              role: a.role ?? 'executor',
            }))
          : undefined,
      // 模型收到的授权说明必须与它实际拿到的档位一致：审查者看到
      // 「你可以改文件」却写不了，会把失败归因成环境坏了
      permission: speakerPermission(agent.role, opts.permission),
      mode: opts.mode,
      round: opts.round,
      // 有效上限要跟着轮次一起进提示词：解除上限后若仍是「第 12/10 轮已到上限」，
      // 模型会按收束轮只出三项，用户续的费白花
      roundCap: opts.roundCap,
      autoTurn: opts.autoTurn,
      closing: opts.closing,
      taskNextStep: opts.taskNextStep,
      // 群公告**必须逐轮带上**：它是常驻约定，不是一次性的开场背景。
      // 早期版本完全没往下传，于是界面上横幅明明白白、六个 Agent 却一致
      // 回答「群公告我这边没看到」（2026-11-29 用户实测）。
      announcement: opts.announcement,
      // 档案片段：只给参谋本人（归属判据见 `staff-speaker-scope.ts`）。
      // 2026-12-02 之前这里整个漏传 —— 算好了、记了日志，却没进提示词
      memoryBlock: staffMemoryFor(opts, agent.key).memoryBlock,
      // 项目态势卡（26 号稿 S1）：同一条归属判据，先给战场再给档案
      situationBlock: staffMemoryFor(opts, agent.key).situationBlock,
    });
    if (!opts.mcp) return base;
    const configPath = mcpConfigPathFor(opts.mcp.prepared, agent.provider);
    return base + mcpPromptNote({ configPath, tier: opts.mcp.tier });
  };
}

/**
 * 工具调用推送器与待办推送器已抽到 `chat-round-sinks.ts` —— 那个文件只关心
 * 「事件长什么样」，与轮次调度无关。
 */

/** 收尾时要带的轮次上下文（`openRound` 的产物） */
interface RoundContext {
  roundId: string;
  before: WorkspaceSnapshot | null;
  capture: RoundCapture | null;
  /** 步骤流写入器（27 号稿 M2）；只读轮次同样有，只是没有任何 step */
  steps?: StepWriter;
}

/** 收尾时要补的那几项结果 */
interface RoundOutcome {
  /** 本轮最后一份待办快照；缺省 = 没报过待办（摘要里保持空串） */
  todos?: readonly TodoItem[];
  /** 多执行者时逐人快照的归属；写档强制串行，故「这一位在跑」= 这段时间 */
  attribution?: RoundAttribution;
}

/**
 * 收尾：轮后核对 + 记账 + 落库推送。
 *
 * 轮后快照只取一次，范围核对与改动账本共用 —— 两轮之间没有任何东西会改变
 * 结果，各跑一次 `git status -uall` 在大仓库上是几百毫秒到数秒的差别。
 */
async function closeRound(
  opts: RoundOpts,
  ctx: RoundContext,
  results: SpokenResult[],
  outcome: RoundOutcome = {},
): Promise<RoundSummary> {
  const { todos, attribution } = outcome;
  const { win, db, sessionId, emit } = opts;
  const { roundId, before, capture } = ctx;
  // 步骤流最后一批在这里落库并裁剪超期轮次（27 号稿 M2）。
  // 失败已由写入器吞掉：附属表不该拖住一轮的收尾。
  ctx.steps?.close();
  // 三条出口共用的摘要骨架：少写一遍字段名，就少一处「改了这边忘了那边」
  const seal = (status: ChatRoundStatus, costUsd: number, tokens: number, changed: number) =>
    finishRoundSummary({ db, roundId, status, costUsd, tokens, changedFiles: changed, todos });
  const summarize = (
    costUsd: number,
    tokens: number,
    changedFiles: number,
    allFailed: boolean,
    messages: ChatMessage[],
  ): RoundSummary => ({ roundId, costUsd, tokens, allFailed, messages, changedFiles });

  if (opts.signal.aborted) {
    // 用户主动停止：这一轮本来就没跑完，不拿半截状态去核对范围。
    // 摘要照写：不写的话「我发了一句、点了停止」在历史里不留任何痕迹
    seal('aborted', 0, 0, 0);
    emit(win, { type: 'error', message: '已停止' });
    return summarize(0, 0, 0, false, []);
  }

  const after = before !== null ? await snapshotWorkspace(opts.projectPath as string) : null;
  const warning = await finishWriteAudit(opts.projectPath, opts.permission, before, after);
  const changedFiles = await recordWriteLedger({
    db,
    sessionId,
    capture,
    after,
    emit,
    win,
    attribution,
    agents: opts.groupAgents ?? opts.speakers,
  });

  // 统一落库并推送：两种模式的收尾逻辑不分叉
  emitDone(opts, results);
  const totalCost = results.reduce((s, d) => s + d.costUsd, 0);
  const totalTokens = results.reduce((s, d) => s + (d.tokens ?? 0), 0);
  if (totalCost > 0) addChatSessionCost(db, sessionId, totalCost);

  const messages = results.map((r) => r.message);
  if (reportAllFailed(opts, results, warning)) {
    // 全员失败也是一种结局，卡片上要能说清「这一轮没拿到任何回复」
    seal('all_failed', totalCost, totalTokens, changedFiles);
    return summarize(totalCost, totalTokens, changedFiles, true, messages);
  }

  // 「跑完了但核对不了改动范围」不是失败，是这一轮的审计能力受限
  seal(capture?.unavailableReason ? 'unavailable' : 'done', totalCost, totalTokens, changedFiles);
  emit(win, {
    type: 'round-done',
    totalCostUsd: totalCost,
    totalTokens,
    warning: warning ?? undefined,
  });
  return summarize(totalCost, totalTokens, changedFiles, false, messages);
}

/**
 * 跑完一轮，返回是否值得自动续跑所依据的摘要。
 *
 * 调用方（`runAutoDiscussion`）用 `allFailed` 收手：全员失败时继续开轮
 * 只会把同一批报错再烧一遍钱，且用户看到的是一串重复的失败占位。
 */
export async function runRound(opts: RoundOpts): Promise<RoundSummary> {
  const { speakers } = opts;

  const ctx = await openRound(opts);
  // 开轮即落一行摘要：应用在跑这一轮时被杀，收尾就不会发生，
  // 那一行没有 `ended_at` 的摘要正是「这轮没走完」的凭证（见 chat-round-summary.ts）
  beginRoundSummary({
    db: opts.db,
    roundId: ctx.roundId,
    sessionId: opts.sessionId,
    round: opts.round ?? 1,
    mode: opts.mode ?? DEFAULT_CHAT_SESSION_MODE,
  });

  // 步骤流写入器：与摘要同一个 roundId，事件到达即入队、关轮时 flush
  // （27 号稿 M2）。只读轮次也有，只是不会收到任何 step。
  ctx.steps = createStepWriter({
    db: opts.db,
    sessionId: opts.sessionId,
    roundId: ctx.roundId,
    round: opts.round ?? 1,
    providers: new Map(speakers.map((a) => [a.key, a.provider])),
  });

  // 群里其他人的名字：让每家知道自己不是在独白。
  // 有 groupAgents 时以它为准：流水线一轮只开一个人，只列 speakers 会让它
  // 以为群里只有自己，因而看不到可交接的审查者
  const peers = (opts.groupAgents ?? speakers).map(
    (a) => `${a.name}(${providerLabel(a.provider)})`,
  );

  // 调度由模式推导：辩论要看到同轮前者才能挑漏洞，故串行；写档一律强制串行
  const serial =
    opts.mode === undefined ? opts.serial === true : chatModeSerial(opts.mode);
  // 待办采集器只在有摘要可写时才接（旧调用方不传 mode 时同样接：
  // 摘要已经是每一轮都写的，采集器不给的话卡片上就永远没有待办）
  const todoCollector = makeTodoCollector();
  const sinks = makeRoundSinks({
    win: opts.win,
    speakers,
    emit: opts.emit,
    collectTodos: todoCollector.collect,
    // 步骤落库与事件推送同源（27 号稿 M2）
    collectStep: ctx.steps.step,
    collectStepResult: ctx.steps.result,
    // 步骤事件带上轮次：工作台按轮分段、跨轮保留（27 号稿 §6 M1）
    round: opts.round,
  });
  const attribution = makeAttribution(opts.speakers, opts.permission, ctx.before);
  const results = shouldRunSerial(serial, opts.permission)
    ? await runSerial(opts, makePromptBuilder(opts, peers), sinks, attribution)
    : await runConcurrent(opts, makePromptBuilder(opts, peers), sinks);
  return closeRound(opts, ctx, results, {
    attribution,
    todos: todoCollector.latest(),
  });
}
