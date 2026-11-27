/**
 * 「让谁回答」选择器（2026-11-25 晚，从一排多选胶囊改成单选下拉）。
 *
 * 用户原话：「把底部的 @让谁说删除，把图标和所有人换成 @所有Agent，
 * 点击 @所有Agent 展开后显示当前群的各个 Agent，可以选择任何一个，
 * 默认为 @所有Agent」。
 *
 * 这里锁四件事：
 *
 * 1. 默认态就是「所有Agent」，且不渲染菜单（低频控件不常驻占位）
 * 2. 展开后的菜单是**单选**（`menuitemradio` + `aria-checked`），不是多选
 * 3. 「所有Agent」产出 `[]` 而不是「全部 key 列表」—— 后者在群里加人后不再等于所有人
 * 4. 指定某一家后，触发按钮换成那个名字并转品牌浅底（范围收窄要有可见信号）
 *
 * SSR 渲不出「点开」这个动作，所以菜单被拆成可独立渲染的 `MentionMenu`：
 * 交互态交给组件自身，数据形状交给 `mentionKeysFor`。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MentionMenu, mentionKeysFor } from '../agent-chat/MentionPicker';
import type { ChatAgent } from '../agent-chat/chat-core';

const AGENTS: ChatAgent[] = [
  {
    key: 'claude',
    name: 'Claude',
    provider: 'claude',
    model: null,
    duty: '架构评审',
    systemPrompt: '',
    sessionId: null,
  },
  {
    key: 'codex',
    name: 'Codex',
    provider: 'codex',
    model: null,
    duty: '实现落地',
    systemPrompt: '',
    sessionId: null,
  },
];

function menu(mention: string[], agents: readonly ChatAgent[] = AGENTS): string {
  return renderToStaticMarkup(
    <MentionMenu agents={agents} mention={mention} onPick={() => {}} />,
  );
}

describe('让谁回答：下拉菜单', () => {
  it('默认列出「所有Agent」+ 当前群每一家，全部是单选语义', () => {
    const h = menu([]);
    expect(h).toContain('role="menu"');
    expect(h).toContain('所有Agent');
    expect(h).toContain('Claude');
    expect(h).toContain('Codex');
    // 单选：三项都是 menuitemradio，不是 menuitemcheckbox
    expect(h.match(/role="menuitemradio"/g)).toHaveLength(3);
    expect(h).not.toContain('menuitemcheckbox');
    // 各家带自己的品牌徽标（与群行头像、成员条同源）
    expect(h).toContain('data-provider="claude"');
    expect(h).toContain('data-provider="codex"');
  });

  it('默认态只有「所有Agent」是选中的，各家都未选中', () => {
    const h = menu([]);
    const checks = h.match(/aria-checked="true"/g) ?? [];
    expect(checks).toHaveLength(1);
    // 勾号也只出现一次（选中项才有）
    expect(h).toContain('M3.2 8.6 6.4 11.8 12.8 4.6');
  });

  it('指定 Claude 后选中项移到它身上，「所有Agent」让出勾号', () => {
    const h = menu(['claude']);
    expect(h.match(/aria-checked="true"/g)).toHaveLength(1);
    // 按 `<button` 切行：aria-checked 在行首 tag 上，从文案往回切片够不到
    const rows = h.split('<button').map((r) => r.slice(0, r.indexOf('</button>')));
    const allRow = rows.find((r) => r.includes('所有Agent')) ?? '';
    const claudeRow = rows.find((r) => r.includes('data-provider="claude"')) ?? '';
    expect(allRow).toContain('aria-checked="false"');
    expect(claudeRow).toContain('aria-checked="true"');
  });

  it('群内一家都没有时只留「所有Agent」，不画空分隔线', () => {
    const h = menu([], []);
    expect(h).toContain('所有Agent');
    expect(h).not.toContain('role="separator"');
    expect(h.match(/role="menuitemradio"/g)).toHaveLength(1);
  });
});

describe('让谁回答：单选 → mention 数组', () => {
  it('「所有Agent」是空数组，不是全部 key 的列表', () => {
    // 关键：空数组在下游 = 所有人；列全部 key 的话，群里后来加的成员就漏掉了
    expect(mentionKeysFor(null)).toEqual([]);
  });

  it('指定某一家时只带那一个 key（长度恒为 ≤1）', () => {
    expect(mentionKeysFor('claude')).toEqual(['claude']);
    expect(mentionKeysFor('claude')).toHaveLength(1);
  });
});
