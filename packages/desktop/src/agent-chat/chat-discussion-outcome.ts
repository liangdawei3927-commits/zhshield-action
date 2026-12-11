/**
 * 一场讨论的结论形状（循环层与自动流水线接力共用）。
 *
 * 单独成模块而不是挂在 `chat-autorounds.ts` 里：那份文件已贴着 400 行门禁，
 * 而结论类型与「未收敛」常量是纯数据、不依赖循环内部状态。拆出来既守住
 * 文件行数，也让接力侧不必为了一个类型去 import 整个循环实现。
 */
export interface DiscussionOutcome {
  /** 是否已收敛（连续两轮无新增） */
  concluded: boolean;
  /** 已收敛时收束轮的全部发言拼成的修复方案；未收敛为空串 */
  plan: string;
}

/** 循环因用户停止 / 预算兜底 / 交接待确认而结束，没有结论 */
export const STOPPED_OUTCOME: DiscussionOutcome = { concluded: false, plan: '' };

/** 收敛后的结论：方案原文交给自动流水线当任务 */
export function concludedOutcome(plan: string): DiscussionOutcome {
  return { concluded: true, plan };
}
