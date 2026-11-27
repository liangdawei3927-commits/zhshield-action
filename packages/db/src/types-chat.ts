/**
 * 多 Agent 群聊的表行与入参类型（迁移 015 / 016）。
 *
 * 从 `types.ts` 拆出：该文件已超 400 行阈值（门禁 oversized-file），
 * 而群聊这块是自成一体的领域 —— 与项目/评分/哨兵那几组类型没有交叉引用，
 * 拆出来既能过门禁，也让「群聊有哪些表」一眼可查。
 */

// ─── 多 Agent 群聊（迁移 015）────────────────────────────────

/** chat_group 表行：一个群聊组（成员稳定、话题可多开）（迁移 016 / 017） */
export interface ChatGroupRow {
  id: string;
  /** 所属项目；NULL 表示不属于任何项目的临时群 */
  project_id: string | null;
  name: string;
  /** 群公告；空串 = 没写（迁移 017）。属于团队配置，不随会话复制 */
  announcement: string;
  created_at: string;
  updated_at: string;
}

/** chat_group_member 表行：群聊组的成员（迁移 016） */
export interface ChatGroupMemberRow {
  id: number;
  group_id: string;
  agent_key: string;
  /** 走哪个厂商通道：claude / codex / cursor / opencode / gemini */
  provider: string;
  /** 厂商内具体模型；NULL 交给 CLI 决定 */
  model: string | null;
  name: string;
  duty: string;
  system_prompt: string;
  sort_order: number;
  created_at: string;
}

/** chat_session 表行：一次群聊会话（多 Agent + 人类共同参与） */
export interface ChatSessionRow {
  id: string;
  /** 所属项目；NULL 表示不属于任何项目的临时讨论 */
  project_id: string | null;
  /** 所属群聊组；NULL 是 016 之前的存量数据（迁移已回填，正常不会为空） */
  group_id: string | null;
  title: string;
  /** 累计花费（美元）；用户要求「看得到但不设上限」 */
  total_cost_usd: number;
  created_at: string;
  updated_at: string;
}

/** chat_message 表行：一条发言 */
export interface ChatMessageRow {
  id: number;
  session_id: string;
  author_kind: 'user' | 'agent';
  /** agent 时的角色 key；user 时为 NULL */
  author_key: string | null;
  /** 该发言使用的 claude 会话 uuid（续聊依据） */
  agent_session_id: string | null;
  content: string;
  cost_usd: number;
  /** 1 表示该发言是失败占位（空台词 ≠ 没说话） */
  failed: number;
  /** 发言顺序稳定排序键 */
  seq: number;
  created_at: string;
}

/** chat_agent 表行：会话内的一个参与者（真实厂商的模型 + 可选人格） */
export interface ChatAgentRow {
  id: number;
  session_id: string;
  agent_key: string;
  /** 走哪个厂商通道：claude / codex / gemini */
  provider: string;
  /** 厂商内具体模型；NULL 交给 CLI 决定 */
  model: string | null;
  name: string;
  duty: string;
  system_prompt: string;
  /** 该参与者的 CLI 会话 id；首次发言后才有值 */
  agent_session_id: string | null;
  sort_order: number;
  created_at: string;
}

/** 新建会话入参 */
export interface CreateChatSessionParams {
  id: string;
  projectId?: string | null;
  /** 所属群聊组（成员从这里复制成会话内快照） */
  groupId?: string | null;
  title: string;
}

/** 新建群聊组入参 */
export interface CreateChatGroupParams {
  id: string;
  projectId?: string | null;
  name: string;
  /** 群公告；省略 = 空公告 */
  announcement?: string;
}

/** 写入 / 更新组成员入参（与会话内参与者同形状，但无会话钥匙） */
export interface UpsertChatGroupMemberParams
  extends Omit<UpsertChatAgentParams, 'sessionId' | 'agentSessionId'> {
  groupId: string;
}

/** 追加消息入参 */
export interface AppendChatMessageParams {
  sessionId: string;
  authorKind: 'user' | 'agent';
  authorKey?: string | null;
  agentSessionId?: string | null;
  content: string;
  costUsd?: number;
  failed?: boolean;
  /** 省略时自动取 nextChatSeq */
  seq?: number;
}

/** 写入 / 更新参与者入参 */
export interface UpsertChatAgentParams {
  sessionId: string;
  agentKey: string;
  /** 走哪个厂商通道：claude / codex / gemini */
  provider: string;
  /** 厂商内具体模型；省略或 null 交给 CLI 决定 */
  model?: string | null;
  name: string;
  duty: string;
  systemPrompt: string;
  agentSessionId?: string | null;
  sortOrder?: number;
}

/**
 * 群里最后一条发言（侧边栏预览用）。
 *
 * ## 为什么是「一条」而不是完整的消息
 *
 * 二级侧边栏每个群只显示一行「谁说了什么」，把消息全量拉给渲染层是纯浪费。
 * 聚合在主进程做完（`lastGroupMessage`），一次 JOIN 取到作者名 ——
 * 作者名需要 `chat_agent.name`，渲染层拿不到（它只加载当前会话的参与者）。
 *
 * ## 为什么带 authorKind
 *
 * `author_key` 为 NULL 就是人类发言，界面上要显示「我」而不是厂商名；
 * 把这条判断留在 SQL 里（`COALESCE`）会让「空 agent 名」和「人类」混成一团。
 */
export interface GroupLastMessageRow {
  /** user（人类） / agent（AI 角色） */
  author_kind: string;
  /** agent 的展示名；人类发言为 null */
  author_name: string | null;
  /** 原样正文（截断与换行折叠在读取时做，库里仍保留完整记录） */
  content: string;
  /** SQLite 的 DATETIME 文本（UTC，无时区标记） */
  created_at: string;
}
