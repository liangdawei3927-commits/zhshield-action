/**
 * 用户发言落库（`handleSend` 的第一步）。
 *
 * ## 为什么单独一个文件
 *
 * 这三步必须在任何可能失败的判定之前完成：说过的话不该因为后面调度出错而丢。
 * 混在 `handleSend` 里会让「哪些是失败前必须做的」看不清，主函数也会越过
 * 400 行门禁阈值。
 *
 * 顺手维护的标题与群活跃时间是既有行为，一起搬过来，不改变时序。
 */
import type { getChatSession } from '@zh/db';
import { appendChatMessage, listChatMessages, renameChatSession, touchChatGroup } from '@zh/db';
import type { ChatAttachmentRef } from '@zh/db';
import type { ChatMessage } from '../../src/agent-chat/chat-core';
import { attachmentOnlyText } from '../../src/agent-chat/chat-attachments';
import { deriveTitle } from '../../src/agent-chat/chat-core';
import { toChatMessage } from './chat-agents';

type Db = NonNullable<Parameters<typeof getChatSession>[0]>;

export interface RecordUserMessageArgs {
  db: Db;
  sessionId: string;
  text: string;
  attachments: readonly ChatAttachmentRef[];
  session: ReturnType<typeof getChatSession>;
}

/**
 * 落库用户发言，返回这条消息与**包含它**的完整历史。
 *
 * 历史里包含刚说的这句是刻意的：`runRound` 会把它排除掉再交给 `buildChatPrompt`
 * （那里单独带 `userInput`），否则同一句话出现两次，模型会以为是重复提问。
 */
export function recordUserMessage(args: RecordUserMessageArgs): {
  userMessage: ChatMessage;
  history: ChatMessage[];
} {
  const { db, sessionId, text, attachments, session } = args;
  // 只发了附件、一个字没打时补一句正文：空消息气泡在历史里长得像加载失败
  const content = text === '' ? attachmentOnlyText(attachments) : text;
  const userMessage = toChatMessage(
    appendChatMessage(db, { sessionId, authorKind: 'user', content, attachments }),
  );

  const all = listChatMessages(db, sessionId);
  // 首条发言顺手定标题：列表里要能认出是哪次讨论
  if (all.filter((m) => m.author_kind === 'user').length === 1) {
    renameChatSession(db, sessionId, deriveTitle(content));
  }
  if (session?.group_id) touchChatGroup(db, session.group_id);

  return { userMessage, history: all.map(toChatMessage) };
}
