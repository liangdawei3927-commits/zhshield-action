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
  | {
      /**
       * 本轮改动已记账，界面据此显示「撤销本轮」入口。
       *
       * 只讨论档、没动文件的轮次、以及账本落库失败时**不发**这条 ——
       * 界面缺省就是「没有可撤销的改动」，比挂一个点不动的按钮诚实。
       */
      type: 'write-ledger';
      /** 账本轮次 id，撤销时按它取明细 */
      roundId: string;
      /** 本轮改了哪些文件（供界面直接列出，不必再查库） */
      files: Array<{ path: string; changeKind: 'created' | 'modified' | 'deleted' }>;
      /** 整轮不可撤销的原因（不是 git 仓库 / 脏文件过多 / 备份写失败） */
      unavailableReason?: string;
    }
  | { type: 'error'; message: string };
