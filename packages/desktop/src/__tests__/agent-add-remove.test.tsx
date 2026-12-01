/**
 * 「管理Agent」面板的增删能力：新增从栏头裸「+」搬进面板，删除是全新动作。
 *
 * 分两层测：
 * 1. 纯逻辑 `unusedBuiltinProviders`：列出还没进群的内置厂商（可单测，无 IPC）。
 * 2. `AgentEditor` 的 SSR 结构：每行是「LOGO → 名称 → 模型介绍 → 铅笔/叉号图标」、
 *    二次确认条存在、快捷补齐区带官方 LOGO、发言进行中时增删被禁用。
 * 交互点击（确认按钮真的触发 onRemove）需 DOM，node 环境测不到，靠结构锁住接线。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { unusedBuiltinProviders } from '../agent-chat/group-member-logic';
import { PROVIDER_CATALOG } from '../agent-chat/provider-catalog';
import { AgentEditor } from '../agent-chat/AgentEditor';
import { AgentForm } from '../agent-chat/AgentFormCard';
import { I18nProvider } from '../i18n';
import type { ChatAgent } from '../agent-chat/chat-core';
import type { ChannelProbeInfo } from '../agent-chat/chat-contract';

const AGENT = (key: string, provider: string, name: string): ChatAgent => ({
  key,
  provider,
  name,
  model: null,
  duty: `${name} 的职责`,
  systemPrompt: '',
  sessionId: key === 'claude' ? 'session-1' : null,
});

describe('unusedBuiltinProviders：一键补齐的数据源', () => {
  it('空群列出全部内置厂商', () => {
    const unused = unusedBuiltinProviders([]);
    // 按目录取数：目录后来加 WorkBuddy 时这里曾写死五家而假红
    expect(unused.map((x) => x.provider)).toEqual(PROVIDER_CATALOG.map((p) => p.id));
    expect(unused.every((x) => x.label.length > 0)).toBe(true);
  });

  it('已进群的厂商不再列出（按 provider 判重，不看 key）', () => {
    const inGroup = ['claude', 'cursor', 'codex'];
    const unused = unusedBuiltinProviders(inGroup.map((provider) => ({ provider })));
    expect(unused.map((x) => x.provider)).toEqual(
      PROVIDER_CATALOG.map((p) => p.id).filter((id) => !inGroup.includes(id)),
    );
  });

  it('同厂商多开（不同 key）仍只算一家，且不影响其余厂商', () => {
    const inGroup = ['claude', 'claude', 'gemini', 'codex', 'opencode', 'cursor'];
    const unused = unusedBuiltinProviders(inGroup.map((provider) => ({ provider })));
    expect(unused.map((x) => x.provider)).toEqual(
      PROVIDER_CATALOG.map((p) => p.id).filter((id) => !inGroup.includes(id)),
    );
  });
});

const CHANNELS: ChannelProbeInfo[] = [
  { provider: 'claude', label: 'Claude', available: true },
  { provider: 'codex', label: 'Codex', available: true },
];

function renderPanel(
  opts: {
    agents?: ChatAgent[];
    running?: boolean;
    unused?: readonly { provider: string; label: string }[];
    channels?: ChannelProbeInfo[];
    onReprobe?: (provider: string) => Promise<void>;
  } = {},
): string {
  const agents = opts.agents ?? [AGENT('claude', 'claude', 'Claude')];
  return renderToStaticMarkup(
    <AgentEditor
      agents={agents}
      channels={opts.channels ?? CHANNELS}
      onSave={async () => true}
      onRemove={async () => true}
      onAddProvider={vi.fn(async () => {})}
      unusedProviders={opts.unused ?? [{ provider: 'codex', label: 'Codex' }]}
      running={opts.running ?? false}
      onClose={() => {}}
      onReprobe={opts.onReprobe}
    />,
  );
}

describe('AgentEditor：成员行布局与图标动作', () => {
  it('每行是「官方 LOGO → 名称 → 模型介绍 → 铅笔/叉号图标」', () => {
    const h = renderPanel();
    const logo = h.indexOf('data-provider="claude"');
    const name = h.indexOf('>Claude</span>');
    const duty = h.indexOf('Claude 的职责');
    const pencil = h.indexOf('aria-label="编辑 Claude"');
    const close = h.indexOf('aria-label="移除 Claude"');
    expect(logo).toBeGreaterThanOrEqual(0);
    expect(name).toBeGreaterThan(logo);
    expect(duty).toBeGreaterThan(name);
    expect(pencil).toBeGreaterThan(duty);
    expect(close).toBeGreaterThan(pencil);
  });

  it('编辑/移除是图标按钮，文字标签不再出现但保留可访问名', () => {
    const h = renderPanel();
    // 图标本体（叉号的两条对角 path + 铅笔 path）确实渲染了
    expect(h).toContain('d="M18 6 6 18M6 6l12 12"');
    expect(h).toContain('d="M12 20h9"');
    // 文字按钮已换成图标按钮
    expect(h).not.toContain('>编辑</button>');
    expect(h).not.toContain('>移除</button>');
    expect(h).toContain('title="编辑 Claude"');
    expect(h).toContain('aria-label="编辑 Claude"');
    expect(h).toContain('title="移除 Claude"');
    expect(h).toContain('aria-label="移除 Claude"');
  });

  it('每行都能直接换模型：模型胶囊排在铅笔之前（2026-11-30 用户要求）', () => {
    const h = renderPanel();
    const duty = h.indexOf('Claude 的职责');
    const chip = h.indexOf('aria-label="模型：跟随 CLI 默认，点击选择"');
    const pencil = h.indexOf('aria-label="编辑 Claude"');
    expect(duty).toBeGreaterThan(-1);
    expect(chip).toBeGreaterThan(duty);
    expect(pencil).toBeGreaterThan(chip);
  });

  it('模型胶囊显示该成员当前使用的模型名，而不是空壳按钮', () => {
    const h = renderToStaticMarkup(
      <AgentEditor
        agents={[{ ...AGENT('claude', 'claude', 'Claude'), model: 'opus' }]}
        channels={CHANNELS}
        onSave={async () => true}
        onRemove={async () => true}
        onAddProvider={vi.fn(async () => {})}
        unusedProviders={[]}
        running={false}
        onClose={() => {}}
      />,
    );
    expect(h).toContain('aria-label="模型：Opus，点击选择"');
  });

  it('没有未加入厂商时不渲染快捷补齐区', () => {
    expect(renderPanel({ unused: [] })).not.toContain('一键补齐');
  });

  it('不再渲染「+ 添加参与者」自定义新建入口（2026-11-26 用户要求删除）', () => {
    const h = renderPanel();
    expect(h).not.toContain('添加参与者');
    expect(h).not.toContain('发言进行中，不能添加成员');
  });
});

describe('AgentEditor：一键补齐区', () => {
  it('列出未加入的厂商，带官方 LOGO 的 data-provider 与中文名', () => {
    const h = renderPanel({
      unused: [
        { provider: 'codex', label: 'Codex' },
        { provider: 'gemini', label: 'Gemini' },
      ],
    });
    expect(h).toContain('一键补齐');
    expect(h).toContain('data-provider="codex"');
    expect(h).toContain('data-provider="gemini"');
    expect(h).toContain('>Codex</button>');
    expect(h).toContain('title="把 Codex 加进当前群"');
    // 官方 LOGO 组件会输出品牌色的圆形徽标，至少带上 data-provider 的那颗按钮在
    expect(h.indexOf('data-provider="codex"')).toBeLessThan(h.indexOf('data-provider="gemini"'));
  });
});

describe('AgentEditor：发言中禁用移除与补齐', () => {
  it('running 时移除与补齐入口都 disabled', () => {
    const h = renderPanel({ running: true });
    // 移除按钮被禁用（图标按钮靠 aria-label 定位，按最近的 <button 起切）
    const removeAt = h.indexOf('aria-label="发言进行中，不能移除成员"');
    const removeBtn = h.slice(h.lastIndexOf('<button', removeAt), h.indexOf('>', removeAt));
    expect(removeBtn).toContain('disabled=""');
    expect(h).toContain('title="发言进行中，不能移除成员"');
    const at = h.indexOf('data-provider="codex"');
    const quickBtn = h.slice(h.lastIndexOf('<button', at), h.indexOf('>', at));
    expect(quickBtn).toContain('disabled=""');
  });

  it('非 running 时这些入口可点', () => {
    const h = renderPanel();
    expect(h).toContain('title="移除 Claude"');
    expect(h).not.toContain('title="发言进行中，不能移除成员"');
  });
});

/**
 * 「重新检测」按钮：15 号稿 §6.2 第 3 条「失败必须给出可执行动作」的落点。
 *
 * 此前判断结论只能靠等下一次探测，用户看到橙点后的唯一出路是去终端敲命令 ——
 * 非技术用户卡在这一步。现在每一行都能点，且只探这一家、跳过缓存。
 */
describe('AgentEditor：每行「重新检测」', () => {
  it('确认没装时出现「重新检测」，带可访问名与悬停说明', () => {
    const h = renderPanel({
      channels: [{ provider: 'claude', label: 'Claude', available: false }],
      onReprobe: async () => {},
    });
    expect(h).toContain('重新检测');
    expect(h).toContain('aria-label="重新检测 Claude"');
    expect(h).toContain('title="重新检测这家 CLI');
  });

  it('「未探准」（超时）也给重探入口 —— 那正是最需要重试的状态', () => {
    const h = renderPanel({
      channels: [{ provider: 'claude', label: 'Claude', available: false, indeterminate: true }],
      onReprobe: async () => {},
    });
    expect(h).toContain('未探准');
    expect(h).toContain('aria-label="重新检测 Claude"');
  });

  it('可用时不渲染重探按钮（那里它是噪音）', () => {
    const h = renderPanel({ onReprobe: async () => {} });
    expect(h).not.toContain('aria-label="重新检测 Claude"');
  });

  it('调用方没给 onReprobe 时不渲染按钮（旧场景逐字不变）', () => {
    const h = renderPanel({
      channels: [{ provider: 'claude', label: 'Claude', available: false }],
    });
    expect(h).toContain('未检测到');
    expect(h).not.toContain('重新检测');
  });
});

describe('AgentForm：保存 / 收起靠右，且不提供厂商切换', () => {
  const renderForm = () =>
    renderToStaticMarkup(
      <I18nProvider>
        <AgentForm
          initial={AGENT('claude', 'claude', 'Claude')}
          onSave={async () => true}
          onCancel={() => {}}
        />
      </I18nProvider>,
    );

  it('Agent名 · 模型合成一格：官方 LOGO + 固定名称 + 行尾模型下拉', () => {
    const html = renderForm();
    // 只取合并后的那一个 label：LOGO 的 svg path 很长，按 label 边界切更稳
    const at = html.indexOf('>Agent名 · 模型</span>');
    expect(at).toBeGreaterThan(-1);
    const label = html.slice(at, html.indexOf('</label>', at));
    expect(label).toContain('data-provider="claude"');
    // 2026-12-01：名称固定成只读文本，合并框里不再有改名输入框
    expect(label).toContain('>Claude</span>');
    expect(label).not.toContain('<input');
    expect(label).not.toContain('如：Claude');
    expect(label).toContain('aria-haspopup="menu"');
    expect(label).toContain('aria-label="模型：跟随 CLI 默认，点击选择"');
  });

  it('Agent名与一句话职责并成一行（同一个两列 grid）', () => {
    const html = renderForm();
    const at = html.indexOf('>Agent名 · 模型</span>');
    // 往前找该 label 的父容器，确认是 grid-cols-2；职责 label 必须在同一容器内
    const gridStart = html.lastIndexOf('<div class="grid grid-cols-2', at);
    expect(gridStart).toBeGreaterThan(-1);
    const gridEnd = html.indexOf('</div>', html.indexOf('一句话职责（界面显示）', gridStart));
    const row = html.slice(gridStart, gridEnd);
    expect(row).toContain('Agent名 · 模型');
    expect(row).toContain('一句话职责（界面显示）');
  });

  it('两个输入框等高（都固定 h-8）：LOGO 不把左框撑高', () => {
    const html = renderForm();
    // 左框（合并框）：hold LOGO 的 flex 容器
    const leftAt = html.indexOf('data-provider="claude"');
    const leftTag = html.slice(html.lastIndexOf('<span', leftAt), leftAt);
    expect(leftTag).toContain('h-8');
    expect(leftTag).toContain('flex');
    // 右框（一句话职责 input）：同样带 h-8
    const dutyAt = html.indexOf('>一句话职责（界面显示）</span>');
    const dutyInput = html.slice(
      html.indexOf('<input', dutyAt),
      html.indexOf('>', html.indexOf('<input', dutyAt)),
    );
    expect(dutyInput).toContain('h-8');
  });

  it('两个按钮所在容器右对齐，与字段右边界对齐', () => {
    const html = renderForm();
    // 按「保存」文字往前切到按钮行的容器开标签，确认 justify-end 就在这一行
    const at = html.indexOf('>保存</button>');
    expect(at).toBeGreaterThan(-1);
    const row = html.slice(html.lastIndexOf('<div', at), at);
    expect(row).toContain('justify-end');
    expect(html).toContain('>收起</button>');
  });

  it('不再渲染「Agent 通道」下拉，厂商在创建时已定', () => {
    const html = renderForm();
    expect(html).not.toContain('Agent 通道');
    // 2026-11-30：表单新增「角色」下拉（执行者/审查者/顾问）。这里锁的仍是
    // 「厂商不可切换」而不是「一个 select 都不能有」—— 逐个排除厂商选项
    expect(html).not.toContain('<option>claude');
    expect(html).not.toContain('<option>codex');
    // 选中项会被渲染成 `<option value="executor" selected="">`，故按值匹配
    expect(html).toContain('value="executor"');
    expect(html).toContain('value="reviewer"');
    expect(html).toContain('value="advisor"');
    // 其余字段仍在：Agent名 / 模型（选择器）/ 一句话职责 / 角色 / 人格提示词
    expect(html).toContain('Agent名');
    expect(html).toContain('一句话职责（界面显示）');
    expect(html).toContain('角色（决定能否改文件）');
    expect(html).toContain('人格提示词');
    // 2026-12-01：Agent名固定成只读文本（不可改名/删除），故只剩一个原生 input：一句话职责
    expect(html.split('<input').length - 1).toBe(1);
    expect(html).toContain('<textarea');
    expect(html).toContain('aria-haspopup="menu"');
  });
});
