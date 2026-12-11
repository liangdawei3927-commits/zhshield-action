/**
 * 结构化信号解析（discussion-parse）单测。
 *
 * 覆盖：CLAIM / ATTACK(带 target) / ATTACK(缺 target) / ECHO / 一条发言两信号 /
 * 无标记 / 全局正则复用。重点是「缺 target 的攻击不计为真攻击」和「畸形不抛错」。
 */
import { describe, expect, it } from 'vitest';
import { parseSignals } from '../agent-chat/discussion-parse';

describe('parseSignals', () => {
  it('解析一条 CLAIM', () => {
    const s = parseSignals('我的结论是加缓存更快。[[CLAIM]] 加一层只读缓存能降延迟', 'm1');
    expect(s).toHaveLength(1);
    expect(s[0]?.kind).toBe('claim');
    expect(s[0]?.messageId).toBe('m1');
    expect(s[0]?.text).toContain('只读缓存');
  });

  it('解析一条带 target 的 ATTACK', () => {
    const s = parseSignals('反驳一下。[[ATTACK target=m1]] 缓存会引入一致性窗口，数据会脏', 'm2');
    expect(s[0]?.kind).toBe('attack');
    expect(s[0]?.targetMessageId).toBe('m1');
    expect(s[0]?.text).toContain('一致性窗口');
  });

  it('ATTACK 缺 target：targetMessageId 缺省（不计为有效攻击）', () => {
    const s = parseSignals('[[ATTACK]] 我说不清针对哪条', 'm3');
    expect(s[0]?.kind).toBe('attack');
    expect(s[0]?.targetMessageId).toBeUndefined();
  });

  it('解析一条 ECHO', () => {
    const s = parseSignals('同意楼上。[[ECHO]] 附随 m1', 'm4');
    expect(s).toHaveLength(1);
    expect(s[0]?.kind).toBe('echo');
    expect(s[0]?.text).toContain('附随');
  });

  it('一条发言里既 CLAIM 又 ATTACK：分别解析成两条', () => {
    const s = parseSignals('[[CLAIM]] 方案A可行 [[ATTACK target=m1]] 但方案A有漏洞', 'm5');
    expect(s.map((x) => x.kind)).toEqual(['claim', 'attack']);
  });

  it('没有任何标记：返回空数组（不抛错）', () => {
    expect(parseSignals('一段普通的话，没有标记', 'm6')).toHaveLength(0);
  });

  it('连续两次调用都正常（确认全局正则 lastIndex 已重置）', () => {
    expect(parseSignals('[[CLAIM]] a', 'x')).toHaveLength(1);
    expect(parseSignals('[[CLAIM]] b', 'y')).toHaveLength(1);
  });
});
