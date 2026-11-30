/**
 * 会话内参与者的读写与「种子」逻辑（ipc/chat.ts 与 ipc/chat-groups.ts 共用）。
 *
 * ## 为什么单独成模块
 *
 * 「新话题开场时用谁的配置」这件事，被三处用到：新建会话、读会话（兜底补种子）、
 * 发送发言前（再兜底一次）。三处各写一遍的结果不只是重复 ——
 * 更要紧的是**兜底口径会漂移**：某处按组成员建、某处按内置三家建，
 * 用户会看到「新建时是 Claude+Codex，重开变成 Claude+Codex+Gemini」。
 *
 * ## 种子从哪来：组成员 → 内置模板
 *
 * 1. 会话属于某个组 → 复制该组的成员快照（用户配置的职责与人格都在里面）
 * 2. 组不存在或组里一个成员都没有 → 用内置三家（否则群聊没法发言）
 *
 * 复制而非引用是刻意的：`agent_session_id` 是各家 CLI 的会话钥匙，
 * 每个话题必须各有一份，否则两个话题的上下文会互相串味。
 */
import {
  listChatAgents,
  listChatGroupMembers,
  parseChatAttachments,
  upsertChatAgent,
  type ChatAgentRow,
  type ChatGroupMemberRow,
  type ChatMessageRow,
} from '@zh/db';
import { BUILTIN_AGENTS, type ChatAgent, type ChatMessage } from '../../src/agent-chat/chat-core';
import type { GroupMember } from '../../src/agent-chat/chat-contract';
import { normalizeChatAgentRole } from '../../src/agent-chat/chat-role';

/** DB 行 → 会话内参与者 */
export function toChatAgent(row: ChatAgentRow): ChatAgent {
  return {
    key: row.agent_key,
    name: row.name,
    provider: row.provider,
    model: row.model,
    duty: row.duty,
    role: normalizeChatAgentRole(row.role),
    systemPrompt: row.system_prompt,
    sessionId: row.agent_session_id,
  };
}

/** DB 行 → 组成员（无会话钥匙：组成员是配置，不是会话） */
export function toGroupMember(row: ChatGroupMemberRow): GroupMember {
  return {
    key: row.agent_key,
    name: row.name,
    provider: row.provider,
    model: row.model,
    duty: row.duty,
    systemPrompt: row.system_prompt,
    role: normalizeChatAgentRole(row.role),
  };
}

/** DB 行 → 领域消息（附件列在这里解析：腐坏的 JSON 退化成「没有附件」，不抛错） */
export function toChatMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: String(row.id),
    kind: row.author_kind,
    agentKey: row.author_key,
    name: row.author_key ?? (row.author_kind === 'user' ? '你' : 'Agent'),
    content: row.content,
    failed: row.failed === 1,
    createdAt: Date.parse(`${row.created_at}Z`) || Date.now(),
    attachments: parseChatAttachments(row.attachments),
  };
}

/**
 * 把一份成员配置写进会话（作为快照）。
 *
 * `agent_session_id` 不写：新会话里每家都还没发过言，此时若带上旧的钥匙，
 * 该参与者会「继承」另一个话题的 CLI 上下文 —— 表现为它一开口就接着
 * 别的话题说，而用户完全不知道为什么。
 *
 * 入参取 DB 行的最小子集（`ChatGroupMemberRow`）与内置模板（`ChatAgent`）
 * 都能直接喂进来，两者的字段名差异（agent_key/key、system_prompt/systemPrompt）
 * 在本函数内消化，调用方不需要各写一份适配。
 */
function seedFrom(
  db: Db,
  sessionId: string,
  members: ReadonlyArray<{
    provider: string;
    model?: string | null;
    name: string;
    duty: string;
    agent_key?: string;
    key?: string;
    role?: string;
    systemPrompt?: string;
    system_prompt?: string;
  }>,
): void {
  members.forEach((m, index) => {
    upsertChatAgent(db, {
      sessionId,
      agentKey: m.agent_key ?? m.key ?? m.provider,
      provider: m.provider,
      model: m.model ?? null,
      name: m.name,
      duty: m.duty,
      role: m.role ?? 'executor',
      systemPrompt: m.systemPrompt ?? m.system_prompt ?? '',
      sortOrder: index,
    });
  });
}

type Db = NonNullable<Parameters<typeof listChatAgents>[0]>;

/**
 * 确保会话里有参与者，返回当前参与者。
 *
 * ## 为什么「补种子」要发生在读会话时
 *
 * 用户可能把群里的成员删光了（组配置只剩空）。已开的会话不受影响，
 * 但**新开的会话**就没有可发言的人了。此时插入内置三家而不是留空群：
 * 空群在界面上没有任何可点的东西，用户会以为功能坏了。
 *
 * 不按「是否可用」过滤：装了但没登录只有调用时才知道，
 * 预先剔除会让用户以为该厂商根本不支持。
 */
export async function ensureAgents(
  db: Db,
  sessionId: string,
  groupId?: string | null,
): Promise<ChatAgent[]> {
  const rows = listChatAgents(db, sessionId);
  if (rows.length > 0) return rows.map(toChatAgent);

  const groupMembers = groupId ? listChatGroupMembers(db, groupId) : [];
  if (groupMembers.length > 0) {
    seedFrom(db, sessionId, groupMembers);
    return listChatAgents(db, sessionId).map(toChatAgent);
  }

  seedFrom(db, sessionId, BUILTIN_AGENTS);
  return listChatAgents(db, sessionId).map(toChatAgent);
}
