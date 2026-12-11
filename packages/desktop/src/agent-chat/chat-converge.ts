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
  mode: 'exchange' | 'debate' | 'rebut';
  /** 本轮各家发言的正文（已剔除失败占位） */
  statements: readonly string[];
}): string {
  const rule =
    opts.mode === 'exchange'
      ? '判断这些发言里是否仍然存在**会改变结论**的新问题或新分歧；只是复述、附和、换措辞不算。'
      : opts.mode === 'debate'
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

/**
 * 三个讨论档都需要收敛判定。
 *
 * 交流档原先「一轮即止」不需要它；取消轮数上限后，交流也必须有一个
 * 确定性的收尾信号，否则它会一直续到预算或用户点停止。
 */
export function needsConvergenceJudge(mode: string | undefined): boolean {
  return mode === 'exchange' || mode === 'debate' || mode === 'rebut';
}

/** 从本轮结果里取可判定的发言正文（便于调用方少写一层 map） */
export function statementsOf(messages: readonly ChatMessage[]): string[] {
  return judgeableStatements(messages);
}

/**
 * 规则降级的相似度阈值：只收「几乎逐字重复」的轮次。
 *
 * 定得高是刻意的：换措辞、补一句态度都算有新增。规则只在没有中立判定者时
 * 兜底，宁可漏收，不可误停。
 */
export const RULE_REPEAT_THRESHOLD = 0.92;

/**
 * 字符 bigram Jaccard 相似度。
 *
 * 不引入分词依赖：中文按相邻两字切，去掉空白与常见标点。短于 10 个字符的
 * 文本直接返回 0——两句「同意」「继续」看起来一样，但不足以证明没有新增，
 * 交给规则会把正常短答误判成重复。
 */
export function bigramSimilarity(a: string, b: string): number {
  const normalize = (text: string) =>
    text
      .replace(/\s+/g, '')
      .replace(/[，。！？、；：""''（）()【】[\]…—-]/g, '');
  const x = normalize(a);
  const y = normalize(b);
  if (x.length < 10 || y.length < 10) return 0;

  const grams = (text: string): Set<string> => {
    const set = new Set<string>();
    for (let i = 0; i < text.length - 1; i += 1) set.add(text.slice(i, i + 2));
    return set;
  };
  const gx = grams(x);
  const gy = grams(y);
  let intersection = 0;
  for (const gram of gx) {
    if (gy.has(gram)) intersection += 1;
  }
  const union = gx.size + gy.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** 规则降级的单轮结论 */
export interface RepetitionCheck {
  /** 本轮每条发言都能在上一轮找到高度重复的对应句 */
  repeated: boolean;
  /** 最低的一条最佳相似度，供界面解释 */
  minSimilarity: number;
  reason: string;
}

/**
 * 判定者不可用时的降级检查：本轮是否只是上一轮的复述。
 *
 * 要求**每条**发言都重复；只要有一条带来新内容，就按有新增处理。
 * 这是「宁可多跑一轮」的同一条纪律在规则侧的延续。
 */
export function repeatedAgainst(
  current: readonly string[],
  prior: readonly string[],
  threshold = RULE_REPEAT_THRESHOLD,
): RepetitionCheck {
  const cur = current.filter((text) => text.trim() !== '');
  const old = prior.filter((text) => text.trim() !== '');
  if (cur.length === 0 || old.length === 0) {
    return { repeated: false, minSimilarity: 0, reason: '没有可比对的本轮/上一轮发言' };
  }

  let minBest = 1;
  let duplicates = 0;
  for (const text of cur) {
    let best = 0;
    for (const previous of old) {
      best = Math.max(best, bigramSimilarity(text, previous));
    }
    minBest = Math.min(minBest, best);
    if (best >= threshold) duplicates += 1;
  }

  const repeated = duplicates === cur.length;
  return {
    repeated,
    minSimilarity: minBest,
    reason: repeated
      ? `本轮 ${cur.length} 条发言均与上一轮高度重复（最低相似度 ${minBest.toFixed(2)}）`
      : `本轮有 ${cur.length - duplicates} 条发言与上一轮不同（最低相似度 ${minBest.toFixed(2)}）`,
  };
}
