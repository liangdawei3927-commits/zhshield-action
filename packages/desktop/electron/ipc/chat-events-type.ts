/**
 * 群聊事件类型（主进程 → 渲染进程）。
 *
 * 与 `src/agent-chat/chat-contract.ts` 的 ChatEventPayload 是同一批事件的两端：
 * 主进程发（本文件，字段严格），渲染进程收（那边字段可选，因为 IPC 是 any）。
 * 分开放是因为主进程不该 import 渲染层模块。
 *
 * 每条 agent 事件都带 provider / providerLabel：跨厂商群聊里
 * 「这条是谁说的」是首要信息，界面要据此配色与分区显示。
 *
 * 形状相同的载荷一律从 `chat-contract.ts` 派生，不在这里重写：
 * 重写会被门禁判成 duplicated-code，而「改一端忘另一端」的缺陷
 * 在 IPC 边界（any）上编译器抓不到。
 */
import type { ChatEventPayload, WriteLedgerFile } from '../../src/agent-chat/chat-contract';
import type { ChatSessionMode } from '../../src/agent-chat/chat-session-mode';
import type { ChatPermission } from '../../src/agent-chat/chat-core';
import type { ProfileProposal } from '../../src/agent-chat/chat-profile';
import type { OrderProposal as StaffOrderProposal } from '../../src/agent-chat/chat-order';

export interface AgentEventBase {
  agentKey: string;
  name: string;
  /** 厂商通道 id：claude / codex / gemini */
  provider: string;
  /** 厂商展示名 */
  providerLabel: string;
}

/** 一次工具调用的五类归一化：界面只按这五类打标签与配色 */
export type ToolProgressKind = 'read' | 'edit' | 'run' | 'search' | 'other';

/**
 * 工具开始态的可选字段：直接从契约 `Pick`，不在这里重抄一遍。
 *
 * 重抄会被门禁判为跨文件重复；更实际的风险是「主进程加了字段、渲染层
 * 的 payload 没加」—— IPC 边界是 any，编译器抓不到这种漂移。
 */
type ToolProgressPayload = Pick<
  ChatEventPayload,
  | 'kind'
  | 'detail'
  | 'raw'
  | 'stepId'
  | 'startedAt'
  | 'round'
  | 'addedLines'
  | 'removedLines'
  | 'diffExcerpt'
  | 'fileCount'
>;

/** 结果态：stepId / status 必填，其余从契约派生（同上） */
type ToolResultPayload = Required<Pick<ChatEventPayload, 'stepId' | 'status'>> &
  Pick<
    ChatEventPayload,
    | 'exitCode'
    | 'durationMs'
    | 'addedLines'
    | 'removedLines'
    | 'outputTail'
    | 'diffExcerpt'
    | 'round'
  >;

/** 已绑定会话的事件：这是真正上线的那一份形状 */
export type ScopedChatEvent = ChatEvent & { sessionId: string };

/**
 * 给事件打上所属会话。
 *
 * 主进程按窗口推事件，用户切群后后台那一轮仍在跑；渲染层靠这个字段
 * 判断「该不该写进当前打开的会话」。缺了它，参谋视图里会出现技术部
 * 正在说的话（2026-12-05 报障）。
 */
export function withSessionId(event: ChatEvent, sessionId: string): ScopedChatEvent {
  return { ...event, sessionId };
}

export type ChatEvent =
  | ({ type: 'agent-start' } & AgentEventBase)
  | ({
      /**
       * 一条工具调用进度：读哪个文件、改哪个文件、跑了什么命令。
       *
       * 执行档的核心可见性就在这里 —— 用户要能看着它一路做下去，
       * 而不是等十分钟后拿到一段「我改完了」。
       */
      type: 'tool-progress';
    } & ToolProgressPayload & AgentEventBase)
  | ({
      /**
       * 一次工具调用的结果：与 `tool-progress` 按 `stepId` 配对。
       *
       * 没有这条事件，界面只有「开始」态 —— 用户知道它动了哪个文件，
       * 但不知道改成了什么、输出什么、成没成。状态缺省按 unknown 显示，
       * 通道不回报成败时绝不猜成「成功」。
       */
      type: 'tool-result';
    } & ToolResultPayload & AgentEventBase)
  | ({
      /**
       * 待办清单快照：执行者自己维护的 todo 列表。
       *
       * 全量覆盖，不是追加 —— 执行者每次重写整份清单（Claude 的 TodoWrite
       * 就是这么工作的）。界面必须按「替换」处理，否则删掉的条目会留在
       * 界面上变成勾不掉的僵尸待办。
       */
      type: 'todo-list';
      todos: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>;
    } & AgentEventBase)
  | ({ type: 'agent-delta'; text: string } & AgentEventBase)
  | ({
      type: 'agent-done';
      text: string;
      /**
       * 这条回复在库里的行 id（`chat_message.id`）。
       *
       * 渲染层的气泡必须用它，而不是自造的 `live_*` 临时 id：用户撤回
       * 自己那一轮时，主进程回传的 `deletedIds` 是库里的真实 id，临时 id
       * 永远对不上 —— 表现是「用户的话删了，Agent 的回复还留在屏上」
       * （2026-12-06 截图现场）。
       */
      messageId: string;
      costUsd: number;
      /** token 数：Codex 只给这个，不给美元 */
      tokens?: number;
      failed: boolean;
      error?: string;
    } & AgentEventBase)
  | {
      /**
       * 一轮开始：界面据此显示「第 N/10 轮」与阶段。
       *
       * 自动续跑时用户没有输入，如果界面只有流的文字而看不出「还在自己跑」，
       * 会以为系统卡住或在偷跑。这条事件是自动续跑的可见性凭据。
       */
      type: 'round-phase';
      /** 本轮序号（第几条完成轮，1 起） */
      round: number;
      /** 正常 / 超出本档建议轮次 / 收束轮 */
      phase: 'normal' | 'overdue' | 'closing';
      /** 当前模式（交流 / 辩论 / 反驳 / 流水线） */
      mode: 'exchange' | 'debate' | 'rebut' | 'pipeline';
      /**
       * 本轮的附加说明（收敛判定结论 / 没有中立模型可判定）。
       *
       * 走这里而不是 `error`：判定结论是**过程信息**，不是故障。
       * 用红色错误条显示「本轮无新增」，用户会以为出问题了。
       */
      note?: string;
    }
  | {
      type: 'round-done';
      /** 本轮美元花费（只有 Claude 提供，其余记为 0） */
      totalCostUsd: number;
      /** 本轮总 token（各家能报的都算上） */
      totalTokens: number;
      /** 写档的范围核对告警；无越界 / 规划档时为 undefined */
      warning?: string;
    }
  | {
      /**
       * 一场自动讨论开始 / 结束：**整场**一对，不是每轮一对。
       *
       * `round-done` 每轮都发，不能拿它当「整场结束」：自动续跑在轮次之间
       * 几乎没有间隙，界面若在每个轮次收尾就清掉运行态，暂停 / 收束按钮会在
       * 续跑的整段时间里消失（2026-12-07 现场：50+ 步时用户找不到停止入口）。
       * 开始侧同样必要：确认交接等不由 `dispatchSend` 发起的轮次，
       * 渲染层没有别的地方能把运行态置回 true。
       */
      type: 'run-start';
    }
  | { type: 'run-end' }
  | {
      /**
       * 本轮改动已记账，界面据此显示「撤销本轮」入口。
       *
       * 规划档、没动文件的轮次、以及账本落库失败时**不发**这条 ——
       * 界面缺省就是「没有可撤销的改动」，比挂一个点不动的按钮诚实。
       */
      type: 'write-ledger';
      /** 账本轮次 id，撤销时按它取明细 */
      roundId: string;
      /** 本轮改了哪些文件（供界面直接列出，不必再查库） */
      files: WriteLedgerFile[];
      /** 整轮不可撤销的原因（不是 git 仓库 / 脏文件过多 / 备份写失败） */
      unavailableReason?: string;
      /**
       * 轮前没进备份的文件（软链 / 目录 / 特殊文件 / 单条 IO 失败）。
       *
       * 与 `unavailableReason` 分开：这些文件退不回去，但同一轮其余文件照常能退。
       */
      skippedFiles?: Array<{ path: string; reason: string }>;
    }
  | {
      /**
       * 合法交接：本轮已停下，等用户确认是否唤醒目标。
       *
       * 与 `error` 分开：交接不是故障，是分工的正常节点；
       * 用错误条显示会让用户以为出了问题，从而错过确认按钮。
       */
      type: 'handoff-proposed';
      proposal: {
        fromKey: string;
        fromName: string;
        targetKey: string;
        targetName: string;
        reason: string;
        next: string;
        requiresConfirm: boolean;
      };
    }
  | {
      /**
       * 合法档案提案：等用户确认后才写盘。
       *
       * 它不是暂停点：自动续跑不必为它停下，提案只是挂在会话上的一条待办。
       */
      type: 'profile-proposal';
      profileProposal: ProfileProposal;
    }
  | {
      /**
       * 参谋拟令（26 号稿 S3）：一条可带走的执行指令，等用户决定怎么用。
       *
       * 它不是「派发」——主进程不跨群开轮、不给参谋写权限；
       * 界面只提供「复制」与「忽略」，签发权在用户手里。
       */
      type: 'staff-order';
      order: StaffOrderProposal;
    }
  | {
      /**
       * 过程提示：**能力正常降级**，不是故障。
       *
       * 与 `error` 分开是有理由的：错误条是红的，用户看到会去查「是不是没装好」；
       * 而这条要说的往往是「它重开了一条新会话，所以忘了刚才的话」——
       * 那是正常发生的降级，去查安装只会白费力气。
       *
       * 与 `round-phase.note` 也不同：后者的生命周期是一轮，这条属于会话。
       */
      type: 'notice';
      /** 提示级别（目前只有 info；预留以便日后加 warn 而不改协议） */
      level: 'info';
      message: string;
    }
  | {
      /**
       * 自动升级（M1）：辩论档因出现真分歧 / 高风险，后续轮升为严格证伪(rebut)。
       *
       * 被动提示，不是故障；渲染层据此在通知条显示「已自动升级」，
       * 并把输入区的模式胶囊同步到升级后的档位。
       */
      type: 'mode-escalated';
      /** 升级后的模式（当前只会是 rebut） */
      mode: 'rebut';
    }
  | {
      /**
       * 会话模式被主进程自动改变（讨论收敛 → 自动转流水线）。
       *
       * 与 `mode-escalated` 分开：那条是辩论升反驳的「被动提示」，这条是
       * **状态同步** —— 输入区的模式胶囊必须跟着变。不同步的话，顶部徽标
       * 已经写着「流水线」，底部还停在「交流」，用户下一条消息就会带着旧
       * 档位发出去，把自动流水线悄悄降回讨论（2026-12-08 现场）。
       */
      type: 'mode-changed';
      /** 改变后的模式 */
      mode: ChatSessionMode;
      /** 同时抬升的权限档；缺省表示权限不变 */
      permission?: ChatPermission;
    }
  | { type: 'error'; message: string };
