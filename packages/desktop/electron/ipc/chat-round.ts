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
  setChatAgentSessionId,
  type ChatAttachmentRef,
} from '@zh/db';
import {
  buildChatPrompt,
  normalizeChatPermission,
  shouldRunSerial,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
  type TurnShape,
} from '../../src/agent-chat/chat-core';
import { chatModeSerial } from '../../src/agent-chat/chat-session-mode';
import { canWriteFiles } from '../../src/agent-chat/chat-permission';
import { speakerPermission } from '../../src/agent-chat/chat-role';
import { getChannel, providerLabel, verifyCommand } from '../agent-channels/registry';
import type { ChannelRunResult, ToolCall, TodoItem } from '../agent-channels/types';
import { mcpConfigPathFor, type PreparedMcp } from '../mcp-prepare';
import { mcpPromptNote } from '../agent-channels/mcp-injection';
import type { McpTier } from '../mcp-tier';
import { finishWriteAudit, snapshotWorkspace, type WorkspaceSnapshot } from './chat-write-audit';
import { makeAttribution, trackSpeakerChanges } from './chat-round-attribution';
import { recordWriteLedger } from './chat-round-ledger';
import { beginWriteRound, type RoundAttribution, type RoundCapture } from './chat-write-ledger';
import type { ChatEvent } from './chat-events-type';
import { makeRoundSinks, type RoundSinks } from './chat-round-sinks';
import { toChatMessage } from './chat-agents';
import { staffMemoryFor } from './staff-speaker-scope';

export { toChatMessage };

// 失败文案的合成与压缩已抽到 `chat-round-failure.ts`（那一层全是纯函数，
// 不需要 db / win / spawn）。这里保留同名导出，既有调用方与单测不用改。
import { failedContent, reasonLines } from './chat-round-failure';
export { failedContent, failureLine, reasonLines } from './chat-round-failure';

/**
 * 一轮跑完后的结果摘要（自动续跑策略的入参）。
 *
 * 只回传策略需要的三件事：费用与 token（记账与预算）、是否全员失败。
 * 具体每条发言已通过事件推给界面并落库，不需要在这里再带一份。
 */
export interface RoundSummary {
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

/** 超时判定：认我们自己产出的文案，也认底层 ETIMEDOUT */
function isTimeoutFailure(error: string | undefined): boolean {
  if (typeof error !== 'string') return false;
  return error.includes('响应超时') || error.includes('ETIMEDOUT');
}

/**
 * 超时续跑时追加的一句。
 *
 * 必须同时说两件事：**不要重做**（否则会把已改的文件再改一遍，
 * 改动账本里出现重复条目）、**先说现状再继续**（否则模型可能重新规划，
 * 把已经做对的部分推翻）。
 */
const TIMEOUT_RESUME_NOTE =
  '（上一次调用因超时被中断，会话与已改的文件都还在。先简述当前进度，再从中断处继续；不要重做已完成的部分。）';

/** 某参与者的一次发言结果（含落库后的消息） */
export interface SpokenResult {
  agent: ChatAgent;
  message: ChatMessage;
  costUsd: number;
  tokens?: number;
  /**
   * 本次发言是否**丢掉**了原有上下文。
   *
   * 两种情况会换掉会话 id，但含义完全不同：
   * - 首次建会话：`agent.sessionId` 本来为空，没有可丢的东西，不算失忆。
   * - 死会话重开：原 id 被换成新的，**上下文归零**——参谋是永久会话，
   *   每次重开都是一次静默失忆，用户只看到「它好像忘了刚才的话」。
   *
   * 只有后者置 true，界面据此提示。把首次建会话也算进来会让每个新群
   * 都弹一次「它失忆了」，用户立刻学会无视这条提示。
   */
  sessionReset?: boolean;
  /**
   * 这次发言失败时通道给出的原话（首行、已截断）；成功时缺省。
   *
   * ## 为什么要单独带一份，而不是让界面去切 `message.content`
   *
   * 气泡正文是给人读的合成文本（`（Gemini未给出回应：…）`，还可能被正文拼接），
   * 从它身上反推原因就得靠字符串截取 —— 文案一改就静默失准。而「全员失败」那条
   * 汇总提示正需要**每一家的原话**：没有它，五种完全不同的成因（模块缺失 /
   * 缺 Key / 额度用完 / 没登录 / 退出码 0 无输出）在界面上是同一句话，
   * 用户只能逐个手测才知道谁坏了（2026-12-04 实测现场）。
   */
  failureReason?: string;
}

/**
 * 让一个参与者发言并落库。
 *
 * 失败也返回而不抛错 —— 单个参与者超时不该中断整轮，其他人还有话要说。
 */
/**
 * 一次发言的入参（`speakOnce` 的具名类型）。
 *
 * 拆出来是因为原来的 inline 类型让函数体在阅读时几乎全身都是参数声明，
 * 真正的编排逻辑被挤到屏幕之外。
 */
export interface SpeakOpts {
  db: NonNullable<Parameters<typeof appendChatMessage>[0]>;
  sessionId: string;
  agent: ChatAgent;
  prompt: string;
  projectPath: string | null;
  /**
   * 覆盖工作目录；缺省沿用 `projectPath`。
   *
   * 参谋用它指向独立档案目录（`userData/chief-of-staff`），从而**读不到项目源码**。
   * 判定写在 `invokeChannel` 里而不是各调用点——漏一处就是权限泄漏，
   * 而且症状是「参谋突然知道项目细节」，不会报任何错（17 号稿 §C.10 第 1 条）。
   */
  workDir?: string;
  /**
   * 每轮注入的记忆片段（参谋专用）；缺省或空串时提示词**逐字不变**。
   *
   * 不写进群公告：公告是团队配置，用户可编辑；档案片段每轮不同且要留痕。
   */
  memoryBlock?: string;
  signal: AbortSignal;
  /** 档位缺省/脏值一律按 plan 处理，绝不在这一层猜 */
  permission?: ChatPermission;
  /**
   * 本轮已落盘的 MCP 配置与档位；缺省表示不接码盾 MCP。
   *
   * 由 `runRound` 在轮次开始前统一准备（见 `mcp-prepare.ts`），
   * 这里只按 provider 取各自那份路径 —— 各家不再自己写盘。
   */
  mcp?: { prepared: PreparedMcp; tier: McpTier };
  onStream: (agentKey: string, name: string, text: string) => void;
  /** 工具调用进度：执行档的「做了什么」就靠这条通道 */
  onTool: (agentKey: string, name: string, call: ToolCall) => void;
  /** 待办清单快照：执行者自报的 todo 列表 */
  onTodo: (agentKey: string, name: string, todos: readonly TodoItem[]) => void;
}

/** 不认识 provider 时的失败结果：明确说是哪一家不支持，而不是静默空台词 */
function unsupportedChannel(agent: ChatAgent): ChannelRunResult {
  return {
    ok: false,
    text: '',
    sessionId: agent.sessionId,
    costUsd: 0,
    error: `不支持的厂商通道：${agent.provider}`,
  };
}

/**
 * 真正调用一次通道，并在超时后按同一会话续跑一次。
 *
 * 超时续跑的理由：会话与已改的文件都还在，重开新会话等于把进度丢掉。
 * 只在拿到 sessionId 且不是用户主动中止时重试 —— 前者保证续得上，
 * 后者保证点了「中止」就真的停，不会偷偷再跑一轮。
 */
async function invokeChannel(opts: SpeakOpts, channel: NonNullable<ReturnType<typeof getChannel>>): Promise<ChannelRunResult> {
  const { agent } = opts;
  const call = (prompt: string, sid: string | null): Promise<ChannelRunResult> =>
    channel.run({
      prompt,
      model: agent.model ?? undefined,
      sessionId: sid,
      // 参谋传 workDir（独立档案目录），缺省才回落到项目路径。
      // 判定收在这一处：漏透传的后果是参谋能读到全部项目源码，且不报任何错。
      cwd: opts.workDir ?? opts.projectPath ?? undefined,
      signal: opts.signal,
      permission: normalizeChatPermission(opts.permission),
      mcp: opts.mcp
        ? {
            configPath: mcpConfigPathFor(opts.mcp.prepared, agent.provider),
            tier: opts.mcp.tier,
          }
        : undefined,
      onStream: (accumulated) => opts.onStream(agent.key, agent.name, accumulated),
      onTool: (c) => opts.onTool(agent.key, agent.name, c),
      onTodo: (todos) => opts.onTodo(agent.key, agent.name, todos),
    });

  const result = await call(opts.prompt, agent.sessionId);
  if (!result.ok && !opts.signal.aborted && isTimeoutFailure(result.error) && result.sessionId) {
    return call(`${opts.prompt}\n\n${TIMEOUT_RESUME_NOTE}`, result.sessionId);
  }
  return result;
}

/**
 * 让一个参与者发言并落库。
 *
 * 失败也返回而不抛错 —— 单个参与者超时不该中断整轮，其他人还有话要说。
 */
export async function speakOnce(opts: SpeakOpts): Promise<SpokenResult> {
  const { db, sessionId, agent } = opts;

  const channel = getChannel(agent.provider);
  const result: ChannelRunResult = channel
    ? await invokeChannel(opts, channel)
    : unsupportedChannel(agent);

  // 会话 id 变了有两种情况，含义完全不同（见 `SpokenResult.sessionReset`）：
  // - 原来为空 → 首次建会话，没什么可丢的
  // - 原来非空 → 死会话被重开，上下文归零，这是一次**静默失忆**
  const sessionReset =
    Boolean(agent.sessionId) && Boolean(result.sessionId) && result.sessionId !== agent.sessionId;

  // 首次发言后拿到会话 id：续聊靠它，丢了就失忆
  if (result.sessionId && result.sessionId !== agent.sessionId) {
    setChatAgentSessionId(db, sessionId, agent.key, result.sessionId);
  }

  const failed = !result.ok || result.text.trim() === '';
  // 有正文就保留正文（用户能看到模型说了什么），但错误原因必须一并呈现
  const content = failed
    ? failedContent(`${agent.name}`, result.text, result.error)
    : result.text;

  const row = appendChatMessage(db, {
    sessionId,
    authorKind: 'agent',
    authorKey: agent.key,
    agentSessionId: result.sessionId,
    content,
    costUsd: result.costUsd,
    failed,
  });

  return {
    agent,
    message: toChatMessage(row),
    costUsd: result.costUsd,
    tokens: result.tokens,
    sessionReset,
    // 原因优先取通道的 `error`；没有就退回落库正文（未登录那类情况把原因
    // 说成了「正文」，见 `failedContent` 的注释）
    failureReason: failed ? (result.error?.trim() || content) : undefined,
  };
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
async function openRound(opts: RoundOpts): Promise<{
  before: WorkspaceSnapshot | null;
  capture: RoundCapture | null;
}> {
  if (!canWriteFiles(opts.permission) || !opts.projectPath) {
    return { before: null, capture: null };
  }
  const before = await snapshotWorkspace(opts.projectPath);
  const capture = await beginWriteRound({
    projectPath: opts.projectPath,
    roundId: randomUUID(),
    snapshot: before,
  });
  return { before, capture };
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

/**
 * 收尾：轮后核对 + 记账 + 落库推送。
 *
 * 轮后快照只取一次，范围核对与改动账本共用 —— 两轮之间没有任何东西会改变
 * 结果，各跑一次 `git status -uall` 在大仓库上是几百毫秒到数秒的差别。
 */
async function closeRound(
  opts: RoundOpts,
  ctx: { before: WorkspaceSnapshot | null; capture: RoundCapture | null },
  results: SpokenResult[],
  attribution?: RoundAttribution,
): Promise<RoundSummary> {
  const { win, db, sessionId, emit } = opts;
  const { before, capture } = ctx;

  if (opts.signal.aborted) {
    // 用户主动停止：这一轮本来就没跑完，不拿半截状态去核对范围
    emit(win, { type: 'error', message: '已停止' });
    return { costUsd: 0, tokens: 0, allFailed: false, messages: [], changedFiles: 0 };
  }

  const after = before !== null ? await snapshotWorkspace(opts.projectPath as string) : null;
  const warning = await finishWriteAudit(opts.projectPath, opts.permission, before, after);
  const changedFiles = recordWriteLedger({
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
    return { costUsd: totalCost, tokens: totalTokens, allFailed: true, messages, changedFiles };
  }

  emit(win, {
    type: 'round-done',
    totalCostUsd: totalCost,
    totalTokens,
    warning: warning ?? undefined,
  });
  return { costUsd: totalCost, tokens: totalTokens, allFailed: false, messages, changedFiles };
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
  // 群里其他人的名字：让每家知道自己不是在独白。
  // 有 groupAgents 时以它为准：流水线一轮只开一个人，只列 speakers 会让它
  // 以为群里只有自己，因而看不到可交接的审查者
  const peers = (opts.groupAgents ?? speakers).map(
    (a) => `${a.name}(${providerLabel(a.provider)})`,
  );

  // 调度由模式推导：辩论要看到同轮前者才能挑漏洞，故串行；写档一律强制串行
  const serial =
    opts.mode === undefined ? opts.serial === true : chatModeSerial(opts.mode);
  const sinks = makeRoundSinks({ win: opts.win, speakers, emit: opts.emit });
  const attribution = makeAttribution(opts.speakers, opts.permission, ctx.before);
  const results = shouldRunSerial(serial, opts.permission)
    ? await runSerial(opts, makePromptBuilder(opts, peers), sinks, attribution)
    : await runConcurrent(opts, makePromptBuilder(opts, peers), sinks);
  return closeRound(opts, ctx, results, attribution);
}
