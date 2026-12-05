/**
 * 会话的创建、读取、重命名、删除与撤回 IPC（从 chat.ts 拆出，给会话 IPC 文件减行）。
 *
 * 与发送路径（`chat.ts` 的 `registerSendIpc`）分开：这里全是无模型调用的
 * 增删读改，失败原因与返回形状也单一，拆出来后会话主文件只留发送与编排。
 */
import { ipcMain } from 'electron';
import {
  createChatSession,
  deleteChatMessageWithReplies,
  deleteChatSession,
  getChatMessage,
  getChatSession,
  listChatMessages,
  listChatSessions,
  renameChatSession,
  touchChatGroup,
  deleteChatRoundSummariesByAnchor,
  listRoundIdsByAnchor,
} from '@zh/db';
import { ensureAgents, toChatMessage } from './chat-agents';
import { getDb, requireDbReady, whenDbReady } from '../ipc-context';
import { purgeRoundRecords, purgeSessionRoundRecords } from './chat-round-purge';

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
export function registerCreateSession(): void {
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
export function registerSessionRead(): void {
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
    // 先清轮次记录再删会话：摘要与账本不引用 chat_session（它们各自演进），
    // 没有外键兜底，漏了就是一堆指向已消失会话的孤儿行
    purgeSessionRoundRecords(db, sessionId);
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

  ipcMain.handle('chat:retractMessage', async (_e, payload: RetractPayload) => {
    await whenDbReady();
    const db = getDb();
    if (!db) return { ok: false, error: '数据库不可用' };
    return retractRound(db, payload);
  });
}

/** `chat:retractMessage` 的入参 */
interface RetractPayload {
  sessionId: string;
  messageId: string;
}

/**
 * 撤回自己发起的一轮（用户气泡下方的「撤回」按钮）。
 *
 * 抽成独立函数是为了让 `registerSessionRead` 守住 long-method 门禁（80 行）：
 * 撤回的校验规则连同它的来龙去脉本来就是一件独立的事，
 * 混在注册函数里会让它读起来像「注册了几条 IPC」而不是「撤回怎么判」。
 *
 * ## 只允许撤回用户本人发起的轮次
 *
 * 两条校验缺一不可：
 * - **必须属于该会话**：IPC 边界是 any，`messageId` 可以被伪造；不校验就能
 *   删掉别的会话里的消息（界面只显示当前会话，用户根本察觉不到）。
 * - **必须是用户发言**：拿一条 Agent 回复当起点，区间会落在轮次中间，
 *   删出半轮残片。数据层也有一份同样的判据，这里负责给出人话错误。
 *
 * ## 删的是整轮，不是一行（2026-12-02 用户要求）
 *
 * 原先只删用户那一行，Agent 的回复原样留着，理由是「撤回 AI 发言等于篡改
 * 讨论记录」。结果更糟：界面上剩下几条 AI 在回答一个没人问过的问题，而模型
 * 下一轮读历史时仍然看得到 —— 那句话没被撤回，只是用户自己看不见了。
 *
 * 用户原话：「删除我发的记录的时候，其他 Agent 的记录应该也同时删除」。
 * 边界推导在 `deleteChatMessageWithReplies` 里（按 `seq` 顺序，不按时间窗）。
 */
function retractRound(
  db: NonNullable<ReturnType<typeof getDb>>,
  payload: RetractPayload,
): { ok: boolean; deletedIds?: number[]; error?: string } {
  const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
  const messageId = Number(payload?.messageId);
  if (sessionId === '' || !Number.isInteger(messageId)) {
    return { ok: false, error: '缺少会话或消息标识' };
  }
  const row = getChatMessage(db, messageId);
  if (!row) return { ok: false, error: '消息不存在或已被撤回' };
  if (row.session_id !== sessionId) return { ok: false, error: '消息不属于该会话' };
  if (row.author_kind !== 'user') return { ok: false, error: '只能撤回自己发起的这一轮' };

  // 先取要连带清掉的轮次 id，再删消息：删完之后就查不到了
  const roundIds = listRoundIdsByAnchor(db, messageId);

  // 返回被删掉的 id 清单：渲染层要按它把本轮几条 Agent 回复一起摘掉。
  // 只回 ok 的话那几条会留在屏上，成为「AI 在回答没人问过的问题」。
  const deletedIds = deleteChatMessageWithReplies(db, messageId);
  if (deletedIds.length === 0) return { ok: false, error: '只能撤回自己发起的这一轮' };

  // 摘要与账本跟着走：不删的话界面上会留着一张卡，而它描述的那几条发言
  // 已经没了；账本的备份目录也会永远留在 `.zhshield/` 下
  purgeRoundRecords(db, roundIds, deleteChatRoundSummariesByAnchor, messageId);

  return { ok: true, deletedIds };
}
