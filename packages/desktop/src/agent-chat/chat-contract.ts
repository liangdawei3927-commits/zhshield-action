/**
 * 群聊 IPC 桥的类型契约（渲染层与 preload 共用同一份定义）。
 *
 * 单独成模块的原因：重构门禁实测到「preload、ipc/chat、chat-logic 三处
 * 各写一遍」的 duplicated-code。契约写三遍不只难看 ——
 * 改一处忘另一处就会在运行时炸在类型检查不到的地方（IPC 边界是 any）。
 *
 * ## 与 @zh/db 的关系：形状相同的类型一律派生，不重写
 *
 * 入参与行类型（`UpsertAgentPayload` / `SessionSummary` 等）与 `@zh/db` 里的
 * 定义**必须完全一致**，否则 IPC 边界上会出现「渲染层以为能传 model，
 * 主进程的类型里没有」这类只在运行时炸的问题。派生（`Pick` / `Omit`）
 * 让编译器替我们守住这条一致性，而不是靠人肉同步两份接口。
 *
 * 用 `import type`：只是类型，不进渲染 bundle。
 */
import type { ChatAttachmentRef, ChatSessionRow, UpsertChatAgentParams } from '@zh/db';
import type { ChatPermission } from './chat-core';
import type { ChatSessionMode } from './chat-session-mode';
import type { ChatAgentRole } from './chat-role';
import type { HandoffProposal } from './chat-handoff';
import type { ProfileProposal } from './chat-profile';
import type { OrderProposal } from './chat-order';

/** 会话摘要（列表用）：直接取 DB 行形状，避免两处字段漂移 */
export type SessionSummary = Pick<
  ChatSessionRow,
  'id' | 'title' | 'total_cost_usd' | 'group_id' | 'created_at' | 'updated_at'
>;

/**
 * 群聊组摘要（二级侧边栏用）。
 *
 * `sessionCount` / `lastActiveAt` 由主进程聚合算好再回传，而不是让渲染层
 * 拿全量会话自己 groupBy：这一层要的是「这个群最近有没有动静」，
 * 渲染层再算一遍等于把同一份聚合逻辑写两处，两处必然对不上。
 *
 * 注意：2026-11-25 起一个群只对应一个会话，`sessionCount` 只作为
 * 历史数据（老库里一个群挂多条会话）的兜底信息，不再显示在侧边栏。
 */
/** 群行第二行的预览：谁 + 说了什么（正文已在主进程折行截断） */
export interface GroupLastMessage {
  /** 人类发言固定为「我」；AI 发言用它的展示名 */
  authorName: string;
  text: string;
  /** SQLite 的 DATETIME 文本（UTC，无时区标记），格式化见 `group-list-format.ts` */
  createdAt: string;
}

export interface ChatGroupSummary {
  id: string;
  name: string;
  /**
   * 会话形态：`project` = 多人协作的群，`staff` = 参谋单聊。
   *
   * ## 为什么必须让渲染层拿到它
   *
   * 在此之前渲染层只知道「这个群有哪些 provider」，参谋群与「只装了 DeepSeek
   * 的项目群」在这个契约下**完全一致**，于是栏头只能无条件画「群管理」、左栏
   * 格子只能无条件「点一下就把这家拉进当前群」。结果是参谋被当成普通群对待：
   * 任何一家 Agent 都能被邀进参谋群，并在下一轮抢答（2026-12-02 实测 Claude
   * 进入参谋群后带走了本该只给参谋的档案片段）。
   *
   * 这不是漏了一个 if，是信息没到得了那一层 —— 所以补在契约里，让「这是不是群」
   * 成为渲染层可以判断的事实，而不是靠调用方各自传一个布尔。
   */
  kind: 'project' | 'staff';
  /**
   * 群公告（空串 = 没写）。
   *
   * 属于团队配置：进群就在消息区顶部看到，不算消息、不占会话历史。
   * 用空串而不是 `null` 表达「没写」—— 双空值会让渲染层的空判漏一半。
   */
  announcement: string;
  project_id: string | null;
  /** 组内会话数（历史数据可能 > 1；界面已不展示） */
  sessionCount: number;
  /** 组内成员的 provider 列表（去重、按 sort_order）——侧边栏据此画小徽标 */
  providers: string[];
  /** 组内最近一次活动时间（无会话时回落为组的 updated_at） */
  lastActiveAt: string;
  /**
   * 群里最后一条发言；`null` = 一句话都还没说过。
   *
   * 侧边栏群行第二行显示「谁：说了什么」，这是用户识别「这个群聊到哪了」
   * 的主要线索 —— 只看群名 + 成员色点，五个群长得几乎一样。
   */
  lastMessage: GroupLastMessage | null;
  /**
   * 是否有「上次读之后 AI 的发言」（迁移 021 的 `last_read_at` 与消息时间比较得出）。
   *
   * 由主进程算好再回传，而不是让渲染层拿消息列表自己数 —— 侧边栏只拿到
   * 最后一条摘要，数不出「中间漏了几条」。红点只在 `unread && !active` 时画：
   * 当前正打开着的群，红点没有意义。
   */
  unread: boolean;
  created_at: string;
  updated_at: string;
}

/** 组成员（组内稳定配置；会话内是它的快照）——字段名对齐会话内参与者 */
export interface GroupMember {
  key: string;
  name: string;
  provider: string;
  model: string | null;
  duty: string;
  systemPrompt: string;
  /** 角色：执行 / 审查 / 顾问；省略等同 executor */
  role?: ChatAgentRole;
}

/**
 * 写入 / 更新参与者入参。
 *
 * 派生自 DB 层同一个入参：`agentSessionId` 由主进程自己维护（它不该由界面传），
 * 故排除掉。
 */
export type UpsertAgentPayload = Omit<UpsertChatAgentParams, 'agentSessionId'>;

/**
 * 移除会话内参与者的入参。
 *
 * 这里只删 `chat_agent`（当前话题）；组配置 `chat_group_member` 走另一条
 * `chatGroups:removeMember`。两处由页面层组合成一个动作，缺一处就会表现为
 * 「删了但换话题又回来」或「群里还显示这个人」。
 */
export interface RemoveAgentPayload {
  sessionId: string;
  agentKey: string;
}

/**
 * 确认交接的入参。
 *
 * 只传目标与当前轮的场景参数；交接原因 / 下一步由主进程从**库里最后一条
 * 发言**重新解析，不信任渲染层转述 —— 界面能显示提案，但提案的权威来源
 * 始终是已经落库的那条消息。
 */
export interface ConfirmHandoffPayload {
  sessionId: string;
  targetKey: string;
  permission?: ChatPermission;
  mode?: ChatSessionMode;
  projectPath?: string | null;
}

/**
 * 确认档案提案的入参。
 *
 * 只传消息 id，不传提案内容：主进程按 id 重新读库、重新解析，避免渲染层
 * 伪造一条能写用户档案的提案。
 */
export interface ConfirmProfileProposalPayload {
  sessionId: string;
  messageId: string;
}

/** 发送发言的入参 */
export interface SendPayload {
  sessionId: string;
  text: string;
  mention?: string[];
  projectPath?: string | null;
  /**
   * 随这条发言带上的附件（图片 / 文件）。
   *
   * 渲染层传的是**用户选中的源文件**（主进程在发送时才把它拷进应用数据目录），
   * 所以这里只校验「存在、是文件、不超限」，不校验落盘路径 —— 落盘路径由主进程产。
   */
  attachments?: ChatAttachmentRef[];
  /**
   * 会话模式（交流 / 辩论 / 反驳）。调度方式由它推导：辩论串行，其余并发。
   *
   * 保留 `serial` 供旧调用方（含单测）继续可用；`mode` 一旦给出，
   * 调度以 `mode` 为准 —— 两处并存时以模式为准，避免「界面显示交流、
   * 实际按旧开关串行跑」这种口径漂移。
   */
  mode?: ChatSessionMode;
  /** @deprecated 请改用 `mode`；旧二档开关，仅在未传 `mode` 时生效 */
  serial?: boolean;
  /**
   * 权限档位；主进程会再归一化一次，缺省/脏值一律按 plan 处理。
   * 手动 / 自动两档下主进程强制串行，多家并发写同一工作区必然互相覆盖。
   */
  permission?: ChatPermission;
}

/** 内置参与者模板：与组成员同形状（界面上就是「拿这套配置新建一个成员」） */
export type BuiltinAgentTemplate = GroupMember;

/**
 * 探测结论（主进程与渲染层共用的最小形状）。
 *
 * 放在这里而不是各写一遍：这几项是「这家能不能跑」的全部内容，两边必须完全一致
 * —— 一边加字段另一边漏掉，表现是「界面上永远显示未安装」而主进程其实探测成功了。
 *
 * 主进程的 `ChannelProbe` 就是它（electron 侧本来就在 import 本目录的
 * `chat-core.ts`，方向一致），本文件再包一层 `provider`/`label` 给界面用。
 */
export interface ChannelProbeResult {
  available: boolean;
  /** 版本号等可读信息 */
  detail?: string;
  error?: string;
  /**
   * 没能得出结论（探测超时 / 被信号杀掉 / 机器负载过高）。
   *
   * **必须与 `available: false` 区分开**：`available: false` 的意思是
   * 「确认没装或跑不起来」，界面该打橙点、该写「未装」；
   * 而这里的意思是「这次没测出来」——CLI 大概率装着，只是 `--version`
   * 本身就要几十秒（实测 gemini 36–50s、workbuddy 33–43s）。
   *
   * 以前两者混成一个 `available: false`，用户看到的就是「明明装了却提示未装，
   * 刷新一下又正常了」。结论不明确时不下结论，比下一个错结论好。
   */
  indeterminate?: boolean;
}

/** 通道探测结果：探测结论 + 「是哪一家」 */
export interface ChannelProbeInfo extends ChannelProbeResult {
  provider: string;
  label: string;
}

/**
 * 工具结果类字段：实时条目、历史步骤、通道结果共用一份定义（27 号稿）。
 *
 * 以前同一组字段在 `ChatEventPayload` / `ToolProgressItem` / `RoundStepView`
 * 里各写一遍，被 zhcheck 判成多处重复；更要紧的是「加一个字段只改两处」
 * 会让 IPC 两端悄悄漂移（边界是 any，编译器抓不到）。
 */
export interface ToolOutcomeFields {
  /** 通道明确给出的退出码；缺省 = 不提供（不是 0） */
  exitCode?: number;
  /** 开始 → 结果耗时；缺省 = 通道不回报或无法配对 */
  durationMs?: number;
  /** 编辑类：本次编辑的增 / 删行数（不是文件级） */
  addedLines?: number;
  removedLines?: number;
  /** 编辑片段（old / new 以 `TOOL_DIFF_SEPARATOR` 分隔） */
  diffExcerpt?: string;
  /** 输出尾（已脱敏 + 截断）；缺省 = 通道不提供 */
  outputTail?: string;
  /** 本次动作涉及的文件数 */
  fileCount?: number;
}

/**
 * 群聊事件：主进程 → 渲染进程的推送形状。
 *
 * 字段全部可选：IPC 边界是 any，渲染层只能按「可能缺」来写，
 * 硬标成必填会给出虚假的类型安全。
 */
export interface ChatEventPayload extends ToolOutcomeFields {
  type: string;
  /**
   * 这条事件所属的会话。
   *
   * 主进程按窗口推送，而窗口里可以切到别的群；后台那一轮仍在跑。
   * 渲染层必须靠它把事件交给**对应的会话**，否则参谋视图里会出现
   * 技术部正在说的话（2026-12-05 报障）。
   */
  sessionId?: string;
  agentKey?: string;
  name?: string;
  provider?: string;
  providerLabel?: string;
  text?: string;
  /**
   * `agent-done` 专用：这条回复在库里的行 id。
   *
   * 渲染层据此给气泡挂**真实** id —— 用户撤回首轮时主进程回传的
   * `deletedIds` 是库里的 id，拿自造的 `live_*` 去比永远对不上，
   * 表现就是「用户的话删了，Agent 的回复还留在屏上」。
   */
  messageId?: string;
  costUsd?: number;
  tokens?: number;
  failed?: boolean;
  error?: string;
  message?: string;
  totalCostUsd?: number;
  totalTokens?: number;
  /** 写档一轮结束后的范围核对告警（主进程 → 渲染层） */
  warning?: string;
  /** `write-ledger` 专用：账本轮次 id（撤销时按它取明细） */
  roundId?: string;
  /**
   * `write-ledger` 专用：本轮改了哪些文件。
   *
   * 主进程直接带上来，是为了让界面不必为了显示一个列表再走一趟 IPC ——
   * 撤销时仍会按 `roundId` 从库里取权威明细。
   */
  files?: Array<{
    path: string;
    changeKind?: 'created' | 'modified' | 'deleted';
    /** 改动归属的显示名；无法归属时为 undefined（旧账本 / 算不出逐人快照） */
    agentName?: string;
  }>;
  // 注：上面这份是「IPC 收到的原始形状」（字段全可选，因为边界是 any），
  // 与 `WriteLedgerFile`（内部已归一化）刻意不同形，不能合并。
  /** `write-ledger` 专用：整轮不可撤销的原因（非 git 仓库 / 备份失败等） */
  unavailableReason?: string;
  /**
   * `write-ledger` 专用：轮前没进备份的文件（软链 / 目录 / 特殊文件 / 单条 IO 失败）。
   *
   * 与 `unavailableReason` 刻意分开：这些文件退不回去，但**其余文件照常能退**。
   * 合成一条整轮红条会让用户以为整轮作废，从而放弃本来能救的那部分改动。
   */
  skippedFiles?: Array<{ path: string; reason: string }>;
  /**
   * 本轮序号：`round-phase` 用它画「第 N/10 轮」；`tool-progress` / `tool-result`
   * 用它给步骤分段（27 号稿 §6 M1），同一条字段两种事件共用。
   */
  round?: number;
  /** `round-phase` 专用：总硬顶 */
  cap?: number;
  /** `round-phase` 专用：阶段 */
  phase?: 'normal' | 'overdue' | 'closing';
  /** `round-phase` 专用：当前会话模式 */
  mode?: ChatSessionMode;
  /** `round-phase` 专用：本轮附加说明（收敛判定结论等） */
  note?: string;
  /** `notice` 专用：提示级别。只有 info —— 降级不是故障，不该画成红条 */
  level?: 'info';
  /** `tool-progress` 专用：五类归一化后的动作 */
  kind?: 'read' | 'edit' | 'run' | 'search' | 'other';
  /** `tool-progress` 专用：文件路径 / 命令 / 查询词 */
  detail?: string;
  /** `tool-progress` 专用：原生工具名（排查用） */
  raw?: string;
  /** `tool-progress` / `tool-result` 专用：步骤 id（按它原地合并） */
  stepId?: string;
  /** `tool-progress` 专用：开始时刻（主进程时钟） */
  startedAt?: number;
  /** `tool-result` 专用：结果状态 */
  status?: 'ok' | 'fail' | 'unknown';
  /** `todo-list` 专用：执行者当前的待办快照（全量） */
  todos?: Array<{ content: string; status: TodoStatus }>;
  /** `handoff-proposed` 专用：合法交接提案，等待用户确认 */
  proposal?: HandoffProposal;
  /** `profile-proposal` 专用：待确认的档案提案 */
  profileProposal?: ProfileProposal;
  /** `staff-order` 专用：参谋拟令（可带走的执行指令） */
  order?: OrderProposal;
}

/**
 * 待办条目的三种状态。
 *
 * 单独命名并从这里导出：主进程的 `TodoItem` 与界面的 `TodoItemView` 是同一条
 * 数据的两个视角，曾经各写一遍联合类型，既被门禁判为 duplicated-code，
 * 也意味着「加一种状态要记得改两处」。
 */
export type TodoStatus = 'pending' | 'in_progress' | 'completed';

/** 界面上的待办条目（执行者自报，不可编辑） */
export interface TodoItemView {
  content: string;
  status: TodoStatus;
}

/**
 * 编辑片段里 old / new 两段的分隔符（27 号稿 §6 M1）。
 *
 * 用不可见控制区字符而不是 `---`：编辑内容里本身就可能出现 `---`（文件头
 * 注释、YAML），普通分隔符会让界面把正文切成三段。U+241E 在正常源码里
 * 不会出现，分隔语义不会歧义。
 */
export const TOOL_DIFF_SEPARATOR = '\n␞\n';

/** 界面上的工具调用进度条目（执行档的「做了什么」） */
export interface ToolProgressItem extends ToolOutcomeFields {
  agentKey: string;
  name: string;
  provider: string;
  providerLabel: string;
  kind: 'read' | 'edit' | 'run' | 'search' | 'other';
  detail: string;
  /** 发生时刻（毫秒）；工作台按它显示时间列，缺省时显示空 */
  at?: number;
  /** 稳定的步骤 id；与 `tool-result` 事件按它原地合并 */
  stepId?: string;
  /** 发生时刻（主进程时钟）；耗时计算与时间列共用它 */
  startedAt?: number;
  /** 这一条属于第几轮；工作台按轮分段、不再随新一轮清空 */
  round?: number;
  /** 结果状态；开始态缺省（画中性灰点），收到 tool-result 后填充 */
  status?: 'ok' | 'fail' | 'unknown';
}

/** 界面上的轮次指示（第 N/10 轮 + 阶段） */
export interface RoundInfo {
  round: number;
  cap: number;
  phase: 'normal' | 'overdue' | 'closing';
  mode: ChatSessionMode;
  /** 本轮附加说明；显示在徽标悬停里，不占横向空间 */
  note?: string;
}

/**
 * 「本会话已到轮次上限」的可解除状态。
 *
 * 与 `error` 分开存放：错误条讲的是「哪里坏了」，而这条讲的是「你可以续」——
 * 它要带一个按钮，颜色与文案都完全不同（红条会把用户吓退，以为系统坏了）。
 *
 * `text` 存着被拦下的那句原话：拦截发生在落库之前，主进程没有它的副本，
 * 点了「再续」之后要把这句话放回输入框，否则用户得重打一遍。
 */
export interface RoundCapBlock {
  /** 拦截时给用户看的原因（已含「可点再续 N 轮」的指引） */
  message: string;
  /** 当前有效上限（按钮上写明续到第几轮） */
  cap: number;
  /** 被拦下的正文；空串表示这条发言本来就没有正文（只带附件） */
  text: string;
}

/**
 * 界面上「本轮改动」那一条所需的最小状态。
 *
 * 放在 contract 层而不是 `chat-events.ts`：事件的**生产者**（主进程）与
 * **消费者**（store + 界面）都要用同一个形状，而 `chat-store` 去 import
 * `chat-events` 会绕成 `store → events → logic → store` 的循环。
 * 这里只放类型，编译后消失，两边都拿得到同一份定义。
 */
/**
 * 账本里的一条文件改动。
 *
 * 主进程（`electron/ipc/chat-events-type.ts`）与渲染层共用这一份：
 * 两处各写一遍会被重构门禁判成 duplicated-code，而那正是「改一处忘另一处」
 * 这类只在运行时炸的缺陷的温床（IPC 边界是 any，编译器看不见）。
 */
export interface WriteLedgerFile {
  path: string;
  changeKind: 'created' | 'modified' | 'deleted';
  /** 改动归属的显示名；无法归属时为 undefined（旧账本 / 算不出逐人快照） */
  agentName?: string;
}

export interface WriteLedgerState {
  roundId: string;
  files: WriteLedgerFile[];
  /** 非空表示这一轮退不回去，界面要明说而不是给一个点不动的按钮 */
  unavailableReason: string | null;
  /**
   * 这些文件退不回去，但同一轮其余文件照常能退。
   *
   * 与 `unavailableReason` 分开显示：整轮红条会让人放弃本来能救的那部分。
   */
  skippedFiles?: Array<{ path: string; reason: string }>;
}

/**
 * 账本里的一轮（历史列表用）。
 *
 * `status` 三态而不是布尔：`unavailable` 是「这一轮压根没能留底」
 * （不是 git 仓库 / 轮前脏文件过多 / 备份写失败），与「已经撤回过」是
 * 两件完全不同的事，界面该说的话也不同。
 */
export interface LedgerRoundView {
  id: string;
  status: 'done' | 'undone' | 'unavailable';
  fileCount: number;
  createdAt: string;
  undoneAt: string | null;
  unavailableReason: string | null;
  files: Array<{
    path: string;
    changeKind: 'created' | 'modified' | 'deleted';
    /** 该文件是否已被撤回；false 而轮次已 undone 表示这个没退成 */
    restored: boolean;
  }>;
}

/**
 * 一张「这一轮干了什么」的卡（迁移 027；渲染层与主进程共用）。
 *
 * ## 为什么不是把三张表原样透给渲染层
 *
 * 摘要表（轮次状态与结论）、账本表（改了哪些文件）、撤销状态分在三处，
 * 让渲染层自己 join 等于把「哪一轮能撤销」的判据写两遍。IPC 边界是 `any`，
 * join 写错不会有任何编译期提示 —— 所以主进程拼好一次，界面只负责画。
 *
 * ## 为什么 `undoable` 由主进程算
 *
 * 判据依赖账本 `status` 与 `unavailable_reason` 两个字段，而「什么时候
 * 拒绝撤销」写在 `chat:undoWriteRound` 里。两处各写一遍必然漂移，
 * 症状是「按钮亮着，点下去才被告知不能撤销」—— 本仓反复拒绝的假开关。
 */
export interface RoundCardView {
  roundId: string;
  /** 第几轮 / 第几步（口径同 `chat_session.round_seq`） */
  round: number;
  mode: ChatSessionMode;
  /**
   * 这一轮的结局。
   *
   * `aborted` 是用户自己点的停止，`all_failed` 是全员没返回结果 ——
   * 两者在界面上要说不同的话，合成一个「失败」会把人推去排查错的环节。
   */
  status: 'done' | 'aborted' | 'all_failed' | 'unavailable';
  /** 收尾结论；null = 这一轮没给出结论 */
  signal: 'task_done' | 'task_continue' | 'verdict_pass' | 'verdict_fail' | null;
  /** 结论后面那句话（TASK 的「下一步」/ VERDICT 的失败理由） */
  signalNote?: string;
  todos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>;
  changedFiles: number;
  /** 全轮合计的加/删行；任一文件测不出来时缺省（不显示「+0 −0」） */
  addedLines?: number;
  removedLines?: number;
  costUsd: number;
  tokens: number;
  /** 这一轮开轮时间（摘要的 `started_at`）；消息按它与 `endedAt` 落段 */
  createdAt: string;
  /**
   * 这一轮收尾时间；缺省 = 还没收尾。
   *
   * 老库（迁移 027 之前）没有这一列，缺省时分组退回「只按开轮时间」，
   * 不会因此把消息扔进错误的轮次。
   */
  endedAt?: string;
  /**
   * 触发这一轮的用户消息行 id；自动续跑的轮次没有。
   *
   * 用户消息发生在开轮**之前**，按时间会落到上一轮的尾巴上，只能按 id 认领。
   */
  userMessageId?: number;
  /** 这一轮改动的文件；无账本时为空数组 */
  files: RoundCardFile[];
  /**
   * 这一轮记录了几步工具调用（迁移 028，27 号稿 M2）。
   *
   * 收起态只显示数字；明细走 `chat:listRoundSteps` 展开时才拉，
   * 否则 20 张卡 × 200 条会把一次刷新变成几 MB 的 IPC 载荷。
   */
  stepCount: number;
  /** 其中跑命令的步数（收起态「N 步 · M 命令」） */
  commandCount: number;
  /** 整轮能不能撤销；false 时 `undoBlockedReason` 说明为什么 */
  undoable: boolean;
  undoBlockedReason?: string;
}

/**
 * 轮次过程里的一步（迁移 028，27 号稿 M2/M3）。
 *
 * 与实时事件 `ToolProgressItem` 字段基本同形，但来源是库：`stepId` 必填、
 * 没有「渲染层时钟」，历史回看也不需要 `at`。单独命名而不是复用，是为了
 * 让「实时」与「回看」两条链各自演进时不互相绑架。
 */
export interface RoundStepView extends ToolOutcomeFields {
  stepId: string;
  /** 轮内顺序（1 起） */
  seq: number;
  agentKey: string;
  /** 显示名；查不到时缺省（不猜） */
  agentName?: string;
  provider: string;
  kind: 'read' | 'edit' | 'run' | 'search' | 'other';
  detail: string;
  status: 'ok' | 'fail' | 'unknown';
}

/** 卡片里的一行文件改动 */
export interface RoundCardFile {
  path: string;
  changeKind: 'created' | 'modified' | 'deleted';
  /** 改动归属的显示名；无法归属时缺省 */
  agentName?: string;
  /** 这个文件加/删了几行；缺省 = 测不出来（二进制 / 无备份） */
  addedLines?: number;
  removedLines?: number;
  /** 是否已撤销回原状 */
  restored: boolean;
}

/** 整轮撤销的返回体；成功与部分成功都要回，界面逐条列出「退回去了 / 没退成」 */
export interface UndoRoundReply {
  ok: boolean;
  restored: string[];
  removed: string[];
  skipped: Array<{ path: string; reason: string }>;
  error?: string;
}
