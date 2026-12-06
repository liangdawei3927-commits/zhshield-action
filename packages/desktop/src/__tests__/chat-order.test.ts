/**
 * 参谋拟令（ORDER）解析（26 号稿 S3）。
 *
 * ## 为什么锁这些
 *
 * 拟令是参谋把讨论收敛成**可带走指令**的唯一出口。它读错一处的后果不是报错，
 * 而是长噪声：把正文里引用的「ORDER 的格式是…」当成真指令、把缺验收标准的
 * 半成品挂上横幅、把项目群里执行者写的 ORDER 当参谋拟的令——每一种都会让
 * 用户在项目群里派出一条来路不明或不可验收的指令。
 */
import { describe, expect, it } from 'vitest';
import {
  formatOrderForHandoff,
  orderFromMessages,
  parseOrder,
} from '../agent-chat/chat-order';
import type { ChatMessage } from '../agent-chat/chat-core';

function msg(over: Partial<ChatMessage>): ChatMessage {
  return {
    id: '1',
    kind: 'agent',
    agentKey: 'chief',
    name: '参谋',
    content: '',
    failed: false,
    createdAt: 0,
    attachments: [],
    ...over,
  };
}

describe('parseOrder', () => {
  it('没有标记行返回 null（多数回复的常态）', () => {
    expect(parseOrder('这段讨论很好，我建议先不做。')).toBeNull();
  });

  it('正常一条指令：两段都解析出来', () => {
    const r = parseOrder('结论放前面。\n\nORDER: 把依赖清理扩展到其余三个包 | pnpm -r build 全绿');
    expect(r).not.toBeNull();
    expect(r && r.ok).toBe(true);
    if (r && r.ok) {
      expect(r.order.instruction).toBe('把依赖清理扩展到其余三个包');
      expect(r.order.acceptance).toBe('pnpm -r build 全绿');
    }
  });

  it('取最后一条（模型先复述旧标记、再给结论）', () => {
    const r = parseOrder('ORDER: 旧指令 | 旧验收\n后面推翻：\nORDER: 新指令 | 新验收');
    expect(r && r.ok && r.order.instruction).toBe('新指令');
  });

  it('缺验收标准 → 明确拒绝，不生成半成品令', () => {
    const r = parseOrder('ORDER: 只写了要做什么');
    expect(r).not.toBeNull();
    expect(r && !r.ok && r.error).toContain('验收标准');
  });

  it('缺指令正文 → 拒绝', () => {
    const r = parseOrder('ORDER:  | 有验收没指令');
    expect(r && !r.ok).toBe(true);
  });

  it('正文里的「ORDER 的格式是…」不算拟令（只认行首标记）', () => {
    // 行首不是 ORDER: 的引用行不应命中
    expect(parseOrder('拟令的格式是 ORDER: 指令 | 验收，我没打算用。')).toBeNull();
  });

  it('超长指令被拒绝，提示拆条', () => {
    const long = 'x'.repeat(700);
    const r = parseOrder(`ORDER: ${long} | 验收`);
    expect(r && !r.ok && r.error).toContain('拆成两条');
  });
});

describe('orderFromMessages', () => {
  it('只认参谋本人的发言', () => {
    const messages = [
      msg({ id: '1', agentKey: 'claude', content: 'ORDER: 执行者冒充的指令 | 验收' }),
    ];
    expect(orderFromMessages(messages, { staffAgentKey: 'chief' })).toBeNull();
  });

  it('跳过失败占位与空发言', () => {
    const messages = [
      msg({ id: '1', failed: true, content: 'ORDER: 失败发言里的 | 验收' }),
      msg({ id: '2', content: '' }),
      msg({ id: '3', content: 'ORDER: 真指令 | 真验收' }),
    ];
    expect(orderFromMessages(messages, { staffAgentKey: 'chief' })?.instruction).toBe('真指令');
  });

  it('取最后一条合法拟令并带来源消息 id', () => {
    const messages = [
      msg({ id: '1', content: 'ORDER: 早先的 | 早先验收' }),
      msg({ id: '2', content: 'ORDER: 只写了一半' }), // 不合法，跳过
      msg({ id: '3', content: 'ORDER: 最新的 | 最新验收' }),
    ];
    const r = orderFromMessages(messages, { staffAgentKey: 'chief' });
    expect(r?.messageId).toBe('3');
    expect(r?.instruction).toBe('最新的');
  });
});

describe('formatOrderForHandoff', () => {
  it('指令与验收一起带走，且不带内部标记前缀', () => {
    const text = formatOrderForHandoff({
      messageId: '1',
      instruction: '把门禁日志轮转从 2MB 改到 5MB',
      acceptance: '改完后连续注入 3 次不触发轮转',
    });
    expect(text).toContain('把门禁日志轮转从 2MB 改到 5MB');
    expect(text).toContain('验收标准：改完后连续注入 3 次不触发轮转');
    expect(text).not.toContain('ORDER:');
  });
});
