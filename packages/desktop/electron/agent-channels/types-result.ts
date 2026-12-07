/**
 * 一次工具调用的**结果**（27 号稿 §4.1）。
 *
 * ## 为什么从 `types.ts` 拆出来
 *
 * `types.ts` 已经越过 400 行代码门禁（chanel 契约、运行样板、探测共用一份
 * 文件是历史包袱）。结果类型只被三处引用：通道入参、通道工厂、事件推送；
 * 单独成文件后入口仍然从 `types.ts` 重导出，调用方无需改动。
 *
 * ## 为什么状态是三态而不是布尔
 *
 * `unknown` 专门留给「通道不回报成败」（Codex 的 file_change、只给了开始态
 * 的 Read/Grep）。把它记成成功，界面上就是一个假的绿点 —— 本仓反复拒绝的
 * 「假绿」。界面对 unknown 画中性灰点，读的人一眼知道「这条没有结论」。
 */
import type { ToolOutcomeFields } from '../../src/agent-chat/chat-contract';

export interface ToolCallResult extends ToolOutcomeFields {
  stepId: string;
  /** unknown = 通道不回报成败，界面画中性灰点，不猜 */
  status: 'ok' | 'fail' | 'unknown';
}
