/**
 * 「再续 10 轮」的 IPC 注册（从 chat.ts 拆出，给会话 IPC 文件减行）。
 *
 * ## 为什么只改额度，不顺手重发上一条被拦下的发言
 *
 * 被拦下的那条从来没有落库（拦截发生在 `prepareSend` 里，早于 `recordUserMessage`），
 * 主进程手里没有它的正文，只剩渲染层草稿。而用户点了「再续 10 轮」之后
 * 往往想改一句话再发（换个问法、补个前提），替他原样发出去是越权 ——
 * 界面上那句话也还在输入框里，由用户自己按发送。
 *
 * ## 为什么额度按步长累加而不是一次放开
 *
 * 见迁移 026 的说明：讨论会无限拖长正是当初设硬顶要防的事，
 * 「再续十轮」让用户每次都为这十轮做一次明确的决定。
 */
import { ipcMain } from 'electron';
import { addChatSessionRoundCapExtra, getChatSession } from '@zh/db';
import {
  CHAT_ROUND_EXTEND_STEP,
  effectiveRoundCap,
} from '../../src/agent-chat/chat-session-mode';
import { requireDbReady } from '../ipc-context';

/** 手动解除轮次上限：给这个会话再记一段额度，并把新的有效上限回给界面 */
export function registerRoundCapIpc(): void {
  ipcMain.handle('chat:extendRoundCap', async (_e, payload?: { sessionId?: unknown }) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, error: '数据库不可用' };
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
    if (sessionId === '') return { ok: false, error: '会话不存在，请重新打开话题' };
    // 先确认会话存在：对不存在的 id 自增会静默返回 0，界面会以为「续上了」
    if (!getChatSession(db, sessionId)) {
      return { ok: false, error: '会话不存在，请重新打开话题' };
    }
    const extra = addChatSessionRoundCapExtra(db, sessionId, CHAT_ROUND_EXTEND_STEP);
    return { ok: true, cap: effectiveRoundCap(extra) };
  });
}
