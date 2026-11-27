/**
 * 真人 + AI 协作的「修复提议」流程（collaboration.ts）。
 *
 * 纯逻辑，不 import `vscode`，可单测。
 *
 * ## 为什么需要这一层
 *
 * 直接把问题丢给 AI、让它改完就算完成，用户面对的是「AI 说改好了」——
 * 这和桌面端之前那个「历史记录 +0/-1」的骗人数字本质上是同一个问题：
 * **没有一个可信的判据说明改完到底好没好。**
 *
 * 这里的流程是：
 *   1. 扫描出问题（propose）
 *   2. 人逐条挑选要修哪些、跳过哪些（用户始终是决策者）
 *   3. AI 只对被选中的条目动手
 *   4. 用 `verifyAcceptance`（按文件+规则计数，不受行号位移影响）判定真实结果
 *
 * 第 4 步是关键：AI「声称修好」不作数，只有指纹比对才算数。
 */

import type { ZhIssue } from './diagnostics';

/** 一条待协作处理的问题：原始问题 + 人的决策 + 验收结论 */
export interface CollaborationItem {
  issue: ZhIssue;
  /** 人的决策：待定 / 接受修复 / 明确跳过 */
  decision: 'pending' | 'accept' | 'skip';
  /** 验收结论，未验证时为 'unverified' */
  verdict: 'unverified' | 'fixed' | 'persisting' | 'regressed';
  /** 跳过时人填的理由（可选，但强烈建议 —— 便于日后回看为什么没修） */
  skipReason?: string;
}

export interface CollaborationSession {
  createdAt: string;
  items: CollaborationItem[];
}

/** 从扫描结果建立协作会话。全部条目初始为 pending。 */
export function createSession(issues: readonly ZhIssue[], now = new Date()): CollaborationSession {
  return {
    createdAt: now.toISOString(),
    items: issues.map((issue) => ({
      issue,
      decision: 'pending',
      verdict: 'unverified',
    })),
  };
}

/**
 * 批量设置决策。
 *
 * 按 fingerprint 匹配而非数组下标：调用方可能从排序后的列表传来，
 * 下标会错位并把决策落到错误的问题上 —— 那会让人以为「我跳过了 A」，
 * 实际上跳过了 B。
 */
export function setDecisions(
  session: CollaborationSession,
  fingerprints: readonly string[],
  decision: CollaborationItem['decision'],
  skipReason?: string,
): CollaborationSession {
  const target = new Set(fingerprints);
  return {
    ...session,
    items: session.items.map((item) =>
      target.has(item.issue.fingerprint)
        ? { ...item, decision, ...(skipReason ? { skipReason } : {}) }
        : item,
    ),
  };
}

/** 仅接受和跳过之外、处于 pending 的条目数（用于提示「还有 N 条没决定」） */
export function countPending(session: CollaborationSession): number {
  return session.items.filter((i) => i.decision === 'pending').length;
}

/** 被接受、准备交给 AI 的条目 */
export function acceptedItems(session: CollaborationSession): CollaborationItem[] {
  return session.items.filter((i) => i.decision === 'accept');
}

/**
 * 生成交给 AI 的任务说明。
 *
 * 只包含**人明确接受**的条目 —— 这是「真人主导」的实质：
 * AI 不自行决定修什么，只执行人批准的范围。
 * 跳过的条目也列出来并说明理由，避免 AI 绕回来偷偷改掉。
 */
export function buildAiTask(session: CollaborationSession, projectPath: string): string {
  const accept = session.items.filter((i) => i.decision === 'accept');
  const skip = session.items.filter((i) => i.decision === 'skip');

  if (accept.length === 0) {
    return '没有任何被接受的修复项。请让用户先在「智汇码盾」面板里选择要修复的问题。';
  }

  const acceptList = accept
    .map((i) => `- ${i.issue.ruleId} @ ${i.issue.file}:${i.issue.line}\n  ${i.issue.message}`)
    .join('\n');

  const skipList =
    skip.length > 0
      ? `\n\n以下条目用户已明确跳过，**请勿修改**：\n${skip
          .map((i) => `- ${i.issue.ruleId} @ ${i.issue.file}:${i.issue.line}${i.skipReason ? `（理由：${i.skipReason}）` : ''}`)
          .join('\n')}`
      : '';

  return (
    `项目：${projectPath}\n` +
    `请只修复下列 ${accept.length} 个问题，不要顺带改其他文件：\n\n${acceptList}${skipList}\n\n` +
    `改完后**必须**运行 \`zhshield accept\`（或在智汇码盾里点「查看修复验收」）确认结果。\n` +
    `注意：判定按「文件 + 规则」计数，只挪行号或重命名函数**不算修复**。`
  );
}

/**
 * 汇总验收结果给人看。
 *
 * 优先级 regressed > persisting > fixed：
 * 「新增了问题」必须压过「修好了一些」，否则一次「修 3 条又引入 3 条」
 * 会被绿色总结盖住，人就会带着新缺陷收工。
 */
/** 计数结果 */
interface VerdictCounts {
  fixed: number;
  persisting: number;
  regressed: number;
  unverified: number;
}

/**
 * 定级：`regressed > persisting > fixed > unverified`。
 *
 * 原先写成嵌套三元，四层缩进里读者要自己倒推优先级；改成分支后
 * 每一档都写明了「前面都不成立才轮到我」。
 */
function verdictLevel(c: VerdictCounts): 'regressed' | 'persisting' | 'fixed' | 'clean' | 'unverified' {
  if (c.regressed > 0) return 'regressed';
  if (c.persisting > 0) return 'persisting';
  if (c.fixed + c.persisting + c.regressed > 0) return 'fixed';
  return 'unverified';
}

/** 判定值 → 计数桶。用表驱动而不是 if/else 链，计数逻辑本身就没有分支 */
const VERDICT_BUCKET: Record<string, keyof VerdictCounts> = {
  fixed: 'fixed',
  persisting: 'persisting',
  regressed: 'regressed',
};

export function summarizeVerdict(session: CollaborationSession): VerdictCounts & {
  level: 'regressed' | 'persisting' | 'fixed' | 'clean' | 'unverified';
} {
  const counts: VerdictCounts = { fixed: 0, persisting: 0, regressed: 0, unverified: 0 };
  for (const i of session.items) {
    // 没有判定（还没验收）的条目落到 unverified，其余按表归桶
    const bucket = VERDICT_BUCKET[i.verdict] ?? 'unverified';
    counts[bucket]++;
  }
  return { ...counts, level: verdictLevel(counts) };
}
