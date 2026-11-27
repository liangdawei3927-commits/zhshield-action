/**
 * 输入区视觉规格回归（2026-11-25）。
 *
 * 背景：输入区原来把全站 CTA 的 `PrimaryButton`（220×56 渐变胶囊）当发送键，
 * 与带边框的 textarea 并排，上面再叠一行「让谁说」筛选器、下面挂一行黑字免责声明 ——
 * 四个元素三种圆角、互不同框。重设计后收进一张圆角卡片：上半裸输入、下半工具行。
 *
 * 这条用例锁的是**结构规格**，不是像素：node 环境无 DOM，用 `renderToStaticMarkup`
 * 断言容器层级、尺寸类、文案位置与禁用态，避免「改了样式但把交互改坏了」。
 *
 * 发言模式（并发 / 串行）原在群名栏头，2026-11-25 按「功能属于输入框」归入工具行，
 * 栏头侧由 `group-single-session.test.tsx` 反向断言不再出现。
 *
 * 「让谁说」那一排胶囊也已收成单个 `@` 下拉（默认所有Agent），
 * 展开后的菜单由 `mention-picker.test.tsx` 覆盖 —— SSR 渲不出展开态，只能分开测。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatComposer } from '../agent-chat/ChatViews';
import type { ChatAgent } from '../agent-chat/chat-core';

/** 源码目录，用来做「常量只有一份」这类静态校验 */
const SRC = join(import.meta.dirname, '..');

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

type ComposerProps = Parameters<typeof ChatComposer>[0];

const BASE: ComposerProps = {
  agents: AGENTS,
  draft: '',
  mention: [],
  running: false,
  disabled: false,
  serial: false,
  permission: 'discuss',
  // 默认只讨论档不再显示那行提示
  disclaimer: '',
  onDraft: () => {},
  onMention: () => {},
  onToggleSerial: () => {},
  onPermission: () => {},
  onSend: () => {},
};

function html(over: Partial<ComposerProps> = {}): string {
  return renderToStaticMarkup(<ChatComposer {...BASE} {...over} />);
}

const SEND_DISABLED = /<button[^>]*disabled=""[^>]*aria-label="发送"/;

/**
 * 取出含某段文案的那个 `<button>` 标签。
 * 工具行现在有多个同款 24px 胶囊，`border-zh-line bg-white` 这类色值
 * 在整份 HTML 里会出现多次，必须按按钮边界判断，不能对全文做 not.toContain。
 */
function buttonTag(h: string, marker: string): string {
  const at = h.indexOf(marker);
  const start = h.lastIndexOf('<button', at);
  return h.slice(start, h.indexOf('>', start) + 1);
}

describe('输入区：单一卡片容器', () => {
  it('输入框、选人胶囊、发送按钮同属一张圆角卡片；只讨论档不再显示说明行', () => {
    const h = html();
    const card = h.indexOf('rounded-xl');
    const input = h.indexOf('<textarea');
    const send = h.indexOf('aria-label="发送"');

    expect(card).toBeGreaterThanOrEqual(0);
    expect(card).toBeLessThan(input);
    expect(input).toBeLessThan(send);
    // 说明行整段不渲染：既不显示那句文案，也不留空的 <p> 占一行高度
    expect(h).not.toContain('不自动改任何文件');
    expect(h).not.toContain('m-0 mt-2 flex items-center');
    expect(h).toContain('focus-within:ring-2');
    expect(h).toContain('focus-within:border-brand-400');
  });

  it('textarea 是卡片内的裸输入：无边框、透明底、两行', () => {
    const h = html();
    expect(h).toContain('border-0 bg-transparent');
    expect(h).toContain('rows="2"');
    expect(h).toContain('aria-label="消息内容"');
    expect(h).not.toContain('rounded-md border border-zh-line bg-white');
  });

  it('不再复用全站 220×56 的 CTA 大按钮', () => {
    const h = html();
    expect(h).not.toContain('w-[220px]');
    expect(h).not.toContain('h-14');
    expect(h).not.toContain('text-base');
    expect(h).toContain('h-8 shrink-0');
    expect(h).toContain('aria-label="发送"');
  });
});

describe('输入区：工具行', () => {
  it('不再显示快捷键提示，placeholder 保持精简', () => {
    const h = html();
    expect(h).toContain('placeholder="说点什么…"');
    expect(h).not.toContain('Enter 发送');
    expect(h).not.toContain('Shift+Enter');
    expect(h).not.toContain('（Enter 发送');
  });

  it('「让谁说」多选行已收成单个 @ 选择器，默认所有Agent', () => {
    const h = html();
    // 旧形态整行不在了：没有「让谁说」标签，也没有「所有人」胶囊
    expect(h).not.toContain('让谁说');
    expect(h).not.toContain('所有人');
    // 只剩一枚下拉按钮，收起态
    expect(h).toContain('所有Agent');
    expect(h).toContain('aria-haspopup="menu"');
    expect(h).toContain('aria-expanded="false"');
    // 收起时不该渲染菜单项（菜单是展开后才有）
    expect(h).not.toContain('role="menu"');
  });

  it('指定某一家时按钮换成它的名字，不再是「所有Agent」', () => {
    const h = html({ mention: ['claude'] });
    expect(h).toContain('让谁回答：Claude');
    expect(h).not.toContain('所有Agent');
    // 三颗胶囊都带品牌浅底后，「指定某一家」靠更深一档的底 + 实描边区分
    expect(h).toContain('border-brand-600 bg-brand-100 text-brand-700');
  });

  it('写档说明行是 11px 危险色 + 小图标；默认只讨论档不再占这一行', () => {
    const h = html({ permission: 'docs', disclaimer: '已允许改文档：仅文档文件。' });
    expect(h).toContain('text-[11px] leading-relaxed text-danger-700');
    expect(h).toContain('m-0 mt-2 flex items-center');
    expect(h).not.toContain('opacity-80');
    expect(h).not.toContain('text-[12px] text-zh-ink m-0');
    expect(html()).not.toContain('m-0 mt-2 flex items-center');
  });
});

describe('输入区：发送状态', () => {
  it('空草稿不能发送，输入后可发送', () => {
    expect(html()).toMatch(SEND_DISABLED);
    expect(html({ draft: '   ' })).toMatch(SEND_DISABLED);
    expect(html({ draft: '这个方案如何' })).not.toMatch(SEND_DISABLED);
  });

  it('讨论中与未选群时都不能发送，且文案切到「讨论中…」', () => {
    const busy = html({ draft: '在吗', running: true });
    expect(busy).toMatch(SEND_DISABLED);
    expect(busy).toContain('讨论中…');
    expect(busy).not.toContain('发送</button>');

    const noGroup = html({ draft: '在吗', disabled: true });
    expect(noGroup).toMatch(SEND_DISABLED);
    expect(noGroup).toMatch(/<textarea[^>]*disabled=""/);
  });

  it('自定义 placeholder 仍然生效', () => {
    expect(html({ placeholder: '问点什么' })).toContain('placeholder="问点什么"');
  });
});

describe('输入区：发言模式开关（从栏头迁入）', () => {
  it('模式按钮在卡片工具行里，排在发送之前', () => {
    const h = html();
    const card = h.indexOf('rounded-xl');
    const mode = h.indexOf('并发（同时回答）');
    const send = h.indexOf('aria-label="发送"');
    expect(card).toBeLessThan(mode);
    expect(mode).toBeLessThan(send);
    expect(h).toContain('aria-pressed="false"');
    expect(h).toContain('title="当前并发：各家同时回答，一轮耗时取决于最慢那家"');
  });

  it('并发态：与选人胶囊同高的 24px 胶囊、与管理Agent同款品牌浅底、带图标', () => {
    const h = html();
    expect(h).toContain('h-6 shrink-0');
    // 底色走主题 token（`bg-brand-50` 在深色主题另有取值），不是写死颜色：
    // 写死浅底在深色模式下就是一块白斑（2026-11-25 用户报障的那一类）
    expect(buttonTag(h, '并发（同时回答）')).toContain('border-brand-200 bg-brand-50 text-brand-700');
    expect(h).toContain('aria-hidden="true"');
    expect(h).not.toContain('串行（互相反驳）');
    expect(h).not.toContain('bg-warning-50');
  });

  it('串行态：暖色强调，状态、文案与悬停说明同步切换', () => {
    const h = html({ serial: true });
    const tag = buttonTag(h, '串行（互相反驳）');
    expect(tag).toContain('bg-warning-50');
    expect(tag).toContain('aria-pressed="true"');
    expect(tag).not.toContain('border-zh-line bg-white');
    expect(h).toContain('title="当前串行：后发言者能看到前者并反驳，但一轮更慢"');
    expect(h).not.toContain('并发（同时回答）');
  });
});

describe('输入区：写权限下拉（默认只讨论）', () => {
  it('默认只讨论：选择器排在选人之前，卡片品牌色，菜单与确认条都不在初始态', () => {
    const h = html();
    expect(h).toContain('只讨论');
    expect(h).toContain('写权限：只讨论，点击选择档位');
    expect(h.indexOf('写权限：只讨论')).toBeLessThan(h.indexOf('让谁回答：所有Agent'));
    expect(h).toContain('border-brand-200 bg-zh-card');
    expect(h).not.toContain('border-danger-300 bg-zh-card');
    // 下拉与二次确认都是点击后才出现，SSR 初始态不该有
    expect(h).not.toContain('role="menu"');
    expect(h).not.toContain('role="alert"');
    expect(h).not.toContain('改文档');
    expect(h).not.toContain('全允许');
  });

  for (const [mode, label] of [
    ['docs', '改文档'],
    ['code', '改代码'],
    ['all', '全允许'],
  ] as const) {
    it(`写档「${label}」：整卡危险色、按钮换文案、模式开关锁成串行`, () => {
      const h = html({ permission: mode, disclaimer: `当前档位：${label}` });
      expect(h).toContain(`写权限：${label}，点击选择档位`);
      expect(h).toContain('border-danger-300 bg-zh-card');
      expect(h).toContain('串行（写权限固定）');
      expect(h).toContain('title="允许修改文件时自动串行：避免多家同时改同一工作区"');
      expect(h).not.toContain('并发（同时回答）');
      expect(h).toContain(`当前档位：${label}`);
      // 写档必须把范围警示显示出来，不能因为默认档删了提示就一起丢掉
      expect(h).toContain('m-0 mt-2 flex items-center');
      expect(h).toContain('text-danger-700');
      expect(buttonTag(h, '串行（写权限固定）')).toContain('disabled=""');
    });
  }

  it('只讨论档下模式按钮可点，不与自动串行矛盾', () => {
    expect(html()).not.toContain('串行（写权限固定）');
    expect(buttonTag(html(), '并发（同时回答）')).not.toContain('disabled=""');
  });
});

/**
 * 2026-11-26 用户要求：「给输入框底部的三个胶囊按钮添加一个像管理Agent的背景颜色」。
 *
 * 锁两件事：
 *  1. 三颗**中性**胶囊（权限档位 / @ 选人 / 并发）用的是同一份品牌浅底 ——
 *     字符串来自 `pill-tone.ts` 的 `BRAND_PILL_TONE`，栏头「管理Agent」也引它，
 *     所以这里数次数就等于锁「四处不会漂移」；
 *  2. 危险（写权限）与警告（串行）**不许**被染成这个常态色 —— 一旦并进来，
 *     「当前能改文件」这件事在余光里就消失了。
 */
describe('输入区：三颗胶囊统一品牌浅底（与管理Agent同款）', () => {
  const TONE = 'border-brand-200 bg-brand-50 text-brand-700';
  const countOf = (h: string, s: string) => h.split(s).length - 1;

  it('默认态三颗都在，且都带同款底色', () => {
    const h = html();
    expect(buttonTag(h, '写权限：只讨论')).toContain(TONE);
    expect(buttonTag(h, '让谁回答：所有Agent')).toContain(TONE);
    expect(buttonTag(h, '并发（同时回答）')).toContain(TONE);
    // 恰好三处：多一处说明有人把常态色用到了别的按钮上
    expect(countOf(h, TONE)).toBe(3);
  });

  it('写权限态是危险色，不被常态色覆盖', () => {
    const h = html({ permission: 'docs', disclaimer: '当前档位：改文档' });
    expect(buttonTag(h, '写权限：改文档')).toContain('bg-danger-50');
    expect(buttonTag(h, '写权限：改文档')).not.toContain(TONE);
  });

  it('串行态是警告色，不被常态色覆盖', () => {
    const h = html({ serial: true });
    expect(buttonTag(h, '串行（互相反驳）')).toContain('bg-warning-50');
    expect(buttonTag(h, '串行（互相反驳）')).not.toContain(TONE);
  });

  it('「指定某一家」比常态色更深一档，范围收窄的信号没丢', () => {
    const h = html({ mention: ['claude'] });
    const tag = buttonTag(h, '让谁回答：Claude');
    expect(tag).toContain('bg-brand-100');
    expect(tag).toContain('border-brand-600');
    expect(tag).not.toContain(TONE);
  });
});

describe('品牌浅底：只有 pill-tone 一份定义', () => {
  it('三处消费方都 import 常量，源码里不再有第二份字面量', () => {
    for (const file of ['ChatViews.tsx', 'PermissionPicker.tsx', 'MentionPicker.tsx']) {
      const src = readFileSync(join(SRC, 'agent-chat', file), 'utf-8');
      expect(src, `${file} 没引 pill-tone`).toContain("from './pill-tone'");
      // 拷贝一份就会在改主题色时漂移，且漂移的那颗在深色模式下最先露馅
      expect(src, `${file} 里又手写了一份色值`).not.toContain(
        'border-brand-200 bg-brand-50 text-brand-700',
      );
    }
  });
});
