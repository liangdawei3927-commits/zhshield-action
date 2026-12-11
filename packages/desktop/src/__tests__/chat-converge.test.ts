/**
 * 收敛判定的纯逻辑：提示词口径、判定解析、停止规则。
 *
 * 判定者本身是外部模型（chat-judge.ts），不可能在单测里跑，
 * 所以这里锁的是**我们能确定的部分**：让它怎么答、答成各种样子怎么解析、
 * 以及「连续两轮无新增」这个停止条件。
 */
import { describe, expect, it } from 'vitest';
import {
  bigramSimilarity,
  buildJudgePrompt,
  judgeableStatements,
  needsConvergenceJudge,
  parseJudgeVerdict,
  repeatedAgainst,
  RULE_REPEAT_THRESHOLD,
  shouldStopByConvergence,
  statementsOf,
} from '../agent-chat/chat-converge';

describe('判定提示词', () => {
  it('辩论问「新的达标漏洞」，反驳问「新的证伪路径」，两档不能共用一套措辞', () => {
    const debate = buildJudgePrompt({ mode: 'debate', statements: ['A 说：方案有个坑'] });
    expect(debate).toContain('达标漏洞');
    expect(buildJudgePrompt({ mode: 'rebut', statements: ['A'] })).toContain('证伪路径');
  });

  it('把重复、换措辞、只表态明确判成无新增，并限定一行输出格式', () => {
    const p = buildJudgePrompt({ mode: 'debate', statements: ['B'] });
    expect(p).toContain('一律算「无新增」');
    expect(p).toContain('VERDICT: NEW');
    expect(p).toContain('VERDICT: NONE');
  });
});

describe('判定解析', () => {
  it('两行格式都认得，并带回理由', () => {
    expect(parseJudgeVerdict('VERDICT: NEW 给出了新的反例')).toEqual({
      hasNewEvidence: true,
      reason: '给出了新的反例',
    });
    expect(parseJudgeVerdict('VERDICT: NONE 只是换了措辞')).toEqual({
      hasNewEvidence: false,
      reason: '只是换了措辞',
    });
  });

  it('允许前后有噪声行，只取第一行 VERDICT', () => {
    const text = '好的。\nVERDICT: NEW 有新数据\n其余不要\nVERDICT: NONE 矛盾';
    expect(parseJudgeVerdict(text).hasNewEvidence).toBe(true);
  });

  it('格式不可解析时按「有新增」处理：不替用户提前掐断辩论', () => {
    const v = parseJudgeVerdict('我觉得应该有吧');
    expect(v.hasNewEvidence).toBe(true);
    expect(v.reason).toContain('不可解析');
  });
});

describe('停止规则', () => {
  it('连续两轮无新增才停，单轮不算', () => {
    expect(shouldStopByConvergence(0)).toBe(false);
    expect(shouldStopByConvergence(1)).toBe(false);
    expect(shouldStopByConvergence(2)).toBe(true);
    expect(shouldStopByConvergence(3)).toBe(true);
  });

  it('三个讨论档都需要判定：取消轮数上限后交流档也得有收尾信号', () => {
    expect(needsConvergenceJudge('exchange')).toBe(true);
    expect(needsConvergenceJudge('debate')).toBe(true);
    expect(needsConvergenceJudge('rebut')).toBe(true);
    // 非讨论档（执行 / 流水线 / 未指定）不判定：它们有自己的收尾条件
    expect(needsConvergenceJudge('execute')).toBe(false);
    expect(needsConvergenceJudge('pipeline')).toBe(false);
    expect(needsConvergenceJudge(undefined)).toBe(false);
  });
});

describe('可判定发言的过滤', () => {
  it('失败占位与空正文不算论据', () => {
    expect(
      judgeableStatements([
        { content: '有新论据', failed: false },
        { content: '（Codex未给出回应：未登录）', failed: true },
        { content: '   ', failed: false },
      ]),
    ).toEqual(['有新论据']);
  });

  it('ChatMessage 走同一条过滤口径', () => {
    const messages = [
      {
        id: 'a',
        kind: 'agent' as const,
        agentKey: 'claude',
        name: 'Claude',
        content: '主张',
        failed: false,
        createdAt: 1,
        attachments: [],
      },
    ];
    expect(statementsOf(messages)).toEqual(['主张']);
  });
});

describe('规则降级：重复度', () => {
  const base = '这个方案在断网重连时会把旧会话覆盖，导致第二次请求拿到过期状态，必须复现这段。';

  it('几乎逐字的下一轮判为重复', () => {
    const r = repeatedAgainst([base], [base.replace('。', '！')]);
    expect(r.repeated).toBe(true);
    expect(r.minSimilarity).toBeGreaterThanOrEqual(RULE_REPEAT_THRESHOLD);
  });

  it('只要有一条带来新内容，就不算重复', () => {
    const fresh = '另外，日志里出现了 30 秒超时，说明失败点在网关而不是会话覆盖。';
    const r = repeatedAgainst([base, fresh], [base]);
    expect(r.repeated).toBe(false);
  });

  it('没有上一轮可比时不算重复：首轮不能自己收自己', () => {
    expect(repeatedAgainst([base], []).repeated).toBe(false);
  });

  it('短答不靠规则判定，避免把「同意」误判成复述', () => {
    expect(bigramSimilarity('同意', '同意')).toBe(0);
  });
});
