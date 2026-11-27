/**
 * 群聊事件类型（主进程 → 渲染进程）。
 *
 * 与 `src/agent-chat/chat-contract.ts` 的 ChatEventPayload 是同一批事件的两端：
 * 主进程发（本文件，字段严格），渲染进程收（那边字段可选，因为 IPC 是 any）。
 * 分开放是因为主进程不该 import 渲染层模块。
 *
 * 每条 agent 事件都带 provider / providerLabel：跨厂商群聊里
 * 「这条是谁说的」是首要信息，界面要据此配色与分区显示。
 */

export interface AgentEventBase {
  agentKey: string;
  name: string;
  /** 厂商通道 id：claude / codex / gemini */
  provider: string;
  /** 厂商展示名 */
  providerLabel: string;
}

export type ChatEvent =
  | ({ type: 'agent-start' } & AgentEventBase)
  | ({ type: 'agent-delta'; text: string } & AgentEventBase)
  | ({
      type: 'agent-done';
      text: string;
      costUsd: number;
      /** token 数：Codex 只给这个，不给美元 */
      tokens?: number;
      failed: boolean;
      error?: string;
    } & AgentEventBase)
  | {
      type: 'round-done';
      /** 本轮美元花费（只有 Claude 提供，其余记为 0） */
      totalCostUsd: number;
      /** 本轮总 token（各家能报的都算上） */
      totalTokens: number;
      /** 写档的范围核对告警；无越界 / 只讨论档时为 undefined */
      warning?: string;
    }
  | { type: 'error'; message: string };
