/**
 * 模型选择器（2026-11-27）：「模型」从自由输入改成配套档位单选 + 自定义兜底。
 *
 * 测三层：
 * 1. `model-catalog` 的数据契约：首项恒为空值（跟随 CLI 默认）、Claude 用官方 alias；
 * 2. `ModelMenu` 的 SSR 结构：菜单列出配套项 + 自定义输入框，选中项打勾；
 * 3. `AgentForm` 接线：触发器显示当前模型名，空值显示「跟随 CLI 默认」。
 *
 * 交互（点击展开 / 选中回写）在 node 环境测不到，靠「菜单能独立 SSR」锁住结构，
 * 与 `PermissionPicker` 的测法一致。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelMenu } from '../agent-chat/ModelPicker';
import {
  displayModelName,
  modelOptionsFor,
  MODEL_MENU_NOTE,
  type ModelOption,
} from '../agent-chat/model-catalog';
import { AgentForm } from '../agent-chat/AgentFormCard';
import { I18nProvider } from '../i18n';
import type { ChatAgent } from '../agent-chat/chat-core';

const AGENT = (model: string | null): ChatAgent => ({
  key: 'claude',
  provider: 'claude',
  name: 'Claude',
  model,
  duty: '长链条推理',
  systemPrompt: '',
  sessionId: null,
});

describe('model-catalog：配套模型数据契约', () => {
  it('每家首项都是空值 = 跟随 CLI 默认（不能把模型名写死成必选）', () => {
    for (const provider of ['claude', 'codex', 'gemini', 'opencode', 'cursor', 'workbuddy']) {
      const options = modelOptionsFor(provider);
      expect(options.length).toBeGreaterThan(1);
      expect(options[0].value).toBe('');
      expect(options[0].label).toBe('跟随 CLI 默认');
      // 所有 value 唯一：React key 与选中态都依赖它
      expect(new Set(options.map((o) => o.value)).size).toBe(options.length);
    }
  });

  it('Claude 用官方 alias（sonnet/opus/haiku/fable），不带过期版本号', () => {
    const values = modelOptionsFor('claude').map((o) => o.value);
    expect(values).toContain('sonnet');
    expect(values).toContain('opus');
    expect(values).toContain('haiku');
    expect(values).toContain('fable');
    expect(values.some((v) => /\d/.test(v))).toBe(false);
  });

  it('未知厂商也有「跟随 CLI 默认」，菜单不会空白', () => {
    const options = modelOptionsFor('some-new-provider');
    expect(options).toHaveLength(1);
    expect(options[0].value).toBe('');
  });

  it('显示名：空值回落到默认文案，命中清单显示 label，自定义值原样回显', () => {
    expect(displayModelName('claude', '')).toBe('跟随 CLI 默认');
    expect(displayModelName('claude', 'opus')).toBe('Opus');
    expect(displayModelName('claude', 'gpt-6.1-sol')).toBe('gpt-6.1-sol');
  });
});

describe('ModelMenu：SSR 结构', () => {
  const renderMenu = (provider: string, value: string) =>
    renderToStaticMarkup(<ModelMenu provider={provider} value={value} onPick={() => {}} />);

  it('列出配套档位，选中项 aria-checked=true', () => {
    const html = renderMenu('claude', 'opus');
    expect(html).toContain('role="menu"');
    expect(html).toContain('data-model-value="sonnet"');
    expect(html).toContain('data-model-value="opus"');
    expect(html).toContain('data-model-value="haiku"');
    // 选中项打勾：aria-checked 只应出现一次 true
    expect(html).toContain('aria-checked="true"');
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  it('空值时首项「跟随 CLI 默认」被选中', () => {
    const html = renderMenu('claude', '');
    const at = html.indexOf('data-model-value=""');
    expect(at).toBeGreaterThan(-1);
    expect(html.slice(at - 200, at + 100)).toContain('aria-checked="true"');
  });

  it('菜单底部永远有自定义输入与「以 CLI 为准」提示', () => {
    const html = renderMenu('codex', '');
    expect(html).toContain('aria-label="自定义模型名"');
    expect(html).toContain('placeholder="如 gpt-6.1-sol"');
    expect(html).toContain('>选用</button>');
    expect(html).toContain(MODEL_MENU_NOTE);
  });

  it('未知厂商的菜单不空白：至少一项 + 自定义入口', () => {
    const html = renderMenu('some-new-provider', '');
    expect(html).toContain('data-model-value=""');
    expect(html).toContain('aria-label="自定义模型名"');
  });

  it('每项都带 data-model-value 与 role（便于点击断言与读屏）', () => {
    const options: readonly ModelOption[] = modelOptionsFor('gemini');
    const html = renderMenu('gemini', '');
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(options.length);
    expect(html.match(/data-model-value=/g)).toHaveLength(options.length);
  });
});

describe('AgentForm：模型选择器接线', () => {
  const renderForm = (model: string | null) =>
    renderToStaticMarkup(
      <I18nProvider>
        <AgentForm initial={AGENT(model)} onSave={async () => true} onCancel={() => {}} />
      </I18nProvider>,
    );

  it('触发器显示当前模型名（空值显示「跟随 CLI 默认」）', () => {
    const empty = renderForm(null);
    expect(empty).toContain('跟随 CLI 默认');
    expect(empty).toContain('aria-label="模型：跟随 CLI 默认，点击选择"');

    const chosen = renderForm('opus');
    expect(chosen).toContain('aria-label="模型：Opus，点击选择"');
  });

  it('自定义模型名在触发器上原样回显', () => {
    const html = renderForm('gpt-6.1-sol');
    expect(html).toContain('aria-label="模型：gpt-6.1-sol，点击选择"');
  });

  it('字段标签改成「Agent名 · 模型」，旧的独立「模型」文案已去掉', () => {
    const html = renderForm(null);
    expect(html).not.toContain('模型（留空用该 CLI 默认）');
    expect(html).toContain('>Agent名 · 模型</span>');
    // 模型选择器内嵌在名称框里：紧凑触发器带 border-l 分隔，不再独立成格
    expect(html).toContain('class="shrink-0 border-l border-zh-line pl-1.5"');
  });
});
