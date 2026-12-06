/**
 * 跨厂商多模型群聊 IPC（ipc/chat.ts）
 *
 * ## 三层结构（016 起）
 *
 *   群聊组 chat_group        稳定的团队：拉哪几家、各自的职责与人格
 *     └ 话题 chat_session    一次性的任务：在同一个群里为不同的事各开一次
 *         └ 参与者 chat_agent 会话内快照：各自持有独立的 CLI 会话钥匙
 *
 * 拆三层的理由是用法本身如此：成员一般只配一次，话题却要开很多次。
 * 压成两层的话，每开一个新话题都得重新拉一遍成员。
 *
 * ## 一次「发送」发生了什么
 *
 * 用户发言 → 落库 → 各家通道并发调用（默认）→ 每个增量实时推回 → 全部结束后记账。
 *
 * ## 为什么默认并发
 *
 * 跨厂商群聊的价值是「同时看多家观点」，一轮耗时 = 最慢那家。
 * 串行模式（后者看到前者再反驳）保留为可选项：更接近真人会议，但 N 家 = N 倍延迟。
 *
 * ## 为什么每家独立会话
 *
 * 共享会话会让各家上下文趋同，聊几轮就开始互相附和。
 * `chat_agent.agent_session_id` 就是各家的续聊钥匙
 * （Claude/Gemini/Cursor 是 uuid，Codex 是 thread_id，OpenCode 是 ses_ 前缀 id）。
 *
 * 一轮讨论的执行细节在 `chat-round.ts`，组 CRUD 在 `chat-groups.ts`，
 * 参与者种子逻辑在 `chat-agents.ts`，本文件只管会话与发送的 IPC 注册与入参校验。
 */
import { ipcMain, BrowserWindow, app } from 'electron';
import {
  deleteChatAgent,
  getChatGroup,
  getChatSession,
  getChatSessionRound,
  getChatSessionRoundCapExtra,
  listChatAgents,
  listChatMessages,
  upsertChatAgent,
} from '@zh/db';
import {
  BUILTIN_AGENTS,
  canWriteFiles,
  normalizeChatPermission,
  parseMentions,
  pickSpeakersForMode,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
} from '../../src/agent-chat/chat-core';
import { normalizeChatAgentRole, roleChangeRejection } from '../../src/agent-chat/chat-role';
import type {
  RemoveAgentPayload,
  SendPayload,
  UpsertAgentPayload,
} from '../../src/agent-chat/chat-contract';
import {
  countUserRounds,
  effectiveRoundCap,
  normalizeSessionMode,
  roundBudgetRejection,
  type ChatSessionMode,
} from '../../src/agent-chat/chat-session-mode';
import { normalizeIncomingAttachments } from '../../src/agent-chat/chat-attachments';
import type { ChatAttachmentRef } from '@zh/db';
import { importAttachments } from '../chat-attachment-store';
import { registerChatAttachmentIpc } from './chat-attachments';
import { registerChatProbeIpc } from './chat-probe';
import { runAutoDiscussion } from './chat-autorounds';
import {
  handoffChainOf,
  invalidateChainOnStop,
  registerHandoffIpc,
  resetHandoffChain,
} from './chat-handoff-ipc';
import { prepareMcpConfigs, type PreparedMcp } from '../mcp-prepare';
import { resolveMcpServerPath } from '../agent-channels/mcp-injection';
import { normalizeMcpTier, type McpTier } from '../mcp-tier';
import { ensureAgents, toChatAgent, toChatMessage } from './chat-agents';
import { registerChatGroupIpc } from './chat-groups';
import { registerChatLedgerIpc } from './chat-ledger';
import { registerCreateSession, registerSessionRead } from './chat-session-ipc';
import { registerRoundCapIpc } from './chat-round-cap';
import { registerProfileProposalIpc } from './chat-profile-ipc';
import { auditProfileProposal } from './staff-profile-write';
import { STAFF_AGENT_KEY, ensureStaffGroup, isStaffGroupId } from './staff-group';
import { staffModeRejection, staffRoundOpts } from './staff-session-opts';
import { announceStaffNotices, announceStaffSameOrigin } from './staff-notices';
import { ensureStaffArchive, migrateStaffArchiveOnce } from './staff-archive';
import { recordUserMessage } from './chat-user-message';
import { withSessionId, type ChatEvent } from './chat-events-type';
import { RunningRegistry, registerConcludeHandler, registerStopHandler } from './running-registry';
import { getDb, requireDbReady, whenDbReady } from '../ipc-context';

const EVENT_CHANNEL = 'chat:event';

/** 进行中的群聊：按窗口 id 记录，用于中断与防并发 */
const running = new RunningRegistry();

/**
 * 推一条事件给界面，并打上它所属的会话。
 *
 * 同一窗口只允许一轮在跑，但用户可以切去看别的群 —— 那一轮仍在后台继续，
 * 事件照旧推到这个窗口。没有会话 id，渲染层就只能把「后台群刚说的话」
 * 追加进当前打开的群，参谋群里出现 Gemini/GLM 就是这么来的（2026-12-05）。
 *
 * 因此 `sessionId` 是**必填**，不是可选装饰：渲染层的 `onEvent` 收的是
 * `unknown`、`ChatEventPayload.sessionId` 也是可选，类型系统在那一侧拦不住
 * 漏传。把它做成必填，漏传就在这里编译不过，而不是上线后静默丢事件。
 */
function emit(win: BrowserWindow, event: ChatEvent, sessionId: string): void {
  if (win.isDestroyed()) return;
  win.webContents.send(EVENT_CHANNEL, withSessionId(event, sessionId));
}

/** 参与者与通道探测 */
/**
 * `chat:upsertAgent` 的校验与落库（从 registerAgentIpc 拆出，守住 80 行门禁）。
 *
 * 校验放这里而不是散在 handler 里：失败原因都沿同一形状返回，调用方只负责
 * 等库就绪与短路「数据库不可用」。
 */
function upsertAgentFromPayload(
  db: NonNullable<ReturnType<typeof getDb>>,
  payload: UpsertAgentPayload,
): { ok: true; agent: ReturnType<typeof toChatAgent> } | { ok: false; error: string } {
  if (!payload.name.trim()) return { ok: false, error: '参与者名不能为空' };
  if (!payload.provider.trim()) return { ok: false, error: '必须指定厂商通道' };

  /**
   * 参谋会话里不许出现第二个参与者。
   *
   * ## 为什么这条必须在这里也拦一次
   *
   * 组配置那张表（`chat_group_member`）已经锁死了，但**会话内的参与者是另一张表**
   * （`chat_agent`），而 `chat:upsertAgent` 只认 `sessionId`，完全绕过组表。
   * 2026-12-02 实测：参谋会话里被写进了 8 个参与者，且不经过 `chatGroups:*`。
   *
   * 判据用会话真正所属的组（`getChatSession`），不是调用方声称的组 ——
   * 参数里的组 id 可以被传错，而"这个会话属于谁"是库里的既成事实。
   */
  const sessionGroupId = getChatSession(db, payload.sessionId)?.group_id;
  if (isStaffGroupId(db, sessionGroupId) && payload.agentKey !== STAFF_AGENT_KEY) {
    return { ok: false, error: '参谋是一对一对话，不能添加其他参与者' };
  }

  // 同一场讨论内角色不可变：已有发言后再换分工，会让前面的只读结论失去归属
  const existing = listChatAgents(db, payload.sessionId).find(
    (a) => a.agent_key === payload.agentKey,
  );
  const roleRejection = roleChangeRejection(
    existing?.role,
    normalizeChatAgentRole(payload.role),
    listChatMessages(db, payload.sessionId).length > 0,
  );
  if (roleRejection) return { ok: false, error: roleRejection };

  const row = upsertChatAgent(db, {
    sessionId: payload.sessionId,
    agentKey: payload.agentKey,
    provider: payload.provider,
    model: payload.model ?? null,
    name: payload.name.trim(),
    duty: payload.duty.trim(),
    // 脏值一律落到 executor：角色决定默认权限，不能在 IPC 边界猜
    role: normalizeChatAgentRole(payload.role),
    // 人格提示词可以为空：留给该厂商的默认风格
    systemPrompt: payload.systemPrompt,
    sortOrder: payload.sortOrder ?? 0,
  });
  return { ok: true, agent: toChatAgent(row) };
}

function registerAgentIpc(): void {
  ipcMain.handle('chat:upsertAgent', async (_e, payload: UpsertAgentPayload) => {
    await whenDbReady();
    const db = getDb();
    if (!db) return { ok: false, error: '数据库不可用' };
    return upsertAgentFromPayload(db, payload);
  });

  /**
   * 移除当前话题里的参与者。
   *
   * 只删 `chat_agent` 这一行：历史消息按 `author_key` 存着，删成员不会连带删
   * 聊天记录（渲染层找不到名字时回落展示）。组配置那张表由页面层另走
   * `chatGroups:removeMember`，两者必须一起做，否则换话题时人又被种回来。
   */
  ipcMain.handle('chat:removeAgent', async (_e, payload: RemoveAgentPayload) => {
    await whenDbReady();
    const db = getDb();
    if (!db) return { ok: false, error: '数据库不可用' };
    const sessionId = payload?.sessionId?.trim() ?? '';
    const agentKey = payload?.agentKey?.trim() ?? '';
    if (!sessionId || !agentKey) return { ok: false, error: '缺少会话或参与者标识' };
    deleteChatAgent(db, sessionId, agentKey);
    return { ok: true };
  });

  /** 内置参与者模板：界面「添加参与者」时预填 */
  ipcMain.handle('chat:builtinAgents', () =>
    BUILTIN_AGENTS.map((a) => ({
      key: a.key,
      name: a.name,
      provider: a.provider,
      model: a.model,
      duty: a.duty,
      systemPrompt: a.systemPrompt,
    })),
  );
}

/**
 * 发送一条用户发言并触发一轮讨论。
 *
 * 不 await 整轮：并发一轮也要 20 秒以上，await 会让 IPC 挂起、界面像卡死。
 * 立即返回后所有进展走 `chat:event` 推送。
 */
/**
 * `chat:send` 的业务主体：落库用户发言、挑出发言者、起一轮讨论。
 *
 * 与 handler 分开是为了让 handler 只做「IPC 边界校验 + 异常翻译」，
 * 主体本身也能被单测直接驱动（不必构造 BrowserWindow 与 IPC 事件）。
 */
/** `handleSend` 的入参：收成对象是为了不超过参数个数门禁，也让调用处意图更清楚 */
interface SendContext {
  db: NonNullable<Awaited<ReturnType<typeof requireDbReady>>>;
  win: BrowserWindow;
  payload: SendPayload;
  text: string;
  /**
   * 已经拷进会话附件目录的附件（handler 层完成落盘）。
   *
   * 落盘放在 handler 而不是这里：附件是**副作用**（写磁盘），
   * 而 `handleSend` 被单测直接调用，让它去 `app.getPath('userData')`
   * 会把测试拖进真实文件系统（与本文件「主体可被单测驱动」的约定相悖）。
   */
  attachments: ChatAttachmentRef[];
  permission: ChatPermission;
  controller: AbortController;
  /**
   * 已绑定本会话 id 的事件发射器。
   *
   * 不能让业务主体继续用模块级的 `emit`：那一份不知道这条事件属于谁，
   * 用户在别的群里时会把后台发言推成一锅（2026-12-05 报障）。
   */
  emit: (win: BrowserWindow, event: ChatEvent) => void;
  /**
   * 本轮序号（用户触发轮）。由 handler 在开跑前算定并传进来：
   * 同一份判据既用于轮次上限拦截，也用于提示词判断「收束轮」，
   * 两处各算一次会出现「拦截说第 10 轮、提示词说第 9 轮」的漂移。
   */
  startingRound: number;
  /**
   * 本会话的有效轮次上限（硬顶 + 手动解除的额度）。
   *
   * 与 `startingRound` 同源：上限判据在 handler 里算一次、提示词判「收束轮」用它，
   * 两处各算会出现「拦截按 10 轮、提示词按 20 轮」的漂移。
   */
  roundCap: number;
  /**
   * 本会话是否属于参谋群（`prepareSend` 算定，**全流程唯一判据**）。
   *
   * 24 号稿 R3：原先 `handleSend` 自己再查一次库，与 `prepareSend` 里的
   * 那次各算一遍；两处将来任一处改判据就会出现「MCP 跳过了但轮次参数没跳过」
   * 这类半截状态。现在只算一次，往下传。
   */
  staffSession: boolean;
  /**
   * 本轮已落盘的码盾 MCP 配置。
   *
   * 由 handler 层准备（这里才有 `app.getPath('temp')`），业务主体只负责往下传 ——
   * 与 `chat-round.ts` 不碰 Electron API 的理由相同：那个模块被单测直接 import。
   *
   * 参谋会话为 `undefined`：参谋只谈判断（17 号稿 §C.6），不该看到码盾的扫描工具，
   * 也就不该为它落一份配置。见 24 号稿 R3。
   */
  mcp: { prepared: PreparedMcp; tier: McpTier } | undefined;
}

/**
 * 本群当前的群公告（没有群 / 没写公告时为空串）。
 *
 * **每一轮都从库里现读**，不在建会话时快照：公告是团队约定，群主改完之后
 * 现存话题也必须立刻按新约定办事。这一点与会话成员不同 —— 成员是「建它那一刻
 * 的快照」（各家 CLI 的续聊钥匙绑在人身上），而公告只是一段文字约束。
 *
 * 早期根本没有这条读取：公告只被渲染成界面横幅，主进程开轮时手里没有它，
 * 于是六个 Agent 一致回答「群公告我这边没看到，贴一下原文」（2026-11-29 实测）。
 */
function groupAnnouncementOf(db: SendContext['db'], groupId: string | null | undefined): string {
  if (!groupId) return '';
  return getChatGroup(db, groupId)?.announcement ?? '';
}

/**
 * 用户发言先落库，并顺手维护会话标题与群活跃时间。
 *
 * 独立成函数是为了让 `handleSend` 只保留「判定与调度」：落库这三步在
 * 任何分支之前都必须完成，混进主流程会让「哪些是失败前必须做的」看不清。
 */
/**
 * 本轮「按哪个模式、谁发言」的判据（从 `handleSend` 提取，守住 80 行门禁）。
 *
 * ## 三条判据的顺序是刻意的
 *
 * 1. **归一化**：脏值在 IPC 边界收口，缺省保持 `undefined`，让旧调用方的
 *    提示词逐字不变。
 * 2. **档位拒绝看的是「用户请求的模式」**：提前兜底成 `undefined` 会让
 *    「参谋 + 执行档」被静默放行 —— 这是安全边界，不能打折。
 * 3. **回落发生在拒绝之后**：参谋把 debate/rebut 落回无模式（24 号稿 R4），
 *    但 execute/pipeline 已经在第 2 步被拒掉了，走不到这里。
 *
 * ## 为什么「模式」与「发言人」必须一起算
 *
 * `pickSpeakersForMode` 的行为完全由模式决定（执行档只取一人）。分开算的话，
 * 两处各自归一化一次，迟早在某个档位上给出不一致的结论，而症状是
 * 「界面说辩论、实际只有一个在说话」这类不报错的错。
 */
function planSpeakers(input: {
  agents: readonly ChatAgent[];
  staffSession: boolean;
  text: string;
  mode: string | undefined;
  mention: readonly string[] | undefined;
}):
  | { ok: true; mode: ChatSessionMode | undefined; speakers: ChatAgent[] }
  | { ok: false; error: string } {
  const requested = input.mode === undefined ? undefined : normalizeSessionMode(input.mode);
  const rejection = staffModeRejection(input.staffSession, requested);
  if (rejection) return { ok: false, error: rejection };

  // 参谋回落成「无模式」：轮次上限 / 自动续跑 / 收敛判定 / 收束轮都是为多模型
  // 辩论设计的，而模式是应用级偏好，用户上次在项目群选的「辩论」会被渲染层带上来
  const mode = input.staffSession ? undefined : requested;
  // @ 提及既可能来自输入框的显式选择，也可能来自正文里的 @名字
  const mention = [
    ...new Set([...(input.mention ?? []), ...parseMentions(input.text, input.agents)]),
  ];
  // 执行档只允许一个执行者：多人同时改同一工作区会互相覆盖
  const speakers = pickSpeakersForMode(mode, input.agents, mention);
  if (speakers.length === 0) return { ok: false, error: '没有可发言的参与者' };
  return { ok: true, mode, speakers };
}

type StaffSendPlan =
  | {
      ok: true;
      mode: ChatSessionMode | undefined;
      speakers: ChatAgent[];
      staffOpts: Awaited<ReturnType<typeof staffRoundOpts>>;
    }
  | { ok: false; error: string };

/**
 * 参谋参数与发言人规划。
 *
 * 从 `handleSend` 抽出：这一段既读档案（异步）又决定本轮谁发言，和“落库、
 * 开轮”是两件事。抽出来之后 `handleSend` 只剩调度顺序，不再因几行注释
 * 顶到 80 行门禁。群聊侧 `staffRoundOpts` 返回空对象，行为与旧路径逐字相同。
 */
async function planStaffSend(
  ctx: SendContext,
  agents: readonly ChatAgent[],
): Promise<StaffSendPlan> {
  const { db, win, payload, staffSession, text, emit } = ctx;
  const staffOpts = await staffRoundOpts(db, staffSession, payload.sessionId, text);
  announceStaffSameOrigin({ emit, win, db, sessionId: payload.sessionId, isStaff: staffSession });
  const plan = planSpeakers({
    agents,
    staffSession,
    text,
    mode: payload.mode,
    mention: payload.mention,
  });
  if (!plan.ok) return plan;
  return { ...plan, staffOpts };
}

async function handleSend(
  ctx: SendContext,
): Promise<{ ok: true; userMessage: ChatMessage } | { ok: false; error: string }> {
  const { db, win, payload, attachments, permission, controller, mcp, startingRound, roundCap, emit } =
    ctx;
  const { text } = ctx;
  const session = getChatSession(db, payload.sessionId);
  // 参谋会话不属于任何项目，参数与群聊不同（17 号稿 §C.6）。判定**只做一次**，
  // 后续各分支共用——分散判定迟早有一处漏掉，症状是参谋能读到项目源码。
  // 24 号稿 R3 起由 `prepareSend` 带下来：MCP 跳过与轮次参数用的是同一个判据。
  const staffSession = ctx.staffSession;
  // 用户亲自发新消息 = 新任务：上一场的交接链到此为止
  resetHandoffChain(db, payload.sessionId);
  const agents = await ensureAgents(db, payload.sessionId, session?.group_id ?? null);
  if (agents.length === 0) return { ok: false, error: '群里没有参与者' };

  // 用户发言先落库：即使后面全部失败，说过的话也不该丢
  const { userMessage, history } = recordUserMessage({
    db,
    sessionId: payload.sessionId,
    text,
    attachments,
    session,
  });
  const planned = await planStaffSend(ctx, agents);
  if (!planned.ok) return { ok: false, error: planned.error };
  const { mode, speakers, staffOpts } = planned;

  void runAutoDiscussion({
    startingRound,
    // 有效上限跟着开轮参数走：自动续跑、收敛判定与提示词三处都用它，
    // 否则用户点了「再续 10 轮」，这轮讨论照样在第 10 轮就被自己收尾
    roundCap,
    shouldConclude: () => running.isConcludeRequested(win.id),
    win,
    db,
    sessionId: payload.sessionId,
    projectPath: payload.projectPath ?? null,
    speakers,
    // 全员名单：流水线的交接目标（审查者）不在本轮 speakers 里，
    // 没有它 HANDOFF 会被判成「目标不在群里」
    groupAgents: agents,
    // 历史里已包含用户刚说的这句，而 buildChatPrompt 会单独带上 userInput，
    // 故这里排除它，避免同一句话出现两次让模型以为是重复提问
    history: history.filter((m) => m.id !== userMessage.id),
    userInput: text,
    attachments,
    // 群公告：开轮时现读，之后每一轮（含自动续跑与收束轮）都由 RoundOpts 带下去。
    // 不在建会话时快照 —— 群主改了公告，现存话题也必须立刻按新约定办事。
    announcement: groupAnnouncementOf(db, session?.group_id),
    ...announceStaffNotices(emit, win, payload.sessionId, staffOpts),
    staffAgentKey: staffSession ? STAFF_AGENT_KEY : undefined,
    onProfileProposal: (proposal) => {
      void auditProfileProposal(proposal);
    },
    signal: controller.signal,
    mode,
    permission,
    mcp,
    emit,
    handoffChain: handoffChainOf(db, payload.sessionId),
    // C4：判定者不可用时启用重复度规则降级。该规则在 AutoDiscussionOpts 里
    // 默认关闭，发送路径显式开启；要关掉改这一行或传 false。
    ruleConvergence: true,
  })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      emit(win, { type: 'error', message: `群聊异常终止：${msg}` });
    })
    .finally(() => {
      running.done(win.id);
    });

  return { ok: true, userMessage };
}

/**
 * 发送前的校验与准备：会话、附件、权限档、轮次预算。
 *
 * ## 为什么这一整块必须早于 `running.start`
 *
 * 校验若发生在登记之后，拒绝会让该窗口的并发槽位漏掉，之后再也发不了言。
 * 所以「凡是可能返回失败的事」都集中到这里，调用方拿到结果才去占槽位。
 *
 * ## 为什么附件要先落盘
 *
 * 拷贝失败时用户还没花钱、也没占住 running 登记，重选一次即可。只带了附件、
 * 一个字没打的发言同样是合法的（用户发一份报错日志让群里看，就是这种）。
 */
type PreparedSend =
  | {
      ok: true;
      text: string;
      sessionId: string;
      permission: ChatPermission;
      attachments: ChatAttachmentRef[];
      startingRound: number;
      roundCap: number;
      /**
       * 本会话是否属于参谋群。在这里算定并往下传（R3）：
       * MCP 是否准备、参谋参数是否注入、是否发档案降级提示，全部用它。
       */
      staffSession: boolean;
    }
  | {
      ok: false;
      error: string;
      /**
       * 这次失败是「轮次上限」而不是别的。
       *
       * 界面据此把错误条换成「再续 N 轮」的按钮：只给一句红字的话，
       * 用户除了新开话题（等于让各家 CLI 全部失忆）没有别的出路。
       * 用布尔标记而不是让渲染层去匹配文案：文案随时会改写，匹配不上就静默失去入口。
       */
      capReached?: true;
      /** 已达的上限（按钮上要写明「再续到第几轮」） */
      cap?: number;
    };

async function prepareSend(
  db: NonNullable<Awaited<ReturnType<typeof requireDbReady>>>,
  payload: SendPayload,
): Promise<PreparedSend> {
  const text = (payload.text ?? '').trim();

  // 会话 id 先验一遍：它会被拼进附件目录路径（`sessionAttachmentDir` 会再校验一次），
  // 缺省或脏值在这里就返回可读错误，而不是让异常顺着 IPC 变成前端的一次失败发送
  const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
  if (sessionId === '') return { ok: false, error: '会话不存在，请重新打开话题' };

  // 附件在**开始一轮之前**落盘（理由见函数头）
  const incoming = normalizeIncomingAttachments(payload.attachments);
  if (!incoming.ok) return { ok: false, error: incoming.error };
  if (text === '' && incoming.list.length === 0) {
    return { ok: false, error: '发言不能为空' };
  }

  const imported = await importAttachments({
    userDataDir: app.getPath('userData'),
    sessionId,
    sources: incoming.list,
  });
  if (!imported.ok) return { ok: false, error: imported.error };

  // IPC 边界不信任渲染层：脏值 / 缺省一律归一化回只读档。
  // 写档却没有绑定项目目录时必须拒绝 —— 否则 CLI 会落在 Electron 自己的
  // cwd 上执行写操作，且事后范围核对无从谈起。这是硬约束，不是 UI 提示。
  const permission = normalizeChatPermission(payload.permission);
  if (canWriteFiles(permission) && !payload.projectPath?.trim()) {
    return { ok: false, error: '允许修改文件前，请先在项目中绑定要操作的项目目录。' };
  }

  // 轮次判据在开跑前算定：取「已落库轮次」与「用户发言条数」的大者，兼容
  // 020 迁移前的旧会话（它们 round_seq 是 0，但用户已经聊过若干轮）。
  const startingRound =
    Math.max(
      getChatSessionRound(db, sessionId),
      countUserRounds(listChatMessages(db, sessionId).map(toChatMessage)),
    ) + 1;
  // 有效上限 = 硬顶 + 本会话手动解除的额度。用户点过「再续 10 轮」之后，
  // 这里必须放行 —— 否则解除功能只改了界面，拦截仍按旧上限把人挡在门外
  const roundCap = effectiveRoundCap(getChatSessionRoundCapExtra(db, sessionId));
  // 参谋不受讨论轮次硬顶约束（`roundBudgetRejection` 的第四参数）。
  // 判据用会话真正所属的组，不信调用方声称的：与 `upsertAgentFromPayload`
  // 里那条参谋守卫同一口径。
  const staffSession = isStaffGroupId(db, getChatSession(db, sessionId)?.group_id);
  // 执行与流水线不设轮数上限，故把模式一并传进去（拦截只对讨论三档生效）
  const capError = roundBudgetRejection(
    startingRound - 1,
    payload.mode === undefined ? undefined : normalizeSessionMode(payload.mode),
    roundCap,
    staffSession,
  );
  // capReached 让界面知道「这条错误有出路」：把它换成可点的解除按钮，
  // 而不是只给一句红字把人推去新开话题
  if (capError) return { ok: false, error: capError, capReached: true, cap: roundCap };

  return {
    ok: true,
    text,
    sessionId,
    permission,
    attachments: imported.attachments,
    startingRound,
    roundCap,
    staffSession,
  };
}

/**
 * 落盘 MCP 配置。
 *
 * 失败时 prepared 的两项为 null，各通道据此降级为「无检测数据」。
 * 这里绝不抛错 —— MCP 接不上不该让整轮讨论失败（用户宁可看到六家正常发言）。
 *
 * 返回类型直接取 `SendContext['mcp']`：档位与准备好的配置是同一份定义，
 * 不另立一个同名类型，免得日后两边字段漂移。
 */
async function prepareRoundMcp(
  permission: ChatPermission,
): Promise<NonNullable<SendContext['mcp']>> {
  return {
    prepared: await prepareMcpConfigs({
      tempRoot: app.getPath('temp'),
      serverPath: resolveMcpServerPath(__dirname),
      tier: normalizeMcpTier(permission),
    }),
    // 档位与权限档同名同义，故直接复用：一处定义，不会漂移成假开关
    tier: normalizeMcpTier(permission),
  };
}

function registerSendIpc(): void {
  ipcMain.handle('chat:send', async (event, payload: SendPayload) => {
    const db = await requireDbReady();
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!db || !win) return { ok: false, error: '数据库或窗口不可用' };

    const prepared = await prepareSend(db, payload);
    // capReached / cap 要原样回给渲染层：那是「这条错误可以用按钮解决」的唯一凭据
    if (!prepared.ok) {
      return prepared.capReached === true
        ? { ok: false, error: prepared.error, capReached: true, cap: prepared.cap }
        : { ok: false, error: prepared.error };
    }
    const { text, permission, attachments, startingRound, roundCap, staffSession } = prepared;

    // 校验全部通过后才占槽位：拒绝若发生在登记之后，槽位会漏掉。
    // 顺手登记会话 id：中止时要按它作废交接链（需求稿六）
    const controller = running.start(win.id, payload.sessionId);
    if (!controller) return { ok: false, error: '上一轮还在进行，请稍候或先停止' };

    // 参谋不需要码盾的扫描工具，也就不为它落一份临时配置（24 号稿 R3）。
    // 准备 MCP 有真实副作用（写 `app.getPath('temp')`），给用不上的会话做，
    // 既浪费一次写盘，也会让参谋的提示词里出现一段它不该看到的工具说明。
    const mcp = staffSession ? undefined : await prepareRoundMcp(permission);

    // 本轮的所有事件都绑定到这条会话：用户中途切去看别的群时，
    // 渲染层才能认出「这些发言不属于当前打开的会话」而不画进去。
    const emitForSession = (target: BrowserWindow, e: ChatEvent) =>
      emit(target, e, payload.sessionId);

    try {
      return await handleSend({
        db,
        win,
        payload,
        text,
        attachments,
        permission,
        controller,
        startingRound,
        roundCap,
        staffSession,
        mcp,
        emit: emitForSession,
      });
    } catch (err) {
      // 落库或校验阶段抛错时必须释放登记，否则该窗口再也发不了言
      running.done(win.id);
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `发送失败：${msg}` };
    }
  });

  // 中止成功才作废交接链（需求稿六）：没有任务在跑时点停止不该顺手清链
  registerStopHandler('chat:stop', running, '当前没有进行中的讨论', (sessionId) => {
    const db = getDb();
    if (db) invalidateChainOnStop(db, sessionId);
  });
  // 收束：不打断当前轮，跑完补一轮只出三项结论（与「停止」是两条路）
  registerConcludeHandler('chat:conclude', running, '当前没有进行中的讨论');
  registerRoundCapIpc();
  registerProfileProposalIpc();
}

export function registerChatIpc(): void {
  registerChatGroupIpc();
  // 参谋档案冷启动（24 号稿 R5）：**先迁移再补骨架**。
  // 顺序不能反：先补骨架会写出一份空 `index.md`，而迁移的判据正是
  // 「当前位置没有 index.md」——反过来做，旧档案就永远搬不过来了。
  //
  // 两件事都幂等且失败不阻断启动：档案是用户的长期数据，
  // 一次复制异常不该把应用挡在门外。异步链式：先迁移，再补骨架。
  void migrateStaffArchiveOnce()
    .catch(() => ({ migrated: false }))
    .then(() => ensureStaffArchive())
    .catch(() => ({ created: false }));
  // 参谋群冷启动：幂等，已存在则原样返回（17 号稿 §C.2）。
  // 放在注册阶段而不是 `handleSend` 里，是为了让用户在**第一次打开聊天页**
  // 就能看到参谋入口，而不是等到发出第一条消息之后。
  void requireDbReady().then((db) => {
    if (db) ensureStaffGroup(db);
  });
  registerChatLedgerIpc();
  registerChatAttachmentIpc();
  registerChatProbeIpc();
  registerCreateSession();
  registerSessionRead();
  registerAgentIpc();
  registerSendIpc();
  registerHandoffIpc({
    running,
    emit,
    prepareMcp: prepareRoundMcp,
    announcementOf: groupAnnouncementOf,
  });
}
