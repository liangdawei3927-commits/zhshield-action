/**
 * 编辑表单输入框边框呼吸（2026-11-27）。
 *
 * 动效必须收口在 index.css：项目已有 `agent-bounce-reuse` 约束「组件不私写
 * @keyframes / animation」，否则同一份呼吸在多个组件里各写一遍，改周期会漏。
 * 这里锁三件事：CSS 定义齐全、focus 时停效（否则抢 focus:border-brand）、
 * 三个输入控件（Agent名·模型 / 职责 / 提示词）都接上类。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentForm } from '../agent-chat/AgentFormCard';
import { I18nProvider } from '../i18n';
import type { ChatAgent } from '../agent-chat/chat-core';

const SRC = join(__dirname, '..');
const AGENT: ChatAgent = {
  key: 'claude',
  provider: 'claude',
  name: 'Claude',
  model: null,
  duty: '长链条推理',
  systemPrompt: '',
  sessionId: null,
};

const formHtml = () =>
  renderToStaticMarkup(
    <I18nProvider>
      <AgentForm initial={AGENT} onSave={async () => true} onCancel={() => {}} />
    </I18nProvider>,
  );

describe('输入框呼吸动效：CSS 收口在 index.css', () => {
  const css = readFileSync(join(SRC, 'index.css'), 'utf8');

  it('定义了 @keyframes zh-input-breathe 与 .zh-input-breathe 类', () => {
    expect(css).toContain('@keyframes zh-input-breathe');
    expect(css).toContain('.zh-input-breathe');
    // 呼吸只动边框色与光晕，不能动 transform（会和 Bounce 的缩放打架）
    const kb = css.slice(css.indexOf('@keyframes zh-input-breathe'));
    const block = kb.slice(0, kb.indexOf('}'));
    expect(block).toContain('border-color');
    expect(block).toContain('box-shadow');
    expect(block).not.toContain('transform');
  });

  it('focus / focus-within 停掉呼吸，交给 focus:border-brand 接管', () => {
    expect(css).toMatch(
      /\.zh-input-breathe:focus,\s*\.zh-input-breathe:focus-within\s*\{[^}]*animation:\s*none/,
    );
  });

  it('prefers-reduced-motion 下关闭动画', () => {
    const rm = css.slice(
      css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('.zh-input-breathe')),
    );
    expect(rm.slice(0, 300)).toContain('.zh-input-breathe');
    expect(rm.slice(0, 300)).toContain('animation: none');
  });

  it('组件不私写 @keyframes / animation（与 Bounce 约束一致）', () => {
    const src = readFileSync(join(SRC, 'agent-chat/AgentFormCard.tsx'), 'utf8');
    expect(src).not.toContain('@keyframes');
    expect(src).not.toMatch(/animation:/);
  });
});

describe('AgentForm：三个输入控件都接上呼吸类', () => {
  it('Agent名·模型合并框、职责框、提示词框各带一次 zh-input-breathe', () => {
    const html = formHtml();
    expect(html.split('zh-input-breathe').length - 1).toBe(3);
  });

  it('合并框的呼吸类落在外层 flex 容器上（边框所在元素）', () => {
    const html = formHtml();
    const at = html.indexOf('data-provider="claude"');
    // data-provider 前就是合并框的开标签，呼吸类必须在这个标签内
    const open = html.lastIndexOf('<span', at);
    const tag = html.slice(open, at);
    expect(tag).toContain('zh-input-breathe');
  });
});
