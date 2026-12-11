/**
 * 一次发言的执行（从 `chat-round.ts` 拆出）。
 *
 * ## 为什么单独一个模块
 *
 * 这一层的职责是「让一位参与者说一次话，并把它落库」，与「这一轮怎么调度、
 * 什么时候停」是两件事。混在一起时 `chat-round.ts` 的代码行数会越过 400 的
 * 门禁阈值，而想单测「超时续跑会不会把进度丢掉」又得把整套调度搭起来。
 *
 * ## 为什么超时续跑在这里而不是调度层
 *
 * 它是**一次调用**内部的事：会话与已改的文件都还在，换个新会话等于把进度
 * 丢掉。放在调度层会让「续跑」变成两轮，改动账本里出现两批记录 ——
 * 用户撤销时根本分不清哪一半是哪次的。
 */
import { setChatAgentSessionId } from '@zh/db';
import {
  normalizeChatPermission,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
} from '../../src/agent-chat/chat-core';
import { getChannel } from '../agent-channels/registry';
import type { ChannelRunResult, TodoItem, ToolCall, ToolCallResult } from '../agent-channels/types';
import { mcpConfigPathFor, type PreparedMcp } from '../mcp-prepare';
import type { McpTier } from '../mcp-tier';
import { appendChatMessage } from '@zh/db';
import { toChatMessage } from './chat-agents';
import { failedContent } from './chat-round-failure';
import { resolveAutoModel } from '../../src/agent-chat/model-catalog';
import { discoverLocalModelsCached } from '../model-local-discovery';

function isTimeoutFailure(error: string | undefined): boolean {
  if (typeof error !== 'string') return false;
  return error.includes('响应超时') || error.includes('ETIMEDOUT');
}

/**
 * 本次发言实际传给 CLI 的模型名。
 *
 * - 用户显式选了档位 → 原样传（历史配置里清单外的值也照传，不能吞）。
 * - 空值（「自动」档）→ **在这里解析成该家最新最强的具体模型**再传：
 *   用户 2026-12-08 的要求是「默认就是系统自动读取最新、最强的那个」，
 *   所以「自动」不是「什么都不传、随 CLI 心情」，而是同一份纯函数
 *   （`resolveAutoModel`）在发言这一刻给出的答案 —— 与菜单、角标显示的
 *   是同一口径，界面上看到的模型就是实际调用的模型。
 *
 * 解析不出（通道没有 --model 参数 / 本机与内置都读不到名字）时返回
 * `undefined`：保持升级前「不传 --model」的行为，绝不乱传一个可能不存在的名字。
 */
async function effectiveModel(agent: ChatAgent): Promise<string | undefined> {
  const explicit = (agent.model ?? '').trim();
  if (explicit !== '') return explicit;
  try {
    const discovery = await discoverLocalModelsCached();
    return resolveAutoModel(agent.provider, discovery[agent.provider] ?? [])?.value || undefined;
  } catch {
    return undefined;
  }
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
  /** 工具结果：与上一条按 stepId 配对，界面据此显示「做得怎么样」 */
  onToolResult: (agentKey: string, name: string, result: ToolCallResult) => void;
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
  const model = await effectiveModel(agent);
  const call = (prompt: string, sid: string | null): Promise<ChannelRunResult> =>
    channel.run({
      prompt,
      model,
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
      onToolResult: (r) => opts.onToolResult(agent.key, agent.name, r),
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
