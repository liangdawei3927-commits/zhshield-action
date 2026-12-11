/**
 * 模型选择器（2026-12-01 两轮删减 + 2026-12-08「自动＝最新最强」后的形态）：
 * 各家只显示自己家的最新几个，菜单里只有档位 —— 没有段标题、没有自定义输入、
 * 没有说明文字；首项是「自动」档，标签里直接写出解析到的具体模型名。
 *
 * 测三层：
 * 1. `model-catalog` 的数据契约：首项恒为空值（自动档）、每家只列本家档位、
 *    OpenCode 只列免费档、WorkBuddy 列国产档、DeepSeek 只有默认项；
 * 2. 本机发现的合并：读到的名字排在本家段最前、标 `local`、去重且不超过上限；
 * 3. `ModelMenu` 的 SSR 结构与 `AgentForm` 的接线。
 *
 * 交互（点击展开 / 选中回写）在 node 环境测不到，靠「菜单能独立 SSR」锁住结构，
 * 与 `PermissionPicker` 的测法一致。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelMenu, type ModelPickerVariant } from '../agent-chat/ModelPicker';
import {
  displayModelName,
  modelOptionsFor,
  providerSupportsModel,
  resolveAutoModel,
} from '../agent-chat/model-catalog';
import {
  modelVendorOf,
  isFreeModel,
  isDomesticModel,
  modelStrength,
} from '../agent-chat/model-vendor';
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

/** 有真档位可选的通道（DeepSeek 没有 --model，单独测） */
const PROVIDERS_WITH_MODELS = ['claude', 'codex', 'gemini', 'opencode', 'cursor', 'workbuddy'];

/** 菜单上限（不含「自动」首项）—— 与 `model-catalog.ts` 的 NATIVE_CAP 同口径 */
const NATIVE_CAP = 8;

describe('model-catalog：本家档位的数据契约', () => {
  it('每家首项都是空值 = 自动档（标签里写出解析到的具体模型，不写「默认」两个字）', () => {
    for (const provider of PROVIDERS_WITH_MODELS) {
      const options = modelOptionsFor(provider);
      expect(options.length).toBeGreaterThan(1);
      expect(options[0].value).toBe('');
      // 2026-12-08 用户要求：不要把「默认」当答案，首项必须写出具体的模型名
      expect(options[0].label).toMatch(/^自动 · /);
      expect(options[0].label).not.toContain('默认');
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

  it('未知厂商也有「自动」项，菜单不会空白', () => {
    const options = modelOptionsFor('some-new-provider');
    expect(options).toHaveLength(1);
    expect(options[0].value).toBe('');
    expect(options[0].label).toBe('自动（由 CLI 决定）');
  });

  it('显示名：自动档解析到具体模型名，命中清单显示 label，清单外的值原样回显', () => {
    // 内置兜底里 Claude 的旗舰是 fable（官方 alias 永远指向最新 fable 版）
    expect(displayModelName('claude', '')).toBe('Fable');
    expect(displayModelName('claude', 'opus')).toBe('Opus');
    expect(displayModelName('claude', 'gpt-6.1-sol')).toBe('gpt-6.1-sol');
  });
});

/**
 * 2026-12-01 用户要求：「各家展示各家的最新几个版本就行，不要所有模型混在一起」。
 * 这一组锁的就是「不混」：每个通道的菜单里只能出现它自己那一家的模型。
 */
describe('model-catalog：各家的菜单只列自己家的', () => {
  it('Claude 的菜单里不出现别家的模型名', () => {
    const values = modelOptionsFor('claude').map((o) => o.value);
    expect(values).not.toContain('gpt-5');
    expect(values).not.toContain('gemini-2.5-pro');
    expect(values).not.toContain('opencode/big-pickle');
    for (const value of values.filter((v) => v !== '')) {
      expect(modelVendorOf(value)).toBe('anthropic');
    }
  });

  it('Codex 的菜单只有 OpenAI 自家档位', () => {
    for (const option of modelOptionsFor('codex').filter((o) => o.value !== '')) {
      expect(modelVendorOf(option.value)).toBe('openai');
    }
  });

  it('Gemini 的菜单只有 Google 自家档位', () => {
    for (const option of modelOptionsFor('gemini').filter((o) => o.value !== '')) {
      expect(modelVendorOf(option.value)).toBe('google');
    }
  });

  it('Cursor 的菜单就是截图里那四个：Grok 4.7 / Grok 4.6 Fast / Composer 2.5 Fast / Composer 2.5', () => {
    const options = modelOptionsFor('cursor');
    const values = options.map((o) => o.value);
    expect(values).toEqual([
      '',
      'grok-4.7',
      'grok-4.6-fast',
      'composer-2.5-fast',
      'composer-2.5',
    ]);
    // 不列它背后接的别家模型
    expect(values).not.toContain('claude-sonnet-4');
    expect(values).not.toContain('gpt-5');
  });

  it('Cursor 的别家档位即使本机读到了也不进菜单（Grok / Composer 才进）', () => {
    const values = modelOptionsFor('cursor', [
      'grok-4.5',
      'composer-2.4',
      'claude-opus-4-5',
      'gpt-5.2',
    ]).map((o) => o.value);
    expect(values).toContain('grok-4.5');
    expect(values).toContain('composer-2.4');
    expect(values).not.toContain('claude-opus-4-5');
    expect(values).not.toContain('gpt-5.2');
  });

  it('OpenCode 的菜单只有免费档，且逐条都带 free 标记', () => {
    const options = modelOptionsFor('opencode').filter((o) => o.value !== '');
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.free).toBe(true);
      expect(isFreeModel(option.value)).toBe(true);
    }
  });

  it('WorkBuddy 的菜单只有国产档位，且都是 CLI 可执行的精确 ID（不是族名）', () => {
    const options = modelOptionsFor('workbuddy');
    const values = options.map((o) => o.value);
    // 2026-12-11 回归：族名（hunyuan / deepseek / qwen / glm / kimi）不是合法 CLI ID，
    // 传给 --model 会被 CLI 报 400 model [hunyuan] service info not found。菜单里禁止出现。
    for (const bareFamily of ['hunyuan', 'deepseek', 'qwen', 'glm', 'kimi']) {
      expect(values).not.toContain(bareFamily);
    }
    expect(values).toContain('hy4flash-free');
    expect(values).toContain('deepseek-v4.1-flash');
    expect(values).not.toContain('gpt-5');
    expect(values).not.toContain('gemini-2.5-pro');
  });

  it('WorkBuddy 自动档落到免费且合法的 hy4flash-free，不会挑收费档或族名', () => {
    // 直接复现新群聊的「自动」档解析：不得再解析出 hunyuan 这种族名导致 400。
    const auto = resolveAutoModel('workbuddy');
    expect(auto?.value).toBe('hy4flash-free');
    expect(isFreeModel(auto?.value ?? '')).toBe(true);
  });

  it('GLM 菜单只列真智谱免费档，自动档不再解析出 9182 网关编造的 5p3 模型', () => {
    // 2026-12-12 回归：旧内置清单 glm-5p3-max / 5p3-high / 5.2-max 是本地
    // 9182 网关的假名，直连 open.bigmodel.cn 一律 400「模型不存在」。
    // 新建群走「自动」档挑中它们就发言失败，与 WorkBuddy 的 hunyuan 同一类 bug。
    const values = modelOptionsFor('glm').map((o) => o.value);
    expect(values).toContain('glm-4.7-flash');
    expect(values).toContain('glm-4-flash-250414');
    expect(values).toContain('glm-z1-flash');
    for (const fake of ['glm-5p3-max', 'glm-5p3-high', 'glm-5.2-max']) {
      expect(values).not.toContain(fake);
    }
    // 自动档必须落到真实免费档（显式 free:true，不能靠 isFreeModel 的 -free 后缀）
    const auto = resolveAutoModel('glm');
    expect(auto?.value).toBe('glm-4.7-flash');
    expect(auto?.free).toBe(true);
  });

  it('没有 --model 参数的通道只给「自动（由 CLI 决定）」一条', () => {
    expect(providerSupportsModel('deepseek')).toBe(false);
    expect(modelOptionsFor('deepseek')).toHaveLength(1);
    expect(modelOptionsFor('deepseek')[0].value).toBe('');
    expect(modelOptionsFor('deepseek')[0].label).toBe('自动（由 CLI 决定）');
  });
});

/**
 * 本机发现的合并：静态清单只是兜底，真源是这台机器上读到的名字。
 * 用户要求「不要硬代码写死，有新版本自动获取」，这一组锁的就是那条链路的数据口径。
 */
describe('model-catalog：本机读到的清单优先', () => {
  it('本机读到的档位排在内置项之前，并标 local', () => {
    const options = modelOptionsFor('codex', ['gpt-5.2-codex', 'gpt-5.2', 'gpt-5']);
    const values = options.map((o) => o.value);
    // 首项仍是自动档，其余按新→旧
    expect(values[0]).toBe('');
    expect(values[1]).toBe('gpt-5.2-codex');
    expect(values[2]).toBe('gpt-5.2');
    // gpt-5 本机也有，就不该再出现在内置那一段里（同 value 只出现一次）
    expect(values.filter((v) => v === 'gpt-5')).toHaveLength(1);
    expect(options.find((o) => o.value === 'gpt-5.2')?.local).toBe(true);
  });

  it('别家的模型即使本机读到了也不进本家段', () => {
    const values = modelOptionsFor('claude', ['claude-opus-4-5', 'gpt-5.2', 'gemini-2.5-pro']).map(
      (o) => o.value,
    );
    expect(values).toContain('claude-opus-4-5');
    expect(values).not.toContain('gpt-5.2');
    expect(values).not.toContain('gemini-2.5-pro');
  });

  it('OpenCode 本机读到的付费档不进菜单（只要免费的）', () => {
    const values = modelOptionsFor('opencode', [
      'anthropic/claude-sonnet-4-5',
      'opencode/deepseek-v4.1-flash-free',
      'opencode/glm-5',
    ]).map((o) => o.value);
    expect(values).toContain('opencode/deepseek-v4.1-flash-free');
    expect(values).not.toContain('anthropic/claude-sonnet-4-5');
    expect(values).not.toContain('opencode/glm-5');
  });

  it('WorkBuddy 本机读到的国产档（精确 ID）进菜单，OpenAI 档不进', () => {
    const values = modelOptionsFor('workbuddy', [
      'deepseek-v3.2',
      'hunyuan-turbos',
      'hy4flash-free',
      'gpt-5.2',
    ]).map((o) => o.value);
    expect(values).toContain('deepseek-v3.2');
    expect(values).toContain('hunyuan-turbos');
    expect(values).toContain('hy4flash-free');
    expect(values).not.toContain('gpt-5.2');
  });

  it('档位数量有上限：本机读回几十条时只留最新的几个', () => {
    const many = Array.from({ length: 20 }, (_, i) => `gpt-9.${20 - i}`);
    const options = modelOptionsFor('codex', many);
    // 「自动」+ 至多 NATIVE_CAP 条档位
    expect(options.length).toBeLessThanOrEqual(NATIVE_CAP + 1);
    expect(options[1].value).toBe('gpt-9.20');
  });

  it('读不到（空数组）时退回内置清单，菜单不会空白', () => {
    expect(modelOptionsFor('codex', [])).toEqual(modelOptionsFor('codex'));
  });

  it('本机读到的档位在触发器上也显示成中文名', () => {
    expect(displayModelName('codex', 'gpt-5.2-codex', ['gpt-5.2-codex'])).toBe('GPT 5.2 Codex');
  });

  /**
   * 2026-12-01 用户截图反馈：菜单里写成「Claude Opus 5 5 LOW」——
   * 前缀 Claude 是重复的（菜单本来就只列 Claude 自己家），版本号还被拆成了「5 5」。
   */
  it('Claude 菜单去掉重复的厂商前缀，并把 5-5 拼成 5.5', () => {
    const discovered = ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high'];
    const labels = modelOptionsFor('claude', discovered)
      .filter((o) => o.value !== '')
      .map((o) => o.label);
    // 短词（≤3 字母）走大写（LOW / PRO），长词走首字母大写（Medium / High）——沿用既有规则
    expect(labels).toContain('Opus 5.5 LOW');
    expect(labels).toContain('Opus 5.5 Medium');
    expect(labels).toContain('Opus 5.5 High');
    // 一条都不该再以「Claude」开头
    expect(labels.every((l) => !l.startsWith('Claude'))).toBe(true);
  });

  it('前缀只在与本家重名时才去掉：Codex 菜单保留 GPT', () => {
    const labels = modelOptionsFor('codex', ['gpt-5-2-codex', 'o3-mini'])
      .filter((o) => o.value !== '')
      .map((o) => o.label);
    expect(labels).toContain('GPT 5.2 Codex');
    expect(labels).toContain('O3 Mini');
  });
});

/**
 * 2026-12-08 用户原话：「默认就是系统自动读取各家最新，最强的那个模型」，
 * 「不是默认两个字」。这一组锁「自动档」的解析口径：代际号为主、强弱词为次，
 * 且解析不到时如实退回「自动（由 CLI 决定）」而不是乱猜一个名字。
 */
describe('model-catalog：自动档位解析「最新最强」', () => {
  it('代际号为主：新旗舰压过上一代的 codex 关键词档', () => {
    expect(resolveAutoModel('codex', ['gpt-5.2-codex', 'gpt-6.1-sol'])?.value).toBe('gpt-6.1-sol');
  });

  it('同代之内由强弱词决出：high 压过 low、非 fast 压过 fast', () => {
    const best = resolveAutoModel('claude', [
      'claude-fable-5-2-max-fast',
      'claude-opus-5-5-high',
      'claude-opus-5-5-low',
    ]);
    expect(best?.value).toBe('claude-opus-5-5-high');
  });

  it('参数规模不算代际号：40B 免费小模型不会被「自动」选中', () => {
    const best = resolveAutoModel('opencode', [
      'opencode/flint-40b-free',
      'opencode/deepseek-v4.1-flash-free',
      'opencode/big-pickle',
    ]);
    expect(best?.value).toBe('opencode/deepseek-v4.1-flash-free');
  });

  it('本机读不到时用内置兜底：Claude → fable alias、Gemini → 2.5 Pro', () => {
    expect(resolveAutoModel('claude')?.value).toBe('fable');
    expect(resolveAutoModel('gemini')?.value).toBe('gemini-2.5-pro');
  });

  it('没有 --model 参数的通道解析为 null（发言时不传 --model，与升级前一致）', () => {
    expect(resolveAutoModel('deepseek')).toBeNull();
  });

  it('GLM 的 5p3 写法按 5.3 参与比较（本地代理家规）', () => {
    expect(modelStrength('glm-5p3-max')).toBeGreaterThan(modelStrength('glm-5.2-max'));
  });

  it('菜单首项标签写出解析结果，displayModelName 同口径', () => {
    const header = modelOptionsFor('codex', ['gpt-6.1-sol'])[0]!;
    expect(header.value).toBe('');
    expect(header.label).toBe('自动 · GPT 6.1 SOL');
    expect(displayModelName('codex', '', ['gpt-6.1-sol'])).toBe('GPT 6.1 SOL');
  });
});

describe('ModelMenu：SSR 结构', () => {
  const renderMenu = (
    provider: string,
    value: string,
    variant?: ModelPickerVariant,
    discovered?: readonly string[],
  ) =>
    renderToStaticMarkup(
      <ModelMenu
        provider={provider}
        value={value}
        onPick={() => {}}
        variant={variant}
        discovered={discovered}
      />,
    );

  it('列出本家档位，选中项 aria-checked=true', () => {
    const html = renderMenu('claude', 'opus');
    expect(html).toContain('role="menu"');
    expect(html).toContain('data-model-value="sonnet"');
    expect(html).toContain('data-model-value="opus"');
    expect(html).toContain('data-model-value="haiku"');
    // 选中项打勾：aria-checked 只应出现一次 true
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  it('空值时首项「自动」档被选中', () => {
    const html = renderMenu('claude', '');
    const at = html.indexOf('data-model-value=""');
    expect(at).toBeGreaterThan(-1);
    expect(html.slice(at - 200, at + 100)).toContain('aria-checked="true"');
  });

  /**
   * 2026-12-01 的删减：段标题、自定义输入框、「选用」按钮、两行说明文字全部下线。
   * 这一组就是防止它们被谁又加回来。
   */
  it('没有段标题（只剩一段时「Claude 本家」是多余的）', () => {
    for (const provider of PROVIDERS_WITH_MODELS) {
      const html = renderMenu(provider, '');
      expect(html).not.toContain('本家');
      expect(html).not.toContain('data-model-section');
    }
  });

  it('没有自定义模型名输入框与「选用」按钮', () => {
    const html = renderMenu('codex', '');
    expect(html).not.toContain('aria-label="自定义模型名"');
    expect(html).not.toContain('>选用</button>');
    expect(html).not.toContain('如 gpt-6.1-sol');
  });

  it('没有底部的清单说明文字', () => {
    const html = renderMenu('codex', '');
    expect(html).not.toContain('菜单优先列本机');
    expect(html).not.toContain('读不到时用内置兜底清单');
    expect(html).not.toContain('本机清单每次打开菜单时刷新');
  });

  it('未知厂商的菜单不空白：至少一项且没有多余文字', () => {
    const html = renderMenu('some-new-provider', '');
    expect(html).toContain('data-model-value=""');
    expect(html).not.toContain('自定义');
  });

  it('每项都带 data-model-value 与 role（便于点击断言与读屏）', () => {
    const html = renderMenu('gemini', '');
    const options = modelOptionsFor('gemini');
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(options.length);
    expect(html.match(/data-model-value=/g)).toHaveLength(options.length);
  });

  it('本机读到的档位出现在菜单里，带「本机」角标', () => {
    const html = renderMenu('codex', '', undefined, ['gpt-5.2-codex']);
    expect(html).toContain('data-model-value="gpt-5.2-codex"');
    expect(html).toContain('>本机</span>');
  });

  it('OpenCode 菜单里的免费档带「免费」角标', () => {
    const html = renderMenu('opencode', '');
    expect(html).toContain('>免费</span>');
  });

  it('顶部有搜索框（国产档位可能读回十几条）', () => {
    const html = renderMenu('claude', '');
    expect(html).toContain('aria-label="搜索模型"');
    expect(html).toContain('placeholder="搜索模型"');
  });
});

describe('AgentForm：模型选择器接线', () => {
  const renderForm = (model: string | null) =>
    renderToStaticMarkup(
      <I18nProvider>
        <AgentForm initial={AGENT(model)} onSave={async () => true} onCancel={() => {}} />
      </I18nProvider>,
    );

  it('触发器显示当前模型名（空值显示自动解析到的具体模型）', () => {
    const empty = renderForm(null);
    expect(empty).toContain('aria-label="模型：Fable，点击选择"');

    const chosen = renderForm('opus');
    expect(chosen).toContain('aria-label="模型：Opus，点击选择"');
  });

  it('清单外的模型名在触发器上原样回显（历史配置不能吞掉）', () => {
    const html = renderForm('gpt-6.1-sol');
    expect(html).toContain('aria-label="模型：gpt-6.1-sol，点击选择"');
  });

  it('字段标签是「Agent名 · 模型」，模型选择器内嵌在名称框里', () => {
    const html = renderForm(null);
    expect(html).toContain('>Agent名 · 模型</span>');
    // 分割线紧贴固定名称之后，右侧 flex-1 把剩余宽度整体交给模型选择器
    expect(html).toContain('flex min-w-0 flex-1 items-center border-l border-zh-line pl-1.5');
  });

  /**
   * 2026-12-01 用户截图反馈：厂商 LOGO 与名字固定写死、不支持修改删除；
   * 分割线向左移，把宽度让给「自动 · Fable 5.2 MAX Fast」这类稍长的模型名。
   */
  it('厂商名称是只读文本（无输入框、无改名入口），并带不可修改的悬停说明', () => {
    const html = renderForm(null);
    const at = html.indexOf('data-provider="claude"');
    const merged = html.slice(html.lastIndexOf('<span', at), html.indexOf('</label>', at));
    // 合并框里只有 LOGO、名称文本与模型下拉；没有任何输入框（也就无从改名 / 清空）
    expect(merged).not.toContain('<input');
    expect(merged).toContain('>Claude</span>');
    expect(merged).toContain('title="厂商与名称固定，不支持修改或删除"');
  });

  it('名称显示的是厂商目录名，而不是库里可能存在的旧别名', () => {
    const html = renderToStaticMarkup(
      <I18nProvider>
        <AgentForm
          initial={{ ...AGENT(null), name: 'Claude 架构师' }}
          onSave={async () => true}
          onCancel={() => {}}
        />
      </I18nProvider>,
    );
    const at = html.indexOf('data-provider="claude"');
    const merged = html.slice(html.lastIndexOf('<span', at), html.indexOf('</label>', at));
    expect(merged).toContain('>Claude</span>');
    expect(html).not.toContain('Claude 架构师');
  });

  it('分割线后才是模型选择器：模型名不再被 120px 上限截断', () => {
    const html = renderForm(null);
    const divider = html.indexOf('border-l border-zh-line pl-1.5');
    const picker = html.indexOf('aria-label="模型：Fable，点击选择"');
    expect(divider).toBeGreaterThan(-1);
    expect(picker).toBeGreaterThan(divider);
    // 内嵌触发器不再带 max-w-[120px]（那正是把长模型名挤成省略号的限制）
    expect(html).not.toContain('max-w-[120px]');
  });
});

describe('model-vendor：归属判定（菜单收窄的唯一口径）', () => {
  it('按命名约定判定厂商归属', () => {
    expect(modelVendorOf('anthropic/claude-sonnet-4-5')).toBe('anthropic');
    expect(modelVendorOf('gpt-5.2')).toBe('openai');
    expect(modelVendorOf('o3-mini')).toBe('openai');
    expect(modelVendorOf('gemini-2.5-pro')).toBe('google');
    expect(modelVendorOf('deepseek-v3.2')).toBe('deepseek');
    expect(modelVendorOf('composer-1')).toBe('cursor');
    expect(modelVendorOf('hunyuan-turbos')).toBe('domestic');
    expect(modelVendorOf('qwen3-coder')).toBe('domestic');
    // Grok 由 Cursor 直接提供（截图里的两条档位），单独成族，不乱归到别家
    expect(modelVendorOf('grok-4.7')).toBe('xai');
  });

  it('免费档识别与「只显示免费」的口径一致', () => {
    expect(isFreeModel('opencode/deepseek-v4.1-flash-free')).toBe(true);
    expect(isFreeModel('opencode/big-pickle')).toBe(true);
    expect(isFreeModel('opencode/glm-5')).toBe(false);
    expect(isDomesticModel('deepseek-v3.2')).toBe(true);
    expect(isDomesticModel('gpt-5.2')).toBe(false);
  });
});
