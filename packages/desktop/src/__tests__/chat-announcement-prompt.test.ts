/**
 * 群公告必须进入提示词（2026-11-29 线上事故的回归）。
 *
 * ## 事故形态
 *
 * 用户在「CEO助理」群里写了 196 字的公告，界面顶部横幅显示正常，
 * 但六个 Agent 第一轮回复清一色是「群公告我这边没看到，贴一下原文」，
 * 用户只好把公告原文当成聊天消息再发一遍（库里 `chat_message.id=129`
 * 与 `chat_group.announcement` 是同一段文字，就是这个证据）。
 *
 * 根因：公告只被渲染成界面横幅，`buildChatPrompt` 从来没有这个参数，
 * 主进程开轮时也不读它 —— 也就是说「公告只到了人眼，没到模型」。
 *
 * ## 本文件锁什么
 *
 * 1. 公告确实出现在提示词里，且带「这是群主定的固定约定」的定性，
 *    否则模型会把它当成某条历史发言去反驳；
 * 2. **首次发言与续聊都要带**：公告是常驻约束，不是开场背景，
 *    群主中途改了公告，聊过几轮的老会话也必须立刻按新约定办事；
 * 3. 空公告时提示词**逐字不变** —— 没写公告的群占绝大多数，
 *    多拼一个空段落会让全部既有行为与用例一起漂移。
 */
import { describe, expect, it } from 'vitest';
import { buildChatPrompt, type ChatAgent, type ChatMessage } from '../agent-chat/chat-core';

const agent: ChatAgent = {
  key: 'claude',
  name: 'Claude',
  provider: 'claude',
  model: null,
  duty: '',
  systemPrompt: '你是Claude',
  sessionId: null,
};

const ANNOUNCEMENT =
  '我想用你们其中的一个做为我的个人助理，也就是等于第二个我，我会给他全部权限，并给他添加独立的知识库。';

/** 首次发言所需的最小入参（续聊时另把 sessionId 加上） */
function optsOf(announcement?: string): Parameters<typeof buildChatPrompt>[0] {
  return {
    agent,
    history: [],
    roundSoFar: [],
    userInput: '大家好，具体看群公告',
    firstTime: true,
    announcement,
  };
}

describe('群公告进提示词', () => {
  it('首次发言带公告原文，并标明它是群主定的固定约定', () => {
    const prompt = buildChatPrompt(optsOf(ANNOUNCEMENT));
    // 判据用段标记而非「群公告」四个字：用户自己的发言里也可能提到它
    expect(prompt).toContain('【群公告】');
    expect(prompt).toContain(ANNOUNCEMENT);
    // 定性缺了就退化成「一条普通历史发言」，模型会去反驳它而不是遵守它
    expect(prompt).toContain('群主');
  });

  it('续聊（已有 CLI 会话）仍然每轮带公告', () => {
    const prompt = buildChatPrompt({
      ...optsOf(ANNOUNCEMENT),
      agent: { ...agent, sessionId: 'sid-1' },
      firstTime: false,
      userInput: '继续',
    });
    expect(prompt).toContain(ANNOUNCEMENT);
  });

  it('公告排在人格段之前：先定群里有什么约定，再让它以自己的人格参与', () => {
    const prompt = buildChatPrompt(optsOf(ANNOUNCEMENT));
    expect(prompt.indexOf('【群公告】')).toBeLessThan(prompt.indexOf('你是Claude'));
  });

  it('群主改了公告，下一轮就按新公告说话（不是建会话那一刻的快照）', () => {
    const before = buildChatPrompt(optsOf('本周只看性能'));
    const after = buildChatPrompt(optsOf('本周只看安全'));
    expect(before).toContain('本周只看性能');
    expect(before).not.toContain('本周只看安全');
    expect(after).toContain('本周只看安全');
    expect(after).not.toContain('本周只看性能');
  });

  it('空公告 / 纯空白公告时提示词逐字不变', () => {
    const none = buildChatPrompt(optsOf(undefined));
    expect(buildChatPrompt(optsOf(''))).toBe(none);
    expect(buildChatPrompt(optsOf('  \n\t '))).toBe(none);
    // 不留空段落：没公告就不该多出公告段（判据用段落标记，不能用「群公告」四个字
    // —— 用户自己的发言里完全可能提到它，那与有没有公告无关）
    expect(none).not.toContain('【群公告】');
  });
});

describe('公告与其它提示词段落的配合', () => {
  it('附件段落与公告同时存在时两段都在', () => {
    const prompt = buildChatPrompt({
      ...optsOf(ANNOUNCEMENT),
      attachments: [{ name: 'log.txt', path: '/tmp/log.txt', size: 12, kind: 'file' }],
    });
    expect(prompt).toContain(ANNOUNCEMENT);
    expect(prompt).toContain('/tmp/log.txt');
  });

  it('串行模式下本轮他人发言与公告同时在场', () => {
    const other: ChatMessage = {
      id: 'm1',
      kind: 'agent',
      agentKey: 'codex',
      name: 'Codex',
      content: '我觉得先做只读检索',
      failed: false,
      createdAt: 0,
      attachments: [],
    };
    const prompt = buildChatPrompt({
      ...optsOf(ANNOUNCEMENT),
      agent: { ...agent, sessionId: 'sid-1' },
      firstTime: false,
      roundSoFar: [other],
    });
    expect(prompt).toContain(ANNOUNCEMENT);
    expect(prompt).toContain('先做只读检索');
  });
});
