/**
 * 会话的创建、读取、重命名、删除与撤回 IPC（从 chat.ts 拆出，给会话 IPC 文件减行）。
 *
 * 与发送路径（`chat.ts` 的 `registerSendIpc`）分开：这里全是无模型调用的
 * 增删读改，失败原因与返回形状也单一，拆出来后会话主文件只留发送与编排。
 */
import { ipcMain } from 'electron';
import {
  createChatSession,
  deleteChatMessage,
  deleteChatSession,
  getChatMessage,
  getChatSession,
  listChatMessages,
  listChatSessions,
  renameChatSession,
  touchChatGroup,
} from '@zh/db';
import { ensureAgents, toChatMessage } from './chat-agents';
import { getDb, requireDbReady, whenDbReady } from '../ipc-context';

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
