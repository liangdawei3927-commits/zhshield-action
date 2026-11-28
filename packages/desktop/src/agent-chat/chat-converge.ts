/**
 * 收敛判定（纯逻辑部分）：提示词、判定结果解析、停止规则。
 *
 * ## 为什么要一个不参辩的判定者
 *
 * 让参辩模型自己说「我这边已经收敛了」，它会找到新的分歧 —— 不是恶意，
 * 而是它在群里的角色就是「把问题讲清楚」，讲完等于承认没事可做。
 * 所以判定必须由一个**没有立场**的模型来做，且它只看结构，不参与论证。
 *
 * ## 为什么先做确定性结构检查，再交给判定模型
 *
 * 三要素（点名主张 / 失效机制 / 可复现触发）是可以用规则查的，
 * 能规则查的部分不交给模型猜。结构都不满足的轮次直接判「无新增」，
 * 判定模型只看那些「结构上像达标」的发言是否真的带来了新信息。
 *
 * ## 为什么本轮判定要读「上一轮判定」
 *
 * 停止条件是**连续两轮无新增**，单轮无新增可能只是某家没说完。
 * 把「连续」这个状态放在调用方（`chat-autorounds`）里维护，
 * 本模块只输出单轮结论，避免状态藏进纯函数里。
 */
import type { ChatMessage } from './chat-core';

/** 判定者给出的单轮结论 */
export interface ConvergenceVerdict {
  /** 本轮是否带来了新的达标论据 */
  hasNewEvidence: boolean;
  /** 一句话理由（显示在界面上，用户能推翻判定） */
  reason: string;
}

/**
 * 判定者提示词。
 *
 * 要求它只回一行 `VERDICT: NEW <理由>` 或 `VERDICT: NONE <理由>`：
 * 无新依赖的约束下（仓库规则：不引新 npm 包），解析只能靠正则，
 * 让模型自由发挥会导致判定时灵时不灵 —— 那比不判定更糟。
 */
export function buildJudgePrompt(opts: {
  mode: 'debate' | 'rebut';
  /** 本轮各家发言的正文（已剔除失败占位） */
  statements: readonly string[];
}): string {
  const rule =
    opts.mode === 'debate'
      ? '判断这些发言里是否出现了**新的**达标漏洞：点名了具体主张、说清了失效机制、给了反例/数据/可复现场景。'
      : '判断这些发言里是否出现了**新的**证伪路径：指明了用什么数据或场景能推翻某条主张、且该路径可复现。';
  return [
    '你是一场多模型讨论的中立判定员，不参与论证，也不表态支持任何一方。',
    rule,
    '重复上一轮已说过的内容、只换措辞、只表达态度，一律算「无新增」。',
    '只输出一行，格式严格如下（不要任何其它文字）：',
    'VERDICT: NEW <一句话理由>',
    '或',
    'VERDICT: NONE <一句话理由>',
    '',
    '本轮发言：',
    ...opts.statements.map((t, i) => `[${i + 1}] ${t}`),
  ].join('\n');
}

/**
 * 解析判定者的回复。
 *
 * 解析失败一律判 `hasNewEvidence: true`：代价是多跑几轮到硬顶，
 * 而反过来（失败当无新增）会被算进「连续两轮无新增」，提前掐断一场
 * 还在收敛的辩论 —— 那正是这个功能要防的事。判不出来就不替用户做决定。
 */
export function parseJudgeVerdict(text: string): ConvergenceVerdict {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^VERDICT:\s*(NEW|NONE)\b/i.test(l));
  if (!line) {
    return { hasNewEvidence: true, reason: '判定结果格式不可解析，按有新增处理' };
  }
  const hasNewEvidence = /^VERDICT:\s*NEW\b/i.test(line);
  const reason = line.replace(/^VERDICT:\s*(NEW|NONE)\s*/i, '').trim();
  return { hasNewEvidence, reason: reason === '' ? (hasNewEvidence ? '有新增' : '无新增') : reason };
}

/** 参与本轮判定的发言：剔掉失败占位，它们不是论据 */
export function judgeableStatements(
  messages: readonly { content: string; failed: boolean }[],
): string[] {
  return messages.filter((m) => !m.failed && m.content.trim() !== '').map((m) => m.content);
}

/**
 * 连续两轮无新增即收（需求稿第二节「提前收束」）。
 *
 * 单轮无新增不算：第 4 轮某家可能只是话短，第 5 轮又提出新漏洞是常态。
 */
export function shouldStopByConvergence(consecutiveNoNew: number): boolean {
  return consecutiveNoNew >= 2;
}

/** 判定者只在这种模式下才有意义：交流一轮即止，不需要它 */
export function needsConvergenceJudge(mode: string | undefined): boolean {
  return mode === 'debate' || mode === 'rebut';
}

/** 从本轮结果里取可判定的发言正文（便于调用方少写一层 map） */
export function statementsOf(messages: readonly ChatMessage[]): string[] {
  return judgeableStatements(messages);
}
