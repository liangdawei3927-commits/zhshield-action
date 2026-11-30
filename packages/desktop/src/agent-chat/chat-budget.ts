/**
 * 讨论的预算与墙钟硬限（纯逻辑）。
 *
 * ## 为什么需要这一层
 *
 * 12 号需求稿规定硬限是**三层**：轮数、预算（token 与费用）、墙钟。
 * 在此之前代码只执行了轮数一层：费用只累加不封顶，墙钟也只有单次
 * 子进程超时，没有「整场讨论最多跑多久」。只靠轮数挡不住重试风暴 ——
 * 一轮里五家各重试两次，10 轮的上限照样能烧掉远超预期的钱。
 *
 * ## 为什么数值放在常量里而不是界面配置
 *
 * 产品稿的数值仍标注「待按实际单价测算」。在测算之前先给一个保守默认值，
 * 集中在这一处，改一个常量就能调；散在调用方会让「哪份才是真的上限」说不清。
 *
 * ## 判定放在轮次边界，不打断进行中的发言
 *
 * 一轮是最小的原子单位：中途掐断会留下半截发言，而半截发言既不能当结论，
 * 也得照付已经产生的 token。所以超限的后果是「本轮跑完后不再开新轮」，
 * 单个进行中的调用仍由既有的单次超时兜底（讨论 180s / 写档 600s），
 * 这让「硬限」的最大超出量有明确上界，而不是无限拖。
 */

/** 单场讨论的两道硬限 */
export interface ChatBudgetLimits {
  /** 费用上限（美元）：按各家返回的 costUsd 累加，含收敛判定 */
  maxCostUsd: number;
  /** 墙钟上限（毫秒）：从用户发出这一句开始算 */
  maxWallClockMs: number;
}

/**
 * 本机默认值（保守，待产品按单价实测后拍板）。
 *
 * - 5 美元：一场 5 家 × 5 轮的辩论通常在 1–3 美元区间；5 美元留出余量，
 *   又不至于一场闲聊烧掉一整天的额度。
 * - 30 分钟：与「讨论单次调用 180s × 10 轮」同量级；超过基本是挂机或厂商卡死，
 *   继续等只会让用户误以为还在工作。
 */
export const DEFAULT_CHAT_BUDGET: ChatBudgetLimits = {
  maxCostUsd: 5,
  maxWallClockMs: 30 * 60_000,
};

export type BudgetBreach = 'budget' | 'wall-clock';

/**
 * 返回已触发的硬限；空数组表示还有余量。
 *
 * 判定用 `>=` 而不是 `>`：上限就是「最多花这么多」，花到正好也应当停。
 */
export function budgetBreaches(
  state: { spentUsd: number; elapsedMs: number },
  limits: ChatBudgetLimits = DEFAULT_CHAT_BUDGET,
): BudgetBreach[] {
  const out: BudgetBreach[] = [];
  if (state.spentUsd >= limits.maxCostUsd) out.push('budget');
  if (state.elapsedMs >= limits.maxWallClockMs) out.push('wall-clock');
  return out;
}

/** 给用户看的一句话：为什么停、为什么连收束轮都没有。 */
export function budgetNote(
  breaches: readonly BudgetBreach[],
  limits: ChatBudgetLimits = DEFAULT_CHAT_BUDGET,
): string {
  const parts: string[] = [];
  if (breaches.includes('budget')) parts.push(`费用已达上限 $${limits.maxCostUsd}`);
  if (breaches.includes('wall-clock')) {
    parts.push(`运行时长已达 ${Math.round(limits.maxWallClockMs / 60_000)} 分钟`);
  }
  return `已触发硬限（${parts.join('、')}）：不再开新轮，也不补收束轮。请新开话题继续。`;
}
