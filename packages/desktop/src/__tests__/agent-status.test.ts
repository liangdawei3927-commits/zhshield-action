/**
 * 参与者五态状态机（13 号稿 2.1–2.5）。
 *
 * 这里锁的是「界面显示的状态必须与事实一致」这条：状态由事件驱动,
 * 任何一处让界面自己猜，用户就会看到一个在闪、实际没在工作的厂商。
 *
 * 四条最容易写错的：
 * 1. stalled 必须**停止闪烁** —— 一直闪等于谎报「还在工作」；
 * 2. 每轮必须重置 —— done 跨轮保持后，看不出这一轮谁在工作；
 * 3. 中止后不得留闪烁 —— 全员回 idle，但 done / failed 要保留；
 * 4. 无变化时必须返回**原对象** —— 每秒空转一次换新对象会让整条成员栏重渲染。
 */
import { describe, expect, it } from 'vitest';
import {
  AGENT_STALL_MS,
  agentStatusLabel,
  agentStatusPulses,
  demoteStalled,
  initialAgentStatus,
  leaveWorking,
  markFinished,
  markWorking,
  resetAllIdle,
  resetRoundStatus,
  touchAgent,
  type AgentStatusMap,
} from '../agent-chat/agent-status';

const agents = [
  { key: 'claude', name: 'Claude', provider: 'claude', duty: '', systemPrompt: '', sessionId: null },
  { key: 'codex', name: 'Codex', provider: 'codex', duty: '', systemPrompt: '', sessionId: null },
];

describe('五态：初始与基本迁移', () => {
  it('初始全员 idle，且每个成员都有一条记录', () => {
    const s = initialAgentStatus(agents);
    expect(Object.keys(s)).toEqual(['claude', 'codex']);
    expect(s.claude?.state).toBe('idle');
  });

  it('agent-start 标 working；结束时按成败标 done / failed', () => {
    let s: AgentStatusMap = initialAgentStatus(agents);
    s = markWorking(s, 'claude', 1000);
    expect(s.claude?.state).toBe('working');
    s = markFinished(s, 'claude', false, 2000);
    expect(s.claude?.state).toBe('done');
    s = markFinished(s, 'codex', true, 2000);
    expect(s.codex?.state).toBe('failed');
  });

  it('标记一家不影响另一家', () => {
    const s = markWorking(initialAgentStatus(agents), 'claude', 1);
    expect(s.codex?.state).toBe('idle');
  });
});

describe('停滞：闪烁必须停，否则是谎报「还在工作」', () => {
  it('超过阈值没有新内容 → stalled', () => {
    const s = markWorking(initialAgentStatus(agents), 'claude', 0);
    expect(demoteStalled(s, AGENT_STALL_MS).claude?.state).toBe('stalled');
  });

  it('还没到阈值 → 保持 working', () => {
    const s = markWorking(initialAgentStatus(agents), 'claude', 0);
    expect(demoteStalled(s, AGENT_STALL_MS - 1).claude?.state).toBe('working');
  });

  it('只动 working：done / failed / idle 不受影响', () => {
    let s = markFinished(initialAgentStatus(agents), 'claude', false, 0);
    s = markFinished(s, 'codex', true, 0);
    const next = demoteStalled(s, AGENT_STALL_MS * 10);
    expect(next.claude?.state).toBe('done');
    expect(next.codex?.state).toBe('failed');
  });

  it('stalled 不闪烁，working 闪', () => {
    expect(agentStatusPulses('working')).toBe(true);
    expect(agentStatusPulses('stalled')).toBe(false);
    expect(agentStatusPulses('done')).toBe(false);
  });

  it('无变化时返回原对象（每秒空转不能引发整栏重渲染）', () => {
    const s = markFinished(initialAgentStatus(agents), 'claude', false, 0);
    expect(demoteStalled(s, AGENT_STALL_MS * 10)).toBe(s);
  });
});

describe('活动心跳：停滞计时应从最后一个事件起算', () => {
  it('working 收到新事件刷新 at：距开跑已 90 秒，距最后增量只有 20 秒 → 保持 working', () => {
    let s = markWorking(initialAgentStatus(agents), 'claude', 0);
    s = touchAgent(s, 'claude', AGENT_STALL_MS - 20_000);
    expect(demoteStalled(s, AGENT_STALL_MS).claude?.state).toBe('working');
  });

  it('stalled 收到新事件升回 working：卡住后又出内容，不能一直挂「暂无响应」', () => {
    let s = markWorking(initialAgentStatus(agents), 'claude', 0);
    s = demoteStalled(s, AGENT_STALL_MS);
    s = touchAgent(s, 'claude', AGENT_STALL_MS + 1_000);
    expect(s.claude?.state).toBe('working');
  });

  it('done / failed / idle 不被迟到的增量复活，且返回原对象', () => {
    let s = markFinished(initialAgentStatus(agents), 'claude', false, 0);
    s = markFinished(s, 'codex', true, 0);
    expect(touchAgent(s, 'claude', 500)).toBe(s);
    expect(touchAgent(s, 'codex', 500)).toBe(s);
    const idle = initialAgentStatus(agents);
    expect(touchAgent(idle, 'claude', 500)).toBe(idle);
  });
});

describe('按轮重置', () => {
  it('新一轮把 done / failed / stalled 退回 idle', () => {
    let s = markFinished(initialAgentStatus(agents), 'claude', false, 0);
    s = markFinished(s, 'codex', true, 0);
    const next = resetRoundStatus(s);
    expect(next.claude?.state).toBe('idle');
    expect(next.codex?.state).toBe('idle');
  });

  it('working 保留：并发档里紧随其后就是各家的 start，打回 idle 会闪一下灰', () => {
    const s = markWorking(initialAgentStatus(agents), 'claude', 0);
    expect(resetRoundStatus(s).claude?.state).toBe('working');
  });

  it('没有可重置项时返回原对象', () => {
    const s = initialAgentStatus(agents);
    expect(resetRoundStatus(s)).toBe(s);
  });
});

describe('中止与整体失败', () => {
  it('中止：还在工作的回 idle，done / failed 保留（那是刚发生的事实）', () => {
    let s = markFinished(initialAgentStatus(agents), 'claude', false, 0);
    s = markWorking(s, 'codex', 0);
    const next = leaveWorking(s);
    expect(next.claude?.state).toBe('done');
    expect(next.codex?.state).toBe('idle');
  });

  it('stalled 中止后也不能留着：它同样不是 idle 的可见状态', () => {
    let s = markWorking(initialAgentStatus(agents), 'claude', 0);
    s = demoteStalled(s, AGENT_STALL_MS);
    expect(leaveWorking(s).claude?.state).toBe('idle');
  });

  it('整体故障：全员回 idle，不把中止算成某一家的失败', () => {
    let s = markFinished(initialAgentStatus(agents), 'claude', true, 0);
    s = markWorking(s, 'codex', 0);
    const next = resetAllIdle(s);
    expect(next.claude?.state).toBe('idle');
    expect(next.codex?.state).toBe('idle');
  });
});

describe('文案：每个状态都有文字，不能只靠颜色', () => {
  it('五态各有中文名', () => {
    expect(agentStatusLabel('idle')).toBe('空闲');
    expect(agentStatusLabel('working')).toBe('工作中');
    expect(agentStatusLabel('done')).toBe('已完成');
    expect(agentStatusLabel('stalled')).toBe('暂无响应');
    expect(agentStatusLabel('failed')).toBe('失败');
  });
});
