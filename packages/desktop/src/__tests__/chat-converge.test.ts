/**
 * 收敛判定的纯逻辑：提示词口径、判定解析、停止规则。
 *
 * 判定者本身是外部模型（chat-judge.ts），不可能在单测里跑，
 * 所以这里锁的是**我们能确定的部分**：让它怎么答、答成各种样子怎么解析、
 * 以及「连续两轮无新增」这个停止条件。
 */
import { describe, expect, it } from 'vitest';
import {
  buildJudgePrompt,
  judgeableStatements,
  needsConvergenceJudge,
  parseJudgeVerdict,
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

  it('只有辩论与反驳需要判定：交流一轮即止', () => {
    expect(needsConvergenceJudge('debate')).toBe(true);
    expect(needsConvergenceJudge('rebut')).toBe(true);
    expect(needsConvergenceJudge('exchange')).toBe(false);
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
