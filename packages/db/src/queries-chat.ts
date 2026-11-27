import type Database from 'better-sqlite3';
import type {
  ChatSessionRow,
  ChatMessageRow,
  ChatAgentRow,
  CreateChatSessionParams,
  AppendChatMessageParams,
  UpsertChatAgentParams,
} from './types-chat';
import { memberSharedOf, upsertMemberRow } from './chat-member-sql';

// ─── 多 Agent 群聊（迁移 015）───────────────────────────────

/** 新建会话 */
export function createChatSession(
  db: Database.Database,
  params: CreateChatSessionParams,
): ChatSessionRow {
  db.prepare(
    'INSERT INTO chat_session (id, project_id, group_id, title, total_cost_usd) VALUES (?, ?, ?, ?, 0)',
  ).run(params.id, params.projectId ?? null, params.groupId ?? null, params.title);
  const row = getChatSession(db, params.id);
  if (!row) throw new Error(`chat_session 写入后读不到：${params.id}`);
  return row;
}

export function getChatSession(
  db: Database.Database,
  id: string,
): ChatSessionRow | undefined {
  return db.prepare('SELECT * FROM chat_session WHERE id = ?').get(id) as ChatSessionRow | undefined;
}

/** 列出会话（可按项目过滤），最近更新的在前 */
export function listChatSessions(
  db: Database.Database,
  projectId?: string,
): ChatSessionRow[] {
  return (projectId
    ? db
        .prepare('SELECT * FROM chat_session WHERE project_id = ? ORDER BY updated_at DESC')
        .all(projectId)
    : db.prepare('SELECT * FROM chat_session ORDER BY updated_at DESC').all()) as ChatSessionRow[];
}

/**
 * 累加会话花费并刷新 updated_at。
 *
 * 用 SQL 自增而非「读出来加再写回」：并发情况下读改写会丢更新，
 * 而花费是用户会盯着看的数字，不能悄悄记少。
 */
export function addChatSessionCost(
  db: Database.Database,
  sessionId: string,
  deltaUsd: number,
): void {
  db.prepare(
    'UPDATE chat_session SET total_cost_usd = total_cost_usd + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
  ).run(deltaUsd, sessionId);
}

export function renameChatSession(
  db: Database.Database,
  sessionId: string,
  title: string,
): void {
  db.prepare('UPDATE chat_session SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(
    title,
    sessionId,
  );
}

/**
 * 删除一批会话及其消息与参与者。
 *
 * 015 迁移里已声明 `ON DELETE CASCADE`，但 better-sqlite3 默认不开
 * `foreign_keys` pragma，故必须显式删一遍 —— 只删主表会留下一堆孤儿消息，
 * 表现为数据库体积持续增长而界面上什么也看不到。
 *
 * 提取成函数而不是两处各写三行 DELETE：会话删除有两个入口
 * （删单个话题 / 删整个群），两处的表清单必须完全一致。
 */
export function deleteChatSessionsByIds(
  db: Database.Database,
  sessionIds: readonly string[],
): void {
  const delMessages = db.prepare('DELETE FROM chat_message WHERE session_id = ?');
  const delAgents = db.prepare('DELETE FROM chat_agent WHERE session_id = ?');
  const delSessions = db.prepare('DELETE FROM chat_session WHERE id = ?');
  for (const id of sessionIds) {
    delMessages.run(id);
    delAgents.run(id);
    delSessions.run(id);
  }
}

export function deleteChatSession(db: Database.Database, sessionId: string): void {
  deleteChatSessionsByIds(db, [sessionId]);
}

/** 读取某个会话的全部消息，按发言顺序 */
export function listChatMessages(db: Database.Database, sessionId: string): ChatMessageRow[] {
  return db
    .prepare('SELECT * FROM chat_message WHERE session_id = ? ORDER BY seq, id')
    .all(sessionId) as ChatMessageRow[];
}

/** 该会话当前最大 seq（决定下一条消息的顺序号） */
export function nextChatSeq(db: Database.Database, sessionId: string): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(seq), -1) AS maxSeq FROM chat_message WHERE session_id = ?')
    .get(sessionId) as { maxSeq: number } | undefined;
  return (row?.maxSeq ?? -1) + 1;
}

export function appendChatMessage(
  db: Database.Database,
  params: AppendChatMessageParams,
): ChatMessageRow {
  const seq = params.seq ?? nextChatSeq(db, params.sessionId);
  const info = db
    .prepare(
      `INSERT INTO chat_message
         (session_id, author_kind, author_key, agent_session_id, content, cost_usd, failed, seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.sessionId,
      params.authorKind,
      params.authorKey ?? null,
      params.agentSessionId ?? null,
      params.content,
      params.costUsd ?? 0,
      params.failed ? 1 : 0,
      seq,
    );
  const row = db
    .prepare('SELECT * FROM chat_message WHERE id = ?')
    .get(info.lastInsertRowid) as ChatMessageRow | undefined;
  if (!row) throw new Error('chat_message 写入后读不到');
  return row;
}

/** 按 id 取一条消息（测试与「定位跳转」用） */
export function getChatMessage(
  db: Database.Database,
  id: number,
): ChatMessageRow | undefined {
  return db.prepare('SELECT * FROM chat_message WHERE id = ?').get(id) as ChatMessageRow | undefined;
}

// ─── 会话内角色 ─────────────────────────────────────────────

export function listChatAgents(db: Database.Database, sessionId: string): ChatAgentRow[] {
  return db
    .prepare('SELECT * FROM chat_agent WHERE session_id = ? ORDER BY sort_order, id')
    .all(sessionId) as ChatAgentRow[];
}

/**
 * 写入或更新参与者。
 *
 * 冲突目标是 (session_id, agent_key)：用户改名字/提示词时应原地更新，
 * 而不是插一条新参与者 —— 否则群里会出现两个同名参与者各自持有半份上下文。
 *
 * provider 与 model **只在新插入时生效**：中途把某家的 provider 改掉，
 * 会让既有的 session_id 指向另一家 CLI（uuid 不通用），续聊必然失效。
 * 要换厂商应删掉再加，那是用户能看见的显式动作。
 */
export function upsertChatAgent(
  db: Database.Database,
  params: UpsertChatAgentParams,
): ChatAgentRow {
  return upsertMemberRow<ChatAgentRow>(db, {
    table: 'chat_agent',
    containerKey: 'session_id',
    containerValue: params.sessionId,
    agentSessionId: params.agentSessionId ?? null,
    shared: memberSharedOf(params),
  });
}

/**
 * 记录某角色的 claude 会话 id。
 *
 * 单独成函数而不是走 upsertChatAgent：建会话发生在「首次发言」时，
 * 此时用户可能正在同时改角色名，走 upsert 会用旧快照把它覆盖回去。
 */
export function setChatAgentSessionId(
  db: Database.Database,
  sessionId: string,
  agentKey: string,
  agentSessionId: string,
): void {
  db.prepare(
    'UPDATE chat_agent SET agent_session_id = ? WHERE session_id = ? AND agent_key = ?',
  ).run(agentSessionId, sessionId, agentKey);
}

export function deleteChatAgent(
  db: Database.Database,
  sessionId: string,
  agentKey: string,
): void {
  db.prepare('DELETE FROM chat_agent WHERE session_id = ? AND agent_key = ?').run(
    sessionId,
    agentKey,
  );
}
