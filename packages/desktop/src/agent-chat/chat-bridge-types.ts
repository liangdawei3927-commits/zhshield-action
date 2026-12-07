/**
 * 渲染层与主进程之间的桥接口（preload 暴露的 `window.electronAPI.chat*`）。
 *
 * 从 `chat-logic.ts` 抽出：这两个接口加起来近百行类型声明，与聊天状态机
 * 无关，却把那个文件推过了 400 行门禁。取值函数也放这里，避免各文件
 * 各写一份 `window.electronAPI as unknown as ...` 的断言。
 */
import type { ChatAgent, ChatMessage } from './chat-core';
import type { PendingAttachment } from './chat-attachments';
import type {
  BuiltinAgentTemplate,
  ChannelProbeInfo,
  ChatGroupSummary,
  ConfirmHandoffPayload,
  ConfirmProfileProposalPayload,
  GroupMember,
  LedgerRoundView,
  RemoveAgentPayload,
  RoundCardView,
  RoundStepView,
  SendPayload,
  SessionSummary,
  UndoRoundReply,
  UpsertAgentPayload,
} from './chat-contract';

export interface ChatBridge {
  createSession: (p?: {
    projectPath?: string | null;
    groupId?: string | null;
    title?: string;
  }) => Promise<{
    ok: boolean;
    session?: SessionSummary;
    agents?: ChatAgent[];
    error?: string;
  }>;
  listSessions: (projectPath?: string | null) => Promise<{
    ok: boolean;
    sessions: SessionSummary[];
    error?: string;
  }>;
  getSession: (sessionId: string) => Promise<{
    ok: boolean;
    session?: SessionSummary;
    agents?: ChatAgent[];
    messages?: ChatMessage[];
    error?: string;
  }>;
  deleteSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  renameSession: (p: {
    sessionId: string;
    title: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  upsertAgent: (
    p: UpsertAgentPayload,
  ) => Promise<{ ok: boolean; agent?: ChatAgent; error?: string }>;
  removeAgent: (p: RemoveAgentPayload) => Promise<{ ok: boolean; error?: string }>;
  send: (p: SendPayload) => Promise<{
    ok: boolean;
    userMessage?: ChatMessage;
    error?: string;
    /**
     * 这条失败是「轮次上限」——界面据此换成可点的「再续 N 轮」按钮。
     *
     * 与 `error` 一起回来而不是另开一个返回值：它本来就是同一条失败，
     * 分成两种形状会让调用方写两条互斥分支，且很容易只处理其中一条。
     */
    capReached?: boolean;
    /** 已达的有效上限（按钮文案要写明续到第几轮） */
    cap?: number;
  }>;
  /**
   * 手动解除讨论的轮次上限（「再续 10 轮」）。
   *
   * 只改额度不重发：被拦下的正文从没落库，主进程手里没有它，
   * 界面上那句话还在输入框里，由用户自己再按发送。
   */
  extendRoundCap: (p: { sessionId: string }) => Promise<{
    ok: boolean;
    /** 解除后的有效上限（徽标与拦截判据都用它） */
    cap?: number;
    error?: string;
  }>;
  /** 确认交接：只唤醒目标，按目标角色的权限开一轮（主进程会再校验一次） */
  confirmHandoff: (p: ConfirmHandoffPayload) => Promise<{ ok: boolean; error?: string }>;
  /** 确认档案提案：主进程按消息 id 重新解析并写入 judgment-log / index */
  confirmProfileProposal: (p: ConfirmProfileProposalPayload) => Promise<{
    ok: boolean;
    kind?: 'profile' | 'result';
    entryId?: string;
    error?: string;
  }>;
  /**
   * 撤回自己发起的一轮（用户气泡下方的「撤回」按钮）。
   *
   * `deletedIds` 是**实际被删掉的全部消息 id**：除了用户这一句，还包括它对出的
   * 那几条 Agent 回复。渲染层必须按这份清单过滤，否则只摘掉用户气泡、留下
   * 几条 AI 在回答没人问过的问题（2026-12-02 用户要求连带删除）。
   */
  retractMessage: (p: {
    sessionId: string;
    messageId: string;
  }) => Promise<{ ok: boolean; deletedIds?: number[]; error?: string }>;
  stop: () => Promise<{ ok: boolean; error?: string }>;
  /**
   * 收束：停下论证并产出三项结论，**不打断当前轮**。
   *
   * 与 `stop` 分成两个方法：前者保内容、后者丢半截，混成一个带 flag 的方法
   * 会让某次忘传参数静默走成另一种语义。
   */
  conclude: () => Promise<{ ok: boolean; error?: string }>;
  /**
   * 打开原生文件选择框。
   *
   * 返回的是**用户选中的源文件**（绝对路径 + 预览图），尚未落盘 ——
   * 落盘发生在发送时（主进程把副本拷进应用数据目录），
   * 这样用户选了又删掉的附件不会在磁盘上留下残渣。
   */
  pickAttachments: () => Promise<{
    ok: boolean;
    attachments?: PendingAttachment[];
    /** 被跳过的文件及原因（太大 / 不是普通文件 / 读不到） */
    rejected?: string[];
    error?: string;
  }>;
  /** 读图片为 data URL；非图片 / 太大 / 不在附件目录内时为 null */
  attachmentPreview: (p: { path: string }) => Promise<string | null>;
  /** 用系统默认应用打开附件 */
  openAttachment: (p: { path: string }) => Promise<{ ok: boolean; error?: string }>;
  builtinAgents: () => Promise<BuiltinAgentTemplate[]>;
  /**
   * 探测各家 CLI 是否可用（只查可执行文件，不发真实请求）。
   *
   * `providers` 只探指定几家（装完一家只重探它）；`force` 跳过缓存
   * （界面上的「重新检测」）。两者都可省略 —— 省略即「按缓存探全部」。
   */
  probeChannels: (payload?: {
    providers?: string[];
    force?: boolean;
  }) => Promise<{ ok: boolean; channels?: ChannelProbeInfo[] }>;
  /**
   * 本机模型清单：provider → 该通道「本家」口径下读到的模型名。
   *
   * 读不到的通道缺省（不是空数组也要当「没有」处理）：渲染层据此回落到内置清单。
   * 结果在主进程侧带 60 秒缓存，菜单每次打开都可以放心调。
   */
  listModels: () => Promise<{ ok: boolean; providers?: Record<string, string[]> }>;
  /** 列出该会话最近几轮的改动账本（新→旧） */
  listWriteRounds: (sessionId: string) => Promise<{
    ok: boolean;
    rounds?: LedgerRoundView[];
    error?: string;
  }>;
  /** 整轮撤销：会把文件真的写回磁盘，主进程先复核磁盘现状再决定是否覆盖 */
  undoWriteRound: (roundId: string) => Promise<UndoRoundReply>;
  /**
   * 列出该会话的轮次任务卡（新→旧）。
   *
   * 与 `listWriteRounds` 的区别：那个只回「改动账本」（文件 + 撤销），
   * 这个还带轮次的结论、待办与花费（迁移 027）。卡片的「能不能撤销」
   * 由主进程算好（判据与 `undoWriteRound` 的拒绝条件同源）。
   */
  listRoundCards: (p: { sessionId: string; limit?: number }) => Promise<{
    ok: boolean;
    cards?: RoundCardView[];
    error?: string;
  }>;
  /**
   * 展开一张轮次卡时才拉的步骤明细（迁移 028）。
   *
   * 不塞进 `listRoundCards`：20 轮 × 200 步会把一次刷新变成几 MB 载荷，
   * 而绝大多数时候用户只看收起态的数字。
   */
  listRoundSteps: (p: { roundId: string }) => Promise<{
    ok: boolean;
    steps?: RoundStepView[];
    error?: string;
  }>;
  onEvent: (cb: (e: unknown) => void) => () => void;
}

/** preload 暴露的群聊组桥 */
export interface ChatGroupsBridge {
  list: (projectPath?: string | null) => Promise<{
    ok: boolean;
    groups: ChatGroupSummary[];
    error?: string;
  }>;
  /**
   * 参谋群（迁移 025）。
   *
   * 它被 `list` 永久排除——不属于任何项目，不该出现在项目群列表里。
   * 这条是它唯一的读取入口，界面据此渲染侧边栏顶部那个固定项。
   */
  staff: () => Promise<{ ok: boolean; group?: ChatGroupSummary; error?: string }>;
  create: (p?: {
    projectPath?: string | null;
    name?: string;
    announcement?: string;
    providers?: string[];
  }) => Promise<{ ok: boolean; group?: ChatGroupSummary; error?: string }>;
  /** 改群名 / 群公告：只给其中一项时另一项不动 */
  update: (p: {
    groupId: string;
    name?: string;
    announcement?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  rename: (p: { groupId: string; name: string }) => Promise<{ ok: boolean; error?: string }>;
  /** 邀请 / 移出 Agent：整组的厂商列表一次提交 */
  setProviders: (p: {
    groupId: string;
    providers: string[];
  }) => Promise<{ ok: boolean; error?: string }>;
  remove: (groupId: string) => Promise<{ ok: boolean; error?: string }>;
  /** 进群即读：推进该群的已读位点（侧边栏红点的唯一清除入口） */
  markRead: (groupId: string) => Promise<{ ok: boolean; error?: string }>;
  members: (groupId: string) => Promise<{ ok: boolean; members: GroupMember[]; error?: string }>;
  upsertMember: (
    p: GroupMember & { groupId: string },
  ) => Promise<{ ok: boolean; member?: GroupMember; error?: string }>;
  removeMember: (p: { groupId: string; agentKey: string }) => Promise<{
    ok: boolean;
    error?: string;
  }>;
}

export function getBridge(): ChatBridge | null {
  return window.electronAPI?.chat ?? null;
}

/** 取群聊组桥；未启用时返回 null（调用方给出可操作提示） */
export function getGroupsBridge(): ChatGroupsBridge | null {
  return window.electronAPI?.chatGroups ?? null;
}
