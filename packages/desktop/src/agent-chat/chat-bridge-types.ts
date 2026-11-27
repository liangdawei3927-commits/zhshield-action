/**
 * 渲染层与主进程之间的桥接口（preload 暴露的 `window.electronAPI.chat*`）。
 *
 * 从 `chat-logic.ts` 抽出：这两个接口加起来近百行类型声明，与聊天状态机
 * 无关，却把那个文件推过了 400 行门禁。取值函数也放这里，避免各文件
 * 各写一份 `window.electronAPI as unknown as ...` 的断言。
 */
import type { ChatAgent, ChatMessage } from './chat-core';
import type {
  BuiltinAgentTemplate,
  ChannelProbeInfo,
  ChatGroupSummary,
  GroupMember,
  LedgerRoundView,
  RemoveAgentPayload,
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
  send: (p: SendPayload) => Promise<{ ok: boolean; userMessage?: ChatMessage; error?: string }>;
  stop: () => Promise<{ ok: boolean; error?: string }>;
  builtinAgents: () => Promise<BuiltinAgentTemplate[]>;
  probeChannels: () => Promise<{ ok: boolean; channels?: ChannelProbeInfo[] }>;
  /** 列出该会话最近几轮的改动账本（新→旧） */
  listWriteRounds: (sessionId: string) => Promise<{
    ok: boolean;
    rounds?: LedgerRoundView[];
    error?: string;
  }>;
  /** 整轮撤销：会把文件真的写回磁盘，主进程先复核磁盘现状再决定是否覆盖 */
  undoWriteRound: (roundId: string) => Promise<UndoRoundReply>;
  onEvent: (cb: (e: unknown) => void) => () => void;
}

/** preload 暴露的群聊组桥 */
export interface ChatGroupsBridge {
  list: (projectPath?: string | null) => Promise<{
    ok: boolean;
    groups: ChatGroupSummary[];
    error?: string;
  }>;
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
  const api = window.electronAPI as unknown as { chat?: ChatBridge };
  return api.chat ?? null;
}

/** 取群聊组桥；未启用时返回 null（调用方给出可操作提示） */
export function getGroupsBridge(): ChatGroupsBridge | null {
  const api = window.electronAPI as unknown as { chatGroups?: ChatGroupsBridge };
  return api.chatGroups ?? null;
}
