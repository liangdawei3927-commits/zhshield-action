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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  appendChatMessage,
  createChatSession,
  deleteChatAgent,
  deleteChatMessage,
  deleteChatSession,
  getChatGroup,
  getChatMessage,
  getChatSession,
  getChatSessionRound,
  listChatAgents,
  listChatMessages,
  listChatSessions,
  renameChatSession,
  touchChatGroup,
  upsertChatAgent,
} from '@zh/db';
import {
  BUILTIN_AGENTS,
  canWriteFiles,
  deriveTitle,
  normalizeChatPermission,
  parseMentions,
  pickSpeakersForMode,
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
  normalizeSessionMode,
  roundBudgetRejection,
} from '../../src/agent-chat/chat-session-mode';
import {
  attachmentOnlyText,
  normalizeIncomingAttachments,
} from '../../src/agent-chat/chat-attachments';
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
import { ensureStaffGroup, isStaffGroupId } from './staff-group';
import type { ChatEvent } from './chat-events-type';
import { RunningRegistry, registerConcludeHandler, registerStopHandler } from './running-registry';
import { getDb, requireDbReady, whenDbReady } from '../ipc-context';

const EVENT_CHANNEL = 'chat:event';

/** 进行中的群聊：按窗口 id 记录，用于中断与防并发 */
const running = new RunningRegistry();


function emit(win: BrowserWindow, event: ChatEvent): void {
  if (win.isDestroyed()) return;
  win.webContents.send(EVENT_CHANNEL, event);
}

/** 生成会话 id（前缀便于在库里一眼区分对象类型） */
function newSessionId(): string {
  return `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 新建话题。
 *
 * `groupId` 有值时先复制该组成员作为会话快照；无值时退回内置三家。
 * 两种情况都会顺手 touch 组，让「最近用过的群」浮到二级侧边栏上方。
 */
function registerCreateSession(): void {
  ipcMain.handle(
    'chat:createSession',
    async (
      _e,
      payload: { projectPath?: string | null; groupId?: string | null; title?: string } | undefined,
    ) => {
      const db = await requireDbReady();
      if (!db) return { ok: false, error: '数据库不可用' };

      const groupId = payload?.groupId ?? null;
      const id = newSessionId();
      const row = createChatSession(db, {
        id,
        projectId: payload?.projectPath ?? null,
        groupId,
        title: payload?.title?.trim() || '新话题',
      });
      const agents = await ensureAgents(db, id, groupId);
      if (groupId) touchChatGroup(db, groupId);
      return { ok: true, session: row, agents };
    },
  );
}

/** 会话的读取与删除（不含发送） */
function registerSessionRead(): void {
  ipcMain.handle('chat:listSessions', async (_e, projectPath?: string | null) => {
    await whenDbReady();
    const db = getDb();
    if (!db) return { ok: false, sessions: [], error: '数据库不可用' };
    return { ok: true, sessions: listChatSessions(db, projectPath ?? undefined) };
  });

  ipcMain.handle('chat:getSession', async (_e, sessionId: string) => {
    await whenDbReady();
    const db = getDb();
    if (!db) return { ok: false, error: '数据库不可用' };
    const session = getChatSession(db, sessionId);
    const agents = await ensureAgents(db, sessionId, session?.group_id ?? null);
    const messages = listChatMessages(db, sessionId).map(toChatMessage);
    return { ok: true, session, agents, messages };
  });

  ipcMain.handle('chat:deleteSession', async (_e, sessionId: string) => {
    await whenDbReady();
    const db = getDb();
    if (!db) return { ok: false, error: '数据库不可用' };
    deleteChatSession(db, sessionId);
    return { ok: true };
  });

  ipcMain.handle(
    'chat:renameSession',
    async (_e, payload: { sessionId: string; title: string }) => {
      await whenDbReady();
      const db = getDb();
      if (!db) return { ok: false, error: '数据库不可用' };
      const title = payload.title.trim();
      if (title === '') return { ok: false, error: '标题不能为空' };
      renameChatSession(db, payload.sessionId, title);
      return { ok: true };
    },
  );

  /**
   * 撤回自己的一条发言（用户气泡下方的「返回/撤回」按钮）。
   *
   * 只允许撤回**用户本人**的发言，并强制校验「这条确实属于该会话」：
   * IPC 边界是 any，`messageId` 可以被伪造；不校验就能删掉别的会话里的消息
   * （界面只显示当前会话，用户根本察觉不到删的是别处的记录）。
   *
   * Agent 的发言不在此列：它们不是用户说过的话，撤回它们等于篡改讨论记录。
   */
  ipcMain.handle(
    'chat:retractMessage',
    async (_e, payload: { sessionId: string; messageId: string }) => {
      await whenDbReady();
      const db = getDb();
      if (!db) return { ok: false, error: '数据库不可用' };
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      const messageId = Number(payload?.messageId);
      if (sessionId === '' || !Number.isInteger(messageId)) {
        return { ok: false, error: '缺少会话或消息标识' };
      }
      const row = getChatMessage(db, messageId);
      if (!row) return { ok: false, error: '消息不存在或已被撤回' };
      if (row.session_id !== sessionId) return { ok: false, error: '消息不属于该会话' };
      if (row.author_kind !== 'user') return { ok: false, error: '只能撤回自己的发言' };
      deleteChatMessage(db, messageId);
      return { ok: true };
    },
  );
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
   * 本轮序号（用户触发轮）。由 handler 在开跑前算定并传进来：
   * 同一份判据既用于轮次上限拦截，也用于提示词判断「收束轮」，
   * 两处各算一次会出现「拦截说第 10 轮、提示词说第 9 轮」的漂移。
   */
  startingRound: number;
  /**
   * 本轮已落盘的码盾 MCP 配置。
   *
   * 由 handler 层准备（这里才有 `app.getPath('temp')`），业务主体只负责往下传 ——
   * 与 `chat-round.ts` 不碰 Electron API 的理由相同：那个模块被单测直接 import。
   */
  mcp: { prepared: PreparedMcp; tier: McpTier };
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
function groupAnnouncementOf(
  db: SendContext['db'],
  groupId: string | null | undefined,
): string {
  if (!groupId) return '';
  return getChatGroup(db, groupId)?.announcement ?? '';
}

/**
 * 参谋档案目录（17 号稿 §C.4）。
 *
 * 与项目库、数据库**完全分开**：它不进 git、不进 `zh-codeshield.db`，
 * 清项目库、删项目、重置数据库都不影响它（16 号稿 §2.1 S1）。
 *
 * 单测直接调 `handleSend` 时没有 Electron 的 app 上下文，故惰性取——
 * 顶层调用 `app.getPath` 会让整个模块在测试里加载失败。
 */
function chiefOfStaffDir(): string {
  return join(app.getPath('userData'), 'chief-of-staff');
}

/**
 * 取出本轮要注入的档案片段（17 号稿 §C.5 / §七）。
 *
 * 只送**索引层**（`index.md`）而不是全量：档案会一直变厚，全量注入会让每一轮
 * 都贵且模糊；索引是手工维护、≤200 行、每条一句话的检索入口。
 * 具体条目由参谋在会话内按需自己读（它有这个目录的读权限）。
 *
 * 读不到时返回空串——空串会让提示词逐字不变，等于「本轮没有档案」，
 * 这比抛错打断整轮好：档案目录被用户挪走时，参谋还能当普通顾问用。
 */
function staffMemoryBlock(db: SendContext['db']): string {
  try {
    const index = readFileSync(join(chiefOfStaffDir(), 'index.md'), 'utf8').trim();
    if (index === '') return '';
    return index;
  } catch {
    return '';
  }
}

async function handleSend(
  ctx: SendContext,
): Promise<{ ok: true; userMessage: ChatMessage } | { ok: false; error: string }> {
  const { db, win, payload, attachments, permission, controller, mcp, startingRound } = ctx;
  const { text } = ctx;
  const session = getChatSession(db, payload.sessionId);
  // 参谋会话不属于任何项目，参数与群聊不同（17 号稿 §C.6）。判定只做一次，
  // 后续各分支共用——分散判定迟早有一处漏掉，症状是参谋能读到项目源码。
  const staffSession = isStaffGroupId(db, session?.group_id);
  // 用户亲自发新消息 = 新任务：上一场的交接链到此为止
  resetHandoffChain(db, payload.sessionId);
  const agents = await ensureAgents(db, payload.sessionId, session?.group_id ?? null);
  if (agents.length === 0) return { ok: false, error: '群里没有参与者' };

  // 只发了附件、一个字没打时补一句正文：空消息气泡在历史里长得像加载失败
  const content = text === '' ? attachmentOnlyText(attachments) : text;

  // 用户发言先落库：即使后面全部失败，说过的话也不该丢
  const userRow = appendChatMessage(db, {
    sessionId: payload.sessionId,
    authorKind: 'user',
    content,
    attachments,
  });
  const userMessage = toChatMessage(userRow);

  // 首条发言顺手定标题：列表里要能认出是哪次讨论
  const all = listChatMessages(db, payload.sessionId);
  if (all.filter((m) => m.author_kind === 'user').length === 1) {
    renameChatSession(db, payload.sessionId, deriveTitle(content));
  }
  if (session?.group_id) touchChatGroup(db, session.group_id);

  const history = all.map(toChatMessage);
  // 脏值在 IPC 边界归一化；缺省保持 undefined，让旧调用方的提示词逐字不变
  const mode = payload.mode === undefined ? undefined : normalizeSessionMode(payload.mode);
  // @ 提及既可能来自输入框的显式选择，也可能来自正文里的 @名字
  const mention = [...new Set([...(payload.mention ?? []), ...parseMentions(text, agents)])];
  // 执行档只允许一个执行者：多人同时改同一工作区会互相覆盖
  const speakers = pickSpeakersForMode(mode, agents, mention);
  if (speakers.length === 0) return { ok: false, error: '没有可发言的参与者' };

  // 参谋只谈判断，不代用户动手（17 号稿 §C.6）。
  //
  // 这两档**必须显式拒绝**，不能指望它们自然失败：
  // - `execute`：参谋是无执行者的单成员群，`pickSpeakersForMode` 照样返回自己，
  //   真正拦它的是「写档必须绑定 projectPath」那条——但参谋的 projectPath 恒为
  //   null，一旦哪天那条约束放宽，参谋就会静默获得改文件能力。
  // - `pipeline`：单成员跑流水线只会在「执行者/审查者」之间死循环。
  if (staffSession && (mode === 'execute' || mode === 'pipeline')) {
    return {
      ok: false,
      error: '参谋只做判断，不支持执行档与流水线档。要改代码请到项目群聊里。',
    };
  }

  void runAutoDiscussion({
    startingRound,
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
    // 参谋会话的三条特殊参数（17 号稿 §C.6）：
    //   workDir   —— 指向独立档案目录，使它**读不到项目源码**（§C.4）
    //   memoryBlock —— 每轮注入档案片段（§C.5）
    //   projectPath 仍为 null —— 它不属于任何项目
    // 群聊侧一律 undefined，提示词与旧行为逐字相同。
    ...(staffSession
      ? {
          workDir: chiefOfStaffDir(),
          memoryBlock: staffMemoryBlock(db),
        }
      : {}),
    signal: controller.signal,
    mode,
    permission,
    mcp,
    emit,
    handoffChain: handoffChainOf(db, payload.sessionId),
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
    }
  | { ok: false; error: string };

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
  // 执行档不套用 10 轮封顶（它有独立的步数保险），故把模式一并传进去
  const capError = roundBudgetRejection(
    startingRound - 1,
    payload.mode === undefined ? undefined : normalizeSessionMode(payload.mode),
  );
  if (capError) return { ok: false, error: capError };

  return { ok: true, text, sessionId, permission, attachments: imported.attachments, startingRound };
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
async function prepareRoundMcp(permission: ChatPermission): Promise<SendContext['mcp']> {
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
    if (!prepared.ok) return { ok: false, error: prepared.error };
    const { text, permission, attachments, startingRound } = prepared;

    // 校验全部通过后才占槽位：拒绝若发生在登记之后，槽位会漏掉。
    // 顺手登记会话 id：中止时要按它作废交接链（需求稿六）
    const controller = running.start(win.id, payload.sessionId);
    if (!controller) return { ok: false, error: '上一轮还在进行，请稍候或先停止' };

    const mcp = await prepareRoundMcp(permission);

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
        mcp,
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
}

export function registerChatIpc(): void {
  registerChatGroupIpc();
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
