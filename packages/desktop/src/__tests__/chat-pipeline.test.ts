/**
 * 流水线的验收结论解析与结束判定（纯逻辑用例）。
 *
 * 这里锁的是「何时停」这件事：把没验完的判成通过，用户拿到的是一份没人
 * 看过的改动；把通过的判成未通过，任务会多跑一步并继续烧钱。两边都错，
 * 所以只看结构化标记，不猜自然语言。
 */
import { describe, expect, it } from 'vitest';
import { parseVerdict, pipelineProgressNote, pipelineStopAfter } from '../agent-chat/chat-pipeline';

describe('验收结论解析', () => {
  it('PASS / FAIL 都能解析，FAIL 带上一句话理由', () => {
    expect(parseVerdict('验完了\nVERDICT: PASS').kind).toBe('pass');
    const fail = parseVerdict('VERDICT: FAIL 缺少边界测试');
    expect(fail.kind).toBe('fail');
    expect(fail.reason).toContain('边界测试');
  });

  it('全角冒号与 Markdown 包裹也认（模型常这么写）', () => {
    expect(parseVerdict('`VERDICT：PASS`').kind).toBe('pass');
    expect(parseVerdict('**VERDICT: PASS**').kind).toBe('pass');
  });

  it('取最后一条：先写初步结论再改口，以最终结论为准', () => {
    expect(parseVerdict('VERDICT: FAIL 先记着\n复核后\nVERDICT: PASS').kind).toBe('pass');
  });

  it('没有标记 = unknown，不当通过', () => {
    expect(parseVerdict('看起来没问题，可以上线了').kind).toBe('unknown');
  });
});

describe('流水线的结束判定', () => {
  it('验收通过即停：通过之后没有理由再跑一步', () => {
    const stop = pipelineStopAfter({ kind: 'pass' }, 2, 10);
    expect(stop.stop).toBe(true);
    expect(stop.reason).toContain('验收通过');
  });

  it('没通过且步数还有余额：继续', () => {
    expect(pipelineStopAfter({ kind: 'fail' }, 2, 10).stop).toBe(false);
    expect(pipelineStopAfter({ kind: 'unknown' }, 2, 10).stop).toBe(false);
  });

  it('步数用尽必须停（防执行者与审查者来回打转）', () => {
    const stop = pipelineStopAfter({ kind: 'fail' }, 10, 10);
    expect(stop.stop).toBe(true);
    expect(stop.reason).toContain('10 步');
  });

  it('进度说明写清「为什么还要再跑」', () => {
    expect(pipelineProgressNote({ kind: 'fail', reason: '少了用例' })).toContain('少了用例');
    expect(pipelineProgressNote({ kind: 'unknown' })).toContain('按未通过处理');
  });
});
