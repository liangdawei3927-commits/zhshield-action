/**
 * 多 Agent 群聊的表行与入参类型（迁移 015 / 016）。
 *
 * 从 `types.ts` 拆出：该文件已超 400 行阈值（门禁 oversized-file），
 * 而群聊这块是自成一体的领域 —— 与项目/评分/哨兵那几组类型没有交叉引用，
 * 拆出来既能过门禁，也让「群聊有哪些表」一眼可查。
 */

// ─── 多 Agent 群聊（迁移 015）────────────────────────────────

/**
 * 群类型（迁移 025）。
 *
 * `project` = 属于某个项目（存量全部）；
 * `staff` = 参谋群：不属于任何项目、单成员、永久存活。
 */
export type ChatGroupKind = 'project' | 'staff';

/** chat_group 表行：一个群聊组（成员稳定、话题可多开）（迁移 016 / 017 / 025） */
export interface ChatGroupRow {
  id: string;
  /** 所属项目；NULL 表示不属于任何项目的临时群 */
  project_id: string | null;
  name: string;
  /** 群公告；空串 = 没写（迁移 017）。属于团队配置，不随会话复制 */
  announcement: string;
  /**
   * 用户读到的时间点（迁移 021）。空串 = 从未读过。
   *
   * 与 `updated_at` 是两件事：后者是「群最近有活动」，改名/拉人都可能推进；
   * 这一列只在用户真正进群读消息时前进，是未读红点唯一的判定依据。
   */
  last_read_at: string;
  /**
   * 群类型（迁移 025）。
   *
   * `project` = 存量全部，属于某个项目；
   * `staff` = 参谋群，不属于任何项目、单成员、永久存活。
   *
   * **只有这两种，不预留第三种**：多一种取值就多一条「不带参数时该排除哪些」
   * 的判断，而每一次这类判断都是一次漏的机会。
   */
  kind: ChatGroupKind;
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
  /** 参与者角色：executor / reviewer / advisor（迁移 022） */
  role: string;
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
  /**
   * 已经跑完的轮次数（迁移 020）。
   *
   * 自动续跑的轮次没有用户发言，不能从消息表推，必须落库；
   * 语义是「本轮全员发言均已落库」的次数，用户触发与自动续跑都算。
   */
  round_seq: number;
  /**
   * 手动解除轮次上限时额外获得的轮次数（迁移 026）。
   *
   * 有效上限 = `CHAT_MAX_ROUNDS` + 本值。用「额外额度」而不是「把上限改成另一个绝对值」：
   * 上限常量将来若调整（比如产品上把讨论改成 8 轮），已续过额度的话题应当跟着
   * 平移，而不是被一个写死的旧绝对值锁住。
   */
  round_cap_extra: number;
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
  /**
   * 附件的 JSON 数组（迁移 019）；`''` = 没有附件。
   *
   * 存 JSON 字符串而不是另开一张表：附件永远跟着某一条发言走，
   * 不存在「单独查全部附件 / 跨消息复用」的用法（详见迁移文件头注释）。
   * 读的时候一律过 `parseChatAttachments`，腐坏的 JSON 按「没有附件」处理。
   */
  attachments: string;
  created_at: string;
}

/**
 * 一条发言的附件引用（**只存路径，不存内容**）。
 *
 * ## 为什么只存路径
 *
 * 与「文档一键进群」同一条纪律：正文贴进 `content` 会让历史一次性膨胀，
 * 而且之后每一轮六家都要重读一遍（token 乘六），讨论会被稀释成复述。
 * 六家 CLI 都带读文件能力，给路径让它自己去看即可 —— 这也让「只讨论其中一段」
 * 变得自然。
 *
 * ## 为什么带 size
 *
 * 界面上要显示「1.2 MB」，而每次渲染都去 stat 一次磁盘等于把纯展示变成 IO；
 * 尺寸在**落盘那一刻**就定死了（附件是拷贝出来的副本，不会被外部改动），
 * 存下来是安全的。
 */
export interface ChatAttachmentRef {
  /** 展示名（原始文件名；落盘名可能被加前缀去重，界面认原名的） */
  name: string;
  /** 附件实体在应用数据目录里的绝对路径 */
  path: string;
  /** 字节数 */
  size: number;
  /** image = 图片（界面出缩略图）；file = 其它文件 */
  kind: 'image' | 'file';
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
  /** 参与者角色：executor / reviewer / advisor（迁移 022） */
  role: string;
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
  /** 群类型（迁移 025）；省略 = 'project'，保持存量行为 */
  kind?: ChatGroupKind;
}

/** 写入 / 更新组成员入参（与会话内参与者同形状，但无会话钥匙） */
export interface UpsertChatGroupMemberParams extends Omit<
  UpsertChatAgentParams,
  'sessionId' | 'agentSessionId'
> {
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
  /** 随这条发言发出的附件（图片 / 文件）；省略 = 没有附件 */
  attachments?: readonly ChatAttachmentRef[];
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
  /** 参与者角色；省略时按 executor（与迁移前的行为一致） */
  role?: string;
  agentSessionId?: string | null;
  sortOrder?: number;
}

/**
 * 两张成员表共有的列（chat_agent / chat_group_member）。
 *
 * 提取成类型而不是两处各写一份字面量：字段一旦漂移（比如某处漏了 role），
 * 只有运行到绑定参数那一步才会暴露，而报错位置在 SQL 的 INSERT。
 */
export type ChatMemberSharedInput = Pick<
  UpsertChatAgentParams,
  'agentKey' | 'provider' | 'model' | 'name' | 'duty' | 'systemPrompt' | 'role' | 'sortOrder'
>;

/** 归一化后的共有字段：role 必有值，model 可为 null */
export interface ChatMemberSharedFields {
  agentKey: string;
  provider: string;
  model: string | null;
  name: string;
  duty: string;
  systemPrompt: string;
  role: string;
  sortOrder: number;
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

/**
 * 一条交接边（迁移 023）。
 *
 * ## 为什么存 key 不存名字
 *
 * 名字用户随时可改，而这条记录要能在事后对上「当时是谁把活交给谁」。key 稳定，
 * 展示时再查 `chat_agent` 换名字；查不到就退回显示 key，不因改名丢审计。
 */
export interface ChatHandoffLinkRow {
  id: number;
  session_id: string;
  /** 发起交接的参与者 key */
  from_key: string;
  /** 接手的目标参与者 key */
  to_key: string;
  /** 毫秒时间戳（审计排序用） */
  created_at: number;
}
