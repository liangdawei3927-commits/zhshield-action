import type Database from 'better-sqlite3';
import type {
  ChatAttachmentRef,
  ChatSessionRow,
  ChatMessageRow,
  ChatAgentRow,
  CreateChatSessionParams,
  AppendChatMessageParams,
  UpsertChatAgentParams,
  ChatHandoffLinkRow,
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

export function getChatSession(db: Database.Database, id: string): ChatSessionRow | undefined {
  return db.prepare('SELECT * FROM chat_session WHERE id = ?').get(id) as
    ChatSessionRow | undefined;
}

/** 列出会话（可按项目过滤），最近更新的在前 */
export function listChatSessions(db: Database.Database, projectId?: string): ChatSessionRow[] {
  return (
    projectId
      ? db
          .prepare('SELECT * FROM chat_session WHERE project_id = ? ORDER BY updated_at DESC')
          .all(projectId)
      : // LEFT JOIN 而非 JOIN：`group_id` 可空（016 之前的存量），INNER JOIN 会把
        // 这些旧会话静默丢掉——列表少几行，没人会报错，也没人会发现。
        db
          .prepare(
            `SELECT s.* FROM chat_session s
               LEFT JOIN chat_group g ON g.id = s.group_id
              WHERE g.kind IS NULL OR g.kind <> 'staff'
              ORDER BY s.updated_at DESC`,
          )
          .all()
  ) as ChatSessionRow[];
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

/**
 * 读本会话已完成的轮次数（迁移 020）。
 *
 * 读不到（会话不存在）一律按 0：调用方据此决定还能不能再续一轮，
 * 不能因为读失败就把「已到上限」当成事实而提前停。
 */
export function getChatSessionRound(db: Database.Database, sessionId: string): number {
  const row = db.prepare('SELECT round_seq FROM chat_session WHERE id = ?').get(sessionId) as
    | { round_seq: number }
    | undefined;
  return row?.round_seq ?? 0;
}

/**
 * 写入本轮完成后的轮次（绝对赋值，不读改写）。
 *
 * 调用时机只有一个：**本轮全员发言均已落库**。绝对赋值让重试与重复回调
 * 天然幂等 —— 同一轮写两次仍是同一个数，不会把 10 轮封顶数穿。
 */
export function setChatSessionRound(
  db: Database.Database,
  sessionId: string,
  round: number,
): void {
  db.prepare('UPDATE chat_session SET round_seq = ? WHERE id = ?').run(round, sessionId);
}

/**
 * 读本会话手动解除轮次上限得到的额外额度（迁移 026）。
 *
 * 读不到一律按 0，与 `getChatSessionRound` 同一口径：读失败不该被当成
 * 「已经续过多少轮」的事实，否则一次查询异常就能把上限悄悄改小。
 */
export function getChatSessionRoundCapExtra(db: Database.Database, sessionId: string): number {
  const row = db.prepare('SELECT round_cap_extra FROM chat_session WHERE id = ?').get(sessionId) as
    | { round_cap_extra: number }
    | undefined;
  const n = row?.round_cap_extra ?? 0;
  // 库里理论上只有非负整数；脏值（负数 / NaN）按 0 处理，否则有效上限会反向变严
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 累加手动解除的额度，并返回累加后的总额。
 *
 * 与 `addChatSessionCost` 同样用 SQL 自增而不是「读出来加再写回」：
 * 用户连点两次解除（或两个窗口同时点）时，读改写会丢更新 —— 表现为
 * 「点了两次只多给了 10 轮」，而用户以为已经续过两段。
 *
 * 返回值直接从库里读回：调用方要拿它算有效上限下发给界面，自己再加一遍
 * 容易和库里的真实值漂移（尤其是并发点击后）。
 */
export function addChatSessionRoundCapExtra(
  db: Database.Database,
  sessionId: string,
  delta: number,
): number {
  const step = Number.isFinite(delta) && delta > 0 ? Math.floor(delta) : 0;
  db.prepare(
    'UPDATE chat_session SET round_cap_extra = round_cap_extra + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
  ).run(step, sessionId);
  return getChatSessionRoundCapExtra(db, sessionId);
}

export function renameChatSession(db: Database.Database, sessionId: string, title: string): void {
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

/**
 * 把附件列表序列化成库里那一列的口径；空列表写成 `''`（不是 `'[]'`）。
 *
 * 统一成空串是为了与迁移里的 `DEFAULT ''` 对齐 —— 库里只允许一种「没有附件」，
 * 否则读侧要同时判 `''` 和 `'[]'`（双空值是漏判高发区）。
 */
export function serializeChatAttachments(list: readonly ChatAttachmentRef[] | undefined): string {
  return list && list.length > 0 ? JSON.stringify(list) : '';
}

/**
 * 读侧解析；**腐坏的 JSON 按「没有附件」处理**，不抛错。
 *
 * 一条历史发言的附件列写坏了不该让整个话题加载失败（界面会变成白屏，
 * 而用户完全无从理解为什么）。宁可少显示几个附件，也不能让会话打不开。
 */
export function parseChatAttachments(raw: string | null | undefined): ChatAttachmentRef[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is ChatAttachmentRef =>
          typeof x === 'object' &&
          x !== null &&
          typeof (x as ChatAttachmentRef).name === 'string' &&
          typeof (x as ChatAttachmentRef).path === 'string',
      )
      .map((x) => ({
        name: x.name,
        path: x.path,
        size: Number.isFinite(x.size) ? x.size : 0,
        kind: x.kind === 'image' ? 'image' : 'file',
      }));
  } catch {
    return [];
  }
}

export function appendChatMessage(
  db: Database.Database,
  params: AppendChatMessageParams,
): ChatMessageRow {
  const seq = params.seq ?? nextChatSeq(db, params.sessionId);
  const info = db
    .prepare(
      `INSERT INTO chat_message
         (session_id, author_kind, author_key, agent_session_id, content, cost_usd, failed, seq, attachments)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      serializeChatAttachments(params.attachments),
    );
  const row = db.prepare('SELECT * FROM chat_message WHERE id = ?').get(info.lastInsertRowid) as
    ChatMessageRow | undefined;
  if (!row) throw new Error('chat_message 写入后读不到');
  return row;
}

/** 按 id 取一条消息（测试与「定位跳转」用） */
export function getChatMessage(db: Database.Database, id: number): ChatMessageRow | undefined {
  return db.prepare('SELECT * FROM chat_message WHERE id = ?').get(id) as
    ChatMessageRow | undefined;
}

/**
 * 删除一条发言（**只删这一行**）。
 *
 * 与 {@link deleteChatMessageWithReplies} 的区别是它不连带。撤回入口走的是
 * 连带那一版（2026-12-02 起）；本函数留给「只想抹掉单行」的场景。
 *
 * `seq` 留空档是允许的（读侧按 `seq, id` 排序，空档不影响顺序），
 * 后续追加用 `nextChatSeq` 取 `MAX(seq)+1` 仍能接上。
 */
export function deleteChatMessage(db: Database.Database, id: number): void {
  db.prepare('DELETE FROM chat_message WHERE id = ?').run(id);
}

/**
 * 删除一条用户发言**连同它对出的整轮回复**（界面上的「撤回」）。
 *
 * ## 为什么必须连带（2026-12-02 用户要求）
 *
 * 只删用户那句会留下「AI 在回答一个没人问过的问题」：界面上半段悬空，而且
 * 下一轮模型读历史时仍然看得到这些回复，等于它记得一句用户已经收回的话。
 * 用户原话：「删除我发的记录的时候，其他 Agent 的记录应该也同时删除」。
 *
 * ## 边界怎么定：`seq` 顺序
 *
 * `chat_message` 没有「这条属于哪一轮」的字段，但**写入顺序本身就是答案**。
 * `recordUserMessage` 先把用户发言落库，`runRound` 随后为每个发言人各追加
 * 一条 `author_kind = 'agent'` 的行。所以一轮 = 从本条用户消息开始，
 * 到**下一条用户消息之前**（不含）为止的所有行。
 *
 * 三个刻意的取舍：
 *
 * - **不按当前发言者名单反推**：参与者在轮次之间会变（加人/删人），用今天的
 *   名单去算历史那一轮会少删或多删。
 * - **不按时间窗算**：慢模型可能在用户发出下一句之后才回来，时间窗会误伤。
 * - **不新增 `round_id` 列**：存量数据没有这个值，回填只能靠同样的顺序推断，
 *   等于多存一份可能对不上的副本；顺序本来就是既成事实。
 *
 * ## 为什么要求「这条必须是用户发言」
 *
 * 传一条 Agent 回复进来，这个区间的起点就落在轮次中间，会删出半轮残片。
 * 判据放在这里而不是只放 IPC 层：这个函数本身就该拒绝产生半轮，换一个
 * 调用方也不该有机会绕过。调用方返回 false 时可据此给出明确错误。
 */
export function deleteChatMessageWithReplies(db: Database.Database, id: number): number[] {
  const target = getChatMessage(db, id);
  if (!target || target.author_kind !== 'user') return [];

  // 同一会话里、排在这条之后的第一条用户发言 —— 本轮的右边界（不含）
  const next = db
    .prepare(
      `SELECT id, seq FROM chat_message
        WHERE session_id = ? AND author_kind = 'user'
          AND (seq > ? OR (seq = ? AND id > ?))
        ORDER BY seq, id LIMIT 1`,
    )
    .get(target.session_id, target.seq, target.seq, target.id) as
    | { id: number; seq: number }
    | undefined;

  // 两侧都用 (seq, id) 复合比较。同一秒里可能落多条，只比 seq 会把
  // 「seq 相等的下一条用户发言」一起吞掉 —— 那是下一轮，不是这一轮。
  const rows = next
    ? (db
        .prepare(
          `SELECT id FROM chat_message
            WHERE session_id = ?
              AND (seq > ? OR (seq = ? AND id >= ?))
              AND (seq < ? OR (seq = ? AND id < ?))`,
        )
        .all(
          target.session_id,
          target.seq,
          target.seq,
          target.id,
          next.seq,
          next.seq,
          next.id,
        ) as { id: number }[])
    : (db
        .prepare(
          `SELECT id FROM chat_message
            WHERE session_id = ? AND (seq > ? OR (seq = ? AND id >= ?))`,
        )
        .all(target.session_id, target.seq, target.seq, target.id) as { id: number }[]);

  // 先取 id 再删：界面要按这份清单从本地列表里摘掉对应气泡。只回一个 ok，
  // 渲染层就只知道「这句没了」，本轮那几条 Agent 回复会留在屏上成为孤儿。
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(`DELETE FROM chat_message WHERE id IN (${placeholders})`).run(...ids);
  return ids;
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
 * provider **只在新插入时生效**：中途把某家的 provider 改掉，会让既有的
 * session_id 指向另一家 CLI（uuid 不通用），续聊必然失效。要换厂商应删掉再加，
 * 那是用户能看见的显式动作。
 *
 * model 则必须**能被更新**（2026-12-01 修）：换档位是这个功能存在的理由本身。
 * 早先把它按「只在新插入时生效」处理，结果是界面上选完、库里仍是 NULL，
 * 一次重开就变回「跟随 CLI 默认」—— 用户看到的正是「没有记忆功能」。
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

export function deleteChatAgent(db: Database.Database, sessionId: string, agentKey: string): void {
  db.prepare('DELETE FROM chat_agent WHERE session_id = ? AND agent_key = ?').run(
    sessionId,
    agentKey,
  );
}

// ─── 交接链（迁移 023）────────────────────────────────────

/**
 * 追加一条交接边。
 *
 * 只追加、不覆盖：交接链是审计记录，同一对参与者来回交接（A→B→A）
 * 恰好是需要被防环规则看见的那种情况，合并或去重会让它消失。
 */
export function appendChatHandoffLink(
  db: Database.Database,
  params: { sessionId: string; fromKey: string; toKey: string; at?: number },
): void {
  db.prepare(
    'INSERT INTO chat_handoff_link (session_id, from_key, to_key, created_at) VALUES (?, ?, ?, ?)',
  ).run(params.sessionId, params.fromKey, params.toKey, params.at ?? Date.now());
}

/** 某场会话的全部交接边（按发生顺序） */
export function listChatHandoffLinks(
  db: Database.Database,
  sessionId: string,
): ChatHandoffLinkRow[] {
  return db
    .prepare('SELECT * FROM chat_handoff_link WHERE session_id = ? ORDER BY id')
    .all(sessionId) as ChatHandoffLinkRow[];
}

/**
 * 清空某场会话的交接链。
 *
 * 只在「用户亲自发新消息」时调用：那代表新任务，上一场的交接深度 / 次数
 * 不该继续占用新任务的名额。用户中止不在这里清 —— 中止是「这件事停了」，
 * 不是「换了件事」。
 */
export function clearChatHandoffLinks(db: Database.Database, sessionId: string): void {
  db.prepare('DELETE FROM chat_handoff_link WHERE session_id = ?').run(sessionId);
}
