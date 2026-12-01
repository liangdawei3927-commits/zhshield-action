/**
 * 群聊组（chat_group / chat_group_member）的数据访问（迁移 016）。
 *
 * ## 与会话层（queries-chat.ts）的分界
 *
 * - 本文件：**稳定的团队配置**。组名、有哪些成员、成员的人格与模型。
 *   用户调整一次，影响之后新建的所有会话。
 * - `queries-chat.ts`：**一次性的话题会话**。会话内的成员是建会话那一刻
 *   从组里复制出的快照，各有独立的 CLI 会话钥匙。
 *
 * 这个分界决定了两个不变量，改代码时别破坏：
 *
 * 1. **改组不影响已开会话**。用户改成员提示词，历史会话的上下文不该被改写。
 * 2. **改会话不反写组**。会话里改个名字只是这一次的说法，不代表团队改名。
 *
 * 两条都是「用户看不见但会很困惑」的那类失效：看起来一切正常，
 * 只是历史记录里的发言人以一种没解释的方式变了。
 */
import type Database from 'better-sqlite3';
import type {
  ChatGroupRow,
  ChatGroupMemberRow,
  ChatSessionRow,
  CreateChatGroupParams,
  GroupLastMessageRow,
  UpsertChatGroupMemberParams,
} from './types-chat';
import { deleteChatSessionsByIds } from './queries-chat';
import { memberSharedOf, upsertMemberRow } from './chat-member-sql';

// ─── 群聊组 ────────────────────────────────────────────────

export function createChatGroup(
  db: Database.Database,
  params: CreateChatGroupParams,
): ChatGroupRow {
  db.prepare(
    'INSERT INTO chat_group (id, project_id, name, announcement, kind) VALUES (?, ?, ?, ?, ?)',
  ).run(
    params.id,
    params.projectId ?? null,
    params.name,
    params.announcement ?? '',
    params.kind ?? 'project',
  );
  const row = getChatGroup(db, params.id);
  if (!row) throw new Error(`chat_group 写入后读不到：${params.id}`);
  return row;
}

export function getChatGroup(db: Database.Database, id: string): ChatGroupRow | undefined {
  return db.prepare('SELECT * FROM chat_group WHERE id = ?').get(id) as ChatGroupRow | undefined;
}

/**
 * 列出群聊组（可按项目过滤），最近更新的在前。
 *
 * **参谋群永不出现**（迁移 025）：它不属于任何项目，也不该出现在项目侧边栏。
 * 两个分支都要显式排除——不带参数那条是全表读取，最容易漏。
 */
export function listChatGroups(db: Database.Database, projectId?: string): ChatGroupRow[] {
  return (projectId
    ? db
        .prepare(
          "SELECT * FROM chat_group WHERE project_id = ? AND kind <> 'staff' ORDER BY updated_at DESC",
        )
        .all(projectId)
    : db
        .prepare("SELECT * FROM chat_group WHERE kind <> 'staff' ORDER BY updated_at DESC")
        .all()) as ChatGroupRow[];
}

/**
 * 取参谋群（迁移 025）。没有则返回 undefined，由调用方决定是否创建。
 *
 * 单独一个读取路径，而不是给 `listChatGroups` 加参数：参谋群是**唯一**的、
 * 不属于任何项目的特殊群，混进列表查询会让「哪些是项目群」这个判断散开。
 */
export function getStaffGroup(db: Database.Database): ChatGroupRow | undefined {
  return db.prepare("SELECT * FROM chat_group WHERE kind = 'staff' LIMIT 1").get() as
    | ChatGroupRow
    | undefined;
}

/**
 * 改名。
 *
 * **不动 `updated_at`**：侧边栏按 `updated_at DESC` 排「最近用过的群」，
 * 改名只是换个称呼，不是「用了一次」。若顺手推进时间戳，用户改一个老群的名字，
 * 它会突然蹦到列表最上面 —— 看起来像列表自己乱了。
 */
export function renameChatGroup(db: Database.Database, groupId: string, name: string): void {
  db.prepare('UPDATE chat_group SET name = ? WHERE id = ?').run(name, groupId);
}

/**
 * 改群名 + 群公告（弹窗一次提交两项）。
 *
 * 与 `renameChatGroup` 的区别只是「能一起写公告」；**同样不动 `updated_at`** ——
 * 理由同上：改称呼、改公告都不是「用了一次」，顺手推时间戳会让老群突然蹦到列表顶。
 *
 * 两项都是「给了才写」：只改公告时不必先读出名字再写回去（那会覆盖掉
 * 另一端刚改好的名字，属于典型的读-改-写竞态）。
 */
export function updateChatGroupMeta(
  db: Database.Database,
  groupId: string,
  patch: { name?: string; announcement?: string },
): void {
  if (patch.name !== undefined) {
    db.prepare('UPDATE chat_group SET name = ? WHERE id = ?').run(patch.name, groupId);
  }
  if (patch.announcement !== undefined) {
    db.prepare('UPDATE chat_group SET announcement = ? WHERE id = ?').run(
      patch.announcement,
      groupId,
    );
  }
}

/** 触碰组的 updated_at：新开话题时调用，让「最近用过的群」浮到列表上方 */
export function touchChatGroup(db: Database.Database, groupId: string): void {
  db.prepare('UPDATE chat_group SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(groupId);
}

/**
 * 删除群聊组。
 *
 * 组内的**会话一并删除**，而不是留下 group_id 指向已消失组的孤儿会话：
 * 二级侧边栏只按组列会话，孤儿会话在界面上永远点不到，等于数据静默消失
 * 但磁盘还占着。删除前界面必须明确告知这一点。
 */
export function deleteChatGroup(db: Database.Database, groupId: string): void {
  const sessions = db
    .prepare('SELECT id FROM chat_session WHERE group_id = ?')
    .all(groupId) as Array<{ id: string }>;
  // 与会话层共用同一段清理：两处的表清单若漂移，会出现「删话题干净、
  // 删群留孤儿」这种只在一种路径下才暴露的脏数据
  deleteChatSessionsByIds(
    db,
    sessions.map((s) => s.id),
  );
  db.prepare('DELETE FROM chat_group_member WHERE group_id = ?').run(groupId);
  db.prepare('DELETE FROM chat_group WHERE id = ?').run(groupId);
}

/** 组内的会话（话题列表），最近更新的在前 */
export function listGroupSessions(db: Database.Database, groupId: string): ChatSessionRow[] {
  return db
    .prepare('SELECT * FROM chat_session WHERE group_id = ? ORDER BY updated_at DESC')
    .all(groupId) as ChatSessionRow[];
}

/**
 * 群里最后一条发言（侧边栏「谁说了什么」那一行）。
 *
 * ## 为什么跨会话取而不是取「当前会话」
 *
 * 侧边栏的群行是一个摘要，用户看它是为了回忆「上次说到哪」。
 * 一个群历史上有过多个会话时，最后一句可能在早先那个会话里 ——
 * 只查最新会话会显示「暂无消息」，而记录明明存在。
 *
 * ## 排序为什么是三级
 *
 * `created_at` 只到秒，同一秒内 AI 并发发言会并列；`seq` 是专业内的稳定序号，
 * 再加 `id` 兜住「seq 也相同」的极端情况（手工导入的数据）。
 *
 * 正文在这里就折成一行并截断：这条数据每次刷新列表都会全量传一遍，
 * 传完整 Markdown 没有意义，而渲染层要是自己截断就得再拿到全部文本。
 */
export function lastGroupMessage(
  db: Database.Database,
  groupId: string,
): GroupLastMessageRow | undefined {
  const row = db
    .prepare(
      `SELECT m.author_kind AS author_kind,
              NULLIF(a.name, '') AS author_name,
              m.content AS content,
              m.created_at AS created_at
         FROM chat_message m
         JOIN chat_session s ON s.id = m.session_id
    LEFT JOIN chat_agent a ON a.session_id = m.session_id AND a.agent_key = m.author_key
        WHERE s.group_id = ?
        ORDER BY m.created_at DESC, m.seq DESC, m.id DESC
        LIMIT 1`,
    )
    .get(groupId) as GroupLastMessageRow | undefined;
  if (!row) return undefined;
  return { ...row, content: toPreviewLine(row.content) };
}

/** 预览行上限：248px 宽的侧边栏一行大约就这么点字，再多也只是被 CSS 截掉 */
const PREVIEW_MAX_CHARS = 120;

/** 折叠所有空白（含换行）成单空格并截断 —— 预览要的是「一行」 */
function toPreviewLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_MAX_CHARS ? `${flat.slice(0, PREVIEW_MAX_CHARS)}…` : flat;
}

// ─── 组成员 ────────────────────────────────────────────────

export function listChatGroupMembers(
  db: Database.Database,
  groupId: string,
): ChatGroupMemberRow[] {
  return db
    .prepare('SELECT * FROM chat_group_member WHERE group_id = ? ORDER BY sort_order, id')
    .all(groupId) as ChatGroupMemberRow[];
}

/**
 * 写入或更新组成员。
 *
 * 冲突目标 (group_id, agent_key)：用户改名/改提示词是原地更新，
 * 插成两条会让群里出现两个同名成员，各自被 @ 一半。
 *
 * provider 只在新插入时生效，与 `upsertChatAgent` 同口径：
 * 用户已开会话里的 CLI 会话钥匙绑定在原厂商上，中途换 provider 会让
 * 之后新建的会话也带上错乱的历史（新建会话是从这里复制快照的）。
 * 要换厂商请在界面上删掉再加。
 *
 * model 可以更新（2026-12-01 修，与 `upsertChatAgent` 同口径）：
 * 「这个成员用哪个档位」是群配置的一部分，改了就该记住，
 * 否则新建的话题又会把它种回「跟随 CLI 默认」。
 */
export function upsertChatGroupMember(
  db: Database.Database,
  params: UpsertChatGroupMemberParams,
): ChatGroupMemberRow {
  return upsertMemberRow<ChatGroupMemberRow>(db, {
    table: 'chat_group_member',
    containerKey: 'group_id',
    containerValue: params.groupId,
    shared: memberSharedOf(params),
  });
}

export function deleteChatGroupMember(
  db: Database.Database,
  groupId: string,
  agentKey: string,
): void {
  db.prepare('DELETE FROM chat_group_member WHERE group_id = ? AND agent_key = ?').run(
    groupId,
    agentKey,
  );
}

/**
 * 推进群的已读位点（迁移 021）。
 *
 * 只由「用户真的进群读消息」触发（IPC `chatGroups:markRead`）。
 * 改名、拉人、列表刷新都不该调用 —— 那些不是「读」。
 * `at` 仅供测试注入；线上不传，交给 SQLite 的 CURRENT_TIMESTAMP。
 */
export function markChatGroupRead(
  db: Database.Database,
  groupId: string,
  at?: string,
): void {
  db.prepare('UPDATE chat_group SET last_read_at = COALESCE(?, CURRENT_TIMESTAMP) WHERE id = ?')
    .run(at ?? null, groupId);
}

/**
 * 群是否有「未读的 AI 发言」，侧边栏红点的判定依据。
 *
 * 三条口径，缺一条都会出现「有消息却看不见」或「没消息却亮红点」：
 *
 * 1. **只算 AI**（`author_kind <> 'user'`）：自己刚发的那一句不该让自己亮红点。
 * 2. **逐条比较而不是只看最后一条**：最后一条若恰好是自己发的，
 *    前面 Agent 的话仍然是未读 —— 只看最后一条会把整段未读吃掉。
 * 3. **字符串比较依赖 SQLite DATETIME 的统一格式**（`YYYY-MM-DD HH:MM:SS`，
 *    UTC、无时区标记）。空串 `last_read_at` 天然小于任何时间，即「从未读过」。
 */
export function hasUnreadAgentMessage(
  db: Database.Database,
  groupId: string,
  lastReadAt: string,
): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS hit
         FROM chat_message m
         JOIN chat_session s ON s.id = m.session_id
        WHERE s.group_id = ? AND m.author_kind <> 'user' AND m.created_at > ?
        LIMIT 1`,
    )
    .get(groupId, lastReadAt) as { hit: number } | undefined;
  return row !== undefined;
}
