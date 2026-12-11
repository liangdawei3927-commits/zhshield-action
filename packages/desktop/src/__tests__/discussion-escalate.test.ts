/**
 * 「实际按哪档跑」推演（discussion-escalate）单测。
 *
 * 覆盖：快速同步不自行升 / 辩论遇定向攻击或高风险才升 / 无定向攻击不升 /
 * 只向前（已升过保持）/ 严格证伪保持 / 执行/流水线原样穿透 / ECHO 不触发升级。
 */
import { describe, expect, it } from 'vitest';
import { effectiveMode, escalationForRound } from '../agent-chat/discussion-escalate';
import type { DiscussionSignal } from '../agent-chat/discussion-contract';

function attack(target?: string): DiscussionSignal {
  return target
    ? { kind: 'attack', messageId: 'a', text: 'x', targetMessageId: target }
    : { kind: 'attack', messageId: 'a', text: 'x' };
}

describe('effectiveMode', () => {
  it('快速同步：系统不得自行升级', () => {
    const r = effectiveMode({
      selector: 'exchange',
      signals: [attack('m1')],
      highRisk: true,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('exchange');
    expect(r.escalatedOnce).toBe(false);
  });

  it('互相校验 + 有定向攻击 → 升严格证伪', () => {
    const r = effectiveMode({
      selector: 'debate',
      signals: [attack('m1')],
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('rebut');
    expect(r.escalatedOnce).toBe(true);
  });

  it('互相校验 + 高风险 → 升严格证伪', () => {
    const r = effectiveMode({
      selector: 'debate',
      signals: [],
      highRisk: true,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('rebut');
    expect(r.escalatedOnce).toBe(true);
  });

  it('互相校验 + 攻击无 target + 非高风险 → 保持辩论', () => {
    const r = effectiveMode({
      selector: 'debate',
      signals: [attack()],
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('debate');
    expect(r.escalatedOnce).toBe(false);
  });

  it('互相校验 + 无信号无风险 → 保持辩论', () => {
    const r = effectiveMode({
      selector: 'debate',
      signals: [],
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('debate');
    expect(r.escalatedOnce).toBe(false);
  });

  it('只向前：已升过则保持严格证伪（即使本轮没人抬杠）', () => {
    const r = effectiveMode({
      selector: 'debate',
      signals: [],
      highRisk: false,
      escalatedOnce: true,
    });
    expect(r.mode).toBe('rebut');
    expect(r.escalatedOnce).toBe(true);
  });

  it('严格证伪：保持', () => {
    const r = effectiveMode({
      selector: 'rebut',
      signals: [],
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('rebut');
  });

  it('流水线：原样返回，不参与升严', () => {
    const r = effectiveMode({
      selector: 'pipeline',
      signals: [],
      highRisk: true,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('pipeline');
  });

  it('ECHO 不算攻击，不触发升级', () => {
    const echo: DiscussionSignal = { kind: 'echo', messageId: 'e', text: '同意' };
    const r = effectiveMode({
      selector: 'debate',
      signals: [echo],
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('debate');
  });
});

describe('escalationForRound（运行时决策核）', () => {
  it('交流档 + 有定向攻击 → 不升级（系统不自行升）', () => {
    const r = escalationForRound({
      texts: ['[[ATTACK target=m1]] 这里有漏洞'],
      baseMode: 'exchange',
      highRisk: true,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('exchange');
    expect(r.escalatedOnce).toBe(false);
  });

  it('辩论档 + 本轮真有一条定向攻击 → 升严格证伪', () => {
    const r = escalationForRound({
      texts: ['[[CLAIM]] x', '[[ATTACK target=m1]] 一致性会脏'],
      baseMode: 'debate',
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('rebut');
    expect(r.escalatedOnce).toBe(true);
  });

  it('辩论档 + 只有普通发言（无定向攻击）→ 保持辩论', () => {
    const r = escalationForRound({
      texts: ['[[CLAIM]] 加缓存', '我补充一点'],
      baseMode: 'debate',
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('debate');
    expect(r.escalatedOnce).toBe(false);
  });

  it('辩论档 + 高风险 → 升严格证伪', () => {
    const r = escalationForRound({
      texts: ['[[CLAIM]] 删表再迁移'],
      baseMode: 'debate',
      highRisk: true,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('rebut');
    expect(r.escalatedOnce).toBe(true);
  });

  it('已升过则保持（即便本轮没人抬杠）', () => {
    const r = escalationForRound({
      texts: ['[[CLAIM]] 随便说点'],
      baseMode: 'debate',
      highRisk: false,
      escalatedOnce: true,
    });
    expect(r.mode).toBe('rebut');
    expect(r.escalatedOnce).toBe(true);
  });

  it('缺 target 的攻击不计（不算真攻击）→ 保持辩论', () => {
    const r = escalationForRound({
      texts: ['[[ATTACK]] 我说不清针对谁'],
      baseMode: 'debate',
      highRisk: false,
      escalatedOnce: false,
    });
    expect(r.mode).toBe('debate');
    expect(r.escalatedOnce).toBe(false);
  });
});
