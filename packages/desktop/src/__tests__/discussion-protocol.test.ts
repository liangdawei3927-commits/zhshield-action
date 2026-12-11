/**
 * 协议注入（M1 第 3 刀，28 号稿 §2.2 / 29 号稿 §7 第 3 刀）。
 *
 * 断言讨论三档的提示词末尾带机器块约定、且**按档挑项**（与各档「允许/禁止」自洽）：
 * - 辩论：CLAIM + ATTACK + ECHO
 * - 交流：CLAIM + ECHO（无 ATTACK，呼应「不要发起反驳」）
 * - 反驳：ATTACK + ECHO（无 CLAIM，呼应「不许提新方案」）
 * 并断言执行 / 流水线不注、收束轮不注。
 */
import { describe, expect, it } from 'vitest';
import { chatModeClosingBlock, chatModePromptBlock } from '../agent-chat/chat-session-mode';

const CLAIM = '[[CLAIM]]';
const ATTACK = '[[ATTACK target=';
const ECHO = '[[ECHO]]';

describe('协议注入：讨论三档带机器块、按档挑项', () => {
  it('辩论：CLAIM / ATTACK / ECHO 三样都在', () => {
    const debate = chatModePromptBlock('debate', 1);
    expect(debate).toContain(CLAIM);
    expect(debate).toContain(ATTACK);
    expect(debate).toContain(ECHO);
  });

  it('交流：有 CLAIM / ECHO，但不得出现 ATTACK（与「不要发起反驳」自洽）', () => {
    const exchange = chatModePromptBlock('exchange', 1);
    expect(exchange).toContain(CLAIM);
    expect(exchange).toContain(ECHO);
    expect(exchange).not.toContain(ATTACK);
  });

  it('反驳：有 ATTACK / ECHO，但不得出现 CLAIM（与「不许提新方案」自洽）', () => {
    const rebut = chatModePromptBlock('rebut', 1);
    expect(rebut).toContain(ATTACK);
    expect(rebut).toContain(ECHO);
    expect(rebut).not.toContain(CLAIM);
  });
});

describe('协议注入：流水线不注', () => {
  it('流水线（执行步 / 验收步）都不含机器块', () => {
    expect(chatModePromptBlock('pipeline', 1, 'executor')).not.toContain(CLAIM);
    expect(chatModePromptBlock('pipeline', 1, 'reviewer')).not.toContain(CLAIM);
  });
});

describe('协议注入：收束轮不注', () => {
  it('收束段只出三项结论，不再要求机器块', () => {
    const closing = chatModeClosingBlock('debate', 4);
    expect(closing).not.toContain(CLAIM);
    expect(closing).not.toContain(ATTACK);
  });
});
