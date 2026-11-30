/**
 * 会话模式下拉（2026-11-28 从「四颗并排胶囊」改成「一枚触发器 + 单选菜单」）。
 *
 * 用户要求：交流 / 辩论 / 反驳 / 执行「改成和左边按钮组一样的模式，点击展开选择，
 * 默认为交流模式，手动选择后支持记忆」。这里锁三件事：
 *
 * 1. 触发器默认显示「交流」，收起态不渲染菜单（低频控件不常驻占位）；
 * 2. 展开后是五档**单选**（`menuitemradio` + `aria-checked`），当前档打勾；
 * 3. 放开写权限时，每一档的菜单说明都追加「本轮强制串行执行」——
 *    强制串行只在悬停/菜单里交代，不锁死选择器。
 *
 * SSR 渲不出「点开」这个动作，所以菜单拆成可独立渲染的 `SessionModeMenu`。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionModePicker, SessionModeMenu } from '../agent-chat/SessionModePicker';
import type { ChatSessionMode } from '../agent-chat/chat-session-mode';

const trigger = (mode: ChatSessionMode, writing = false) =>
  renderToStaticMarkup(
    <SessionModePicker mode={mode} writing={writing} onMode={() => {}} />,
  );

const menu = (mode: ChatSessionMode, writing = false) =>
  renderToStaticMarkup(
    <SessionModeMenu mode={mode} writing={writing} onPick={() => {}} />,
  );

describe('触发器：默认收起、回显当前档', () => {
  it('默认交流：收起态是一枚下拉，不渲染菜单，也不出现旧的四颗 role=group', () => {
    const h = trigger('exchange');
    expect(h).toContain('会话模式：交流，点击选择');
    expect(h).toContain('aria-haspopup="menu"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).not.toContain('role="menu"');
    expect(h).not.toContain('role="group"');
    // 收起时其他三档的文案不该出现
    expect(h).not.toContain('>辩论<');
  });

  it('切换档位后触发器换成对应名字', () => {
    expect(trigger('debate')).toContain('会话模式：辩论，点击选择');
    expect(trigger('rebut')).toContain('会话模式：反驳，点击选择');
    expect(trigger('execute')).toContain('会话模式：执行，点击选择');
  });
});

describe('菜单：五档单选、当前档打勾', () => {
  it('恰好五个 menuitemradio，五档文案齐全', () => {
    const h = menu('exchange');
    expect(h).toContain('role="menu"');
    expect(h).toContain('aria-label="会话模式"');
    expect(h.match(/role="menuitemradio"/g)).toHaveLength(5);
    for (const label of ['交流', '辩论', '反驳', '执行', '流水线']) {
      expect(h).toContain(label);
    }
  });

  it('只有当前档 aria-checked=true', () => {
    expect(menu('exchange').match(/aria-checked="true"/g)).toHaveLength(1);
    const rebut = menu('rebut');
    expect(rebut.match(/aria-checked="true"/g)).toHaveLength(1);
    const checkedAt = rebut.indexOf('aria-checked="true"');
    expect(rebut.slice(checkedAt, checkedAt + 220)).toContain('反驳');
  });

  it('每档带一句悬停说明（交流给结论 / 辩论要反例 / 执行会改文件 / 流水线要验收）', () => {
    const h = menu('exchange');
    expect(h).toContain('结论和下一步');
    expect(h).toContain('反例/数据');
    expect(h).toContain('改文件');
    expect(h).toContain('验收');
  });
});

describe('写权限放开时：菜单说明追加「本轮强制串行」，但仍可切换', () => {
  it('每一档的说明都带上强制串行提示', () => {
    const h = menu('debate', true);
    expect(h).toContain('允许修改文件时本轮强制串行执行');
  });

  it('只讨论档（writing=false）不出现「强制串行」', () => {
    expect(menu('exchange', false)).not.toContain('强制串行');
  });
});
