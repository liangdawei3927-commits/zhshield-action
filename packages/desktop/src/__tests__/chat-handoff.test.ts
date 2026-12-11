/**
 * 交接（HANDOFF）的解析与校验。
 *
 * 这里锁的是「模型说错了也不能照做」的七项校验：漏掉任何一项，
 * 都意味着一次措辞错误就可能触发带写权限的唤醒。
 */
import { describe, expect, it } from 'vitest';
import {
  HANDOFF_MAX_COUNT,
  HANDOFF_MAX_DEPTH,
  extendChain,
  handoffPromptBlock,
  namedChain,
  parseHandoff,
  validateHandoff,
  type HandoffLink,
} from '../agent-chat/chat-handoff';

describe('HANDOFF 解析', () => {
  it('解析目标 / 原因 / 下一步三段', () => {
    expect(parseHandoff('HANDOFF: Claude | 实现结束，请验收 | 修复 auth.test')).toEqual({
      target: 'Claude',
      reason: '实现结束，请验收',
      next: '修复 auth.test',
    });
  });

  it('后两段可省略', () => {
    expect(parseHandoff('HANDOFF: Claude')).toEqual({ target: 'Claude', reason: '', next: '' });
  });

  it('取最后一条：先复述旧标记、再给结论时以最后的为准', () => {
    const text = 'HANDOFF: Codex\n改完了。\nHANDOFF: Claude | 请验收';
    expect(parseHandoff(text)).toEqual({ target: 'Claude', reason: '请验收', next: '' });
  });

  it('正文中间的 HANDOFF 不算交接，只认行首标记', () => {
    expect(parseHandoff('格式是 `HANDOFF: 目标 | 原因`，你照这个写')).toBeNull();
    expect(parseHandoff('没有任何交接')).toBeNull();
  });

  it('目标为空不构成交接', () => {
    expect(parseHandoff('HANDOFF: | 原因')).toBeNull();
  });

  it('标记大小写不敏感', () => {
    expect(parseHandoff('handoff: Claude')?.target).toBe('Claude');
  });
});

const agent = (key: string, name: string, role: string) => ({ key, name, role });

describe('交接校验：目标与权限', () => {
  const agents = [
    agent('claude', 'Claude', 'reviewer'),
    agent('codex', 'Codex', 'executor'),
    agent('gemini', 'Gemini', 'advisor'),
  ];
  const from = agent('codex', 'Codex', 'executor');

  it('目标存在且只读：允许，不需要人确认', () => {
    const d = validateHandoff({
      handoff: { target: 'Claude', reason: '', next: '' },
      from,
      agents,
      chain: [],
    });
    expect(d.ok).toBe(true);
    if (d.ok) expect(d.requiresConfirm).toBe(false);
  });

  it('目标是执行者：必须由人确认（无论发起者是谁）', () => {
    const d = validateHandoff({
      handoff: { target: 'Codex', reason: '', next: '' },
      from: agent('claude', 'Claude', 'reviewer'),
      agents,
      chain: [],
    });
    expect(d.ok).toBe(true);
    if (d.ok) expect(d.requiresConfirm).toBe(true);
  });

  it('按 key 也能解析，且忽略大小写', () => {
    const d = validateHandoff({
      handoff: { target: 'CLAUDE', reason: '', next: '' },
      from,
      agents,
      chain: [],
    });
    expect(d.ok && d.target.key).toBe('claude');
  });

  it('目标是「仅讨论」的成员：拒绝，并说清为什么', () => {
    // 用一个群里还没有的成员名，避免解析命中前面同名的顾问
    const idle = agent('deepseek', 'DeepSeek', 'none');
    const d = validateHandoff({
      handoff: { target: 'DeepSeek', reason: '', next: '' },
      from,
      agents: [...agents, idle],
      chain: [],
    });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.reason).toContain('只参加讨论');
  });

  it('目标不在群里、或交接给自己：拒绝', () => {
    const missing = validateHandoff({
      handoff: { target: '不存在的', reason: '', next: '' },
      from,
      agents,
      chain: [],
    });
    expect(missing.ok).toBe(false);
    const self = validateHandoff({
      handoff: { target: 'Codex', reason: '', next: '' },
      from,
      agents,
      chain: [],
    });
    expect(self.ok).toBe(false);
  });
});

describe('交接校验：上限与防环', () => {
  const agents = [
    agent('a', 'A', 'executor'),
    agent('b', 'B', 'reviewer'),
    agent('c', 'C', 'advisor'),
  ];
  it(`深度超过 ${HANDOFF_MAX_DEPTH} 层即拒绝`, () => {
    const chain: HandoffLink[] = [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ];
    const d = validateHandoff({
      handoff: { target: 'C', reason: '', next: '' },
      from: agent('b', 'B', 'reviewer'),
      agents,
      chain,
    });
    expect(d.ok).toBe(false);
  });

  it(`次数达到 ${HANDOFF_MAX_COUNT} 次即拒绝`, () => {
    const chain: HandoffLink[] = [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'b' },
    ];
    const d = validateHandoff({
      handoff: { target: 'A', reason: '', next: '' },
      from: agent('c', 'C', 'advisor'),
      agents,
      chain,
      maxCount: 3,
      maxDepth: 99,
    });
    expect(d.ok).toBe(false);
  });

  it('A→B→A 成环立即拒绝', () => {
    const chain: HandoffLink[] = [{ from: 'a', to: 'b' }];
    const d = validateHandoff({
      handoff: { target: 'A', reason: '', next: '' },
      from: agent('b', 'B', 'reviewer'),
      agents,
      chain,
    });
    expect(d.ok).toBe(false);
  });
});

describe('交接链与提示词', () => {
  it('extendChain 返回新数组，不改原链', () => {
    const chain: HandoffLink[] = [{ from: 'a', to: 'b' }];
    const next = extendChain(chain, 'b', 'c');
    expect(next).toHaveLength(2);
    expect(chain).toHaveLength(1);
  });

  it('把链上的 key 换成名字；查不到就退回 key，不留空白', () => {
    const agents = [agent('a', 'Codex', 'executor'), agent('b', 'Claude', 'reviewer')];
    const named = namedChain([{ from: 'a', to: 'b' }, { from: 'b', to: 'gone' }], agents);
    expect(named).toEqual([
      { fromName: 'Codex', toName: 'Claude' },
      // 参与者被删掉后名字查不到，但「发生过这次交接」必须留下
      { fromName: 'Claude', toName: 'gone' },
    ]);
  });

  it('没有候选对象时不生成提示词段', () => {
    expect(handoffPromptBlock([])).toBe('');
  });

  it('提示词列出候选与格式', () => {
    const block = handoffPromptBlock([
      { name: 'Claude', role: '审查者' },
      { name: 'Codex', role: '执行者' },
    ]);
    expect(block).toContain('HANDOFF:');
    expect(block).toContain('Claude');
    expect(block).toContain('Codex');
  });
});
