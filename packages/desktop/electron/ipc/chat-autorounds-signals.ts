/**
 * 自动续跑的信号读取与收敛判定（从 `chat-autorounds.ts` 拆出）。
 *
 * 这些函数只做「读一轮的发言 → 给出信号/结论」，不参与开轮、收束与状态推进；
 * 单独成文件是为了让编排文件回到 400 行代码阈值以内。
 */
import type { AutoDiscussionOpts } from './chat-autorounds';
import { lastStatementOf } from '../../src/agent-chat/chat-handoff';
import {
  needsConvergenceJudge,
  repeatedAgainst,
  statementsOf,
} from '../../src/agent-chat/chat-converge';
import { parseVerdict, type VerdictSignal } from '../../src/agent-chat/chat-pipeline';
import { parseTaskSignal, type TaskSignal } from '../../src/agent-chat/chat-task';
import { runVerdict } from './chat-judge';
import type { RoundSummary } from './chat-round';
import { recordRoundOutcomeFromMarks } from './chat-round-summary';

/**
 * 执行档：读执行者自报的 `TASK: DONE / CONTINUE`。
 *
 * 解析不出来按「未完成」：宁可多跑一轮，也不能把一个改了半截的任务
 * 当成已完成收工（见 chat-task.ts 的取舍说明）。
 */
export function taskOf(summary: RoundSummary): TaskSignal {
  return parseTaskSignal(lastStatementOf(summary.messages));
}

/** 流水线的验收结论；其他档不做这件事（它们的结束条件与验收无关） */
export function verdictOf(opts: AutoDiscussionOpts, summary: RoundSummary): VerdictSignal {
  return opts.mode === 'pipeline'
    ? parseVerdict(lastStatementOf(summary.messages))
    : { kind: 'unknown' };
}

/** 把这一轮的自报结论落进摘要卡（细节与取舍见 `chat-round-summary.ts`） */
export function recordOutcomeOf(
  opts: AutoDiscussionOpts,
  summary: RoundSummary,
  extraCostUsd: number,
): void {
  recordRoundOutcomeFromMarks({
    db: opts.db,
    roundId: summary.roundId,
    mode: opts.mode,
    lastStatement: lastStatementOf(summary.messages),
    aborted: opts.signal.aborted,
    extraCostUsd,
  });
}

/**
 * 本轮是否「无新增论据」+ 给用户看的一句话说明。
 *
 * 判定不出来一律当有新增（见文件头最后一段）。说明走 `round-phase` 的
 * `note` 而不是 `error`：判定结论是过程信息，不是故障，红色错误条会让用户
 * 以为出了问题。它也是「为什么提前停了」的唯一解释来源，必须能看到。
 */
export async function checkConvergence(
  opts: AutoDiscussionOpts,
  round: number,
  summary: RoundSummary,
  prior?: RoundSummary,
): Promise<{ noNew: boolean; note?: string; costUsd: number }> {
  if (!needsConvergenceJudge(opts.mode)) {
    return { noNew: false, costUsd: 0 };
  }
  // needsConvergenceJudge 只接受 string，这里再显式收窄一次，避免 as 断言
  if (opts.mode !== 'exchange' && opts.mode !== 'debate' && opts.mode !== 'rebut') {
    return { noNew: false, costUsd: 0 };
  }
  const verdict = await runVerdict({
    db: opts.db,
    sessionId: opts.sessionId,
    mode: opts.mode,
    messages: summary.messages,
    speakerProviders: opts.speakers.map((s) => s.provider),
    projectPath: opts.projectPath,
    signal: opts.signal,
  });
  if (verdict === null) {
    // C4 规则降级：没有中立判定者时，只有「本轮每条发言都几乎逐字重复上一轮」
    // 才算无新增。默认关闭（见 AutoDiscussionOpts.ruleConvergence），
    // 避免把旧行为「判不出来就跑满硬顶」悄悄改掉。
    if (opts.ruleConvergence === true && prior) {
      const rule = repeatedAgainst(statementsOf(summary.messages), statementsOf(prior.messages));
      if (rule.repeated) {
        return {
          noNew: true,
          costUsd: 0,
          note: `本轮未做收敛判定：没有可用的中立模型；${rule.reason}，按重复度规则收束`,
        };
      }
    }
    return {
      noNew: false,
      costUsd: 0,
      note: '本轮未做收敛判定：没有可用的中立模型，将与硬顶一起兜底',
    };
  }
  return {
    noNew: !verdict.hasNewEvidence,
    // 判定确实花了钱；预算硬限必须把它算进去，否则每轮都判定的会话会低估成本
    costUsd: verdict.costUsd ?? 0,
    note: verdict.hasNewEvidence
      ? `本轮有新增：${verdict.reason}`
      : `本轮无新增：${verdict.reason}`,
  };
}
