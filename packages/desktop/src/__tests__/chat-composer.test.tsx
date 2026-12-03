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
 * 会话模式（交流 / 辩论 / 反驳）在输入区工具行，取代原「并发 / 串行」二档开关：
 * 后者描述的是调度方式，前者描述的才是「这一轮在干什么」。栏头侧由
 * `group-single-session.test.tsx` 反向断言不再出现。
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
import type { PendingAttachment } from '../agent-chat/chat-attachments';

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
  mode: 'exchange',
  permission: 'plan',
  // 默认规划档不再显示那行提示
  disclaimer: '',
  attachments: [],
  onDraft: () => {},
  onMention: () => {},
  onMode: () => {},
  onPermission: () => {},
  onSend: () => {},
  onStop: () => {},
  onConclude: () => {},
  onPickAttachment: () => {},
  onRemoveAttachment: () => {},
  onPreviewAttachment: () => {},
};

/**
 * 一枚待发附件。
 *
 * 注意 `path` 是**用户选中的源文件**（还没落盘）：落盘发生在发送时，
 * 所以这里的路径就是桌面 / 下载目录里那个文件的真实位置 ——
 * 「在不在项目内」的提示也是按这个路径算的。
 */
const ATTACH: PendingAttachment = {
  name: '设计稿.png',
  path: '/Users/me/Desktop/设计稿.png',
  size: 3 * 1024 * 1024,
  kind: 'image',
  previewUrl: 'data:image/png;base64,AAA',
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
  it('输入框、选人胶囊、发送按钮同属一张圆角卡片；规划档不再显示说明行', () => {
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
    expect(h).toContain('focus-within:border-brand-400');
  });

  it('卡片不挂 focus-within 焦点环：呼吸边框外侧不得再套第二圈灰边', () => {
    // 暗色主题里 brand-100 是 (24,55,50) 的灰绿，压在呼吸圈外面就是一圈脏边，
    // 还把里面的呼吸圈衬得发闷。卡片自己已经是一整圈边框，聚焦只提亮这一圈。
    for (const over of [{}, { permission: 'all' as const }]) {
      const h = html(over);
      expect(h).not.toContain('focus-within:ring');
      // 聚焦态仍在：靠边框色 brand-200 → brand-400 / danger-300 → danger-400 表达
      expect(h).toMatch(/focus-within:border-(brand|danger)-400/);
    }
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
    // 32×32 方块图标键（不是 220×56 的文字 CTA）
    expect(h).toContain('h-8 w-8 shrink-0');
    expect(buttonTag(h, 'aria-label="发送"')).not.toContain('px-3');
    expect(buttonTag(h, 'aria-label="发送"')).not.toContain('发送</');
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

  it('写档说明行是 11px 危险色 + 小图标；默认规划档不再占这一行', () => {
    const h = html({ permission: 'manual', disclaimer: '手动模式：每次改文件都先问你。' });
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

  it('讨论中不显示「发送」，换成可点的「收束」与「中止」两颗', () => {
    const busy = html({ draft: '在吗', running: true });
    // 发送整颗不渲染：讨论中点它没有任何用（`chat.running` 已挡住发送）
    expect(busy).not.toContain('aria-label="发送"');
    expect(busy).not.toContain('讨论中…');
    // 两颗都可点：收束保内容出结论，中止丢半截，语义不同不能合成一颗
    expect(buttonTag(busy, 'aria-label="收束本轮讨论"')).not.toContain('disabled=""');
    expect(buttonTag(busy, 'aria-label="中止本轮讨论"')).not.toContain('disabled=""');
    expect(busy).toContain('title="收束（停下论证，产出结论 / 分歧清单 / 下一步）"');
    expect(busy).toContain('title="中止（立刻停，不出结论）"');
    // 收束不是危险动作：不打断当前轮，配色走中性而不是 danger
    expect(buttonTag(busy, 'aria-label="收束本轮讨论"')).not.toContain('bg-danger-50');

    // 未选群：发送置灰，输入框也禁用
    const noGroup = html({ draft: '在吗', disabled: true });
    expect(noGroup).toMatch(SEND_DISABLED);
    expect(noGroup).toMatch(/<textarea[^>]*disabled=""/);
  });

  it('自定义 placeholder 仍然生效', () => {
    expect(html({ placeholder: '问点什么' })).toContain('placeholder="问点什么"');
  });
});

describe('输入区：会话模式（下拉）', () => {
  it('是一枚下拉触发器，排在发送之前，不再是四颗并排胶囊', () => {
    const h = html();
    const card = h.indexOf('rounded-xl');
    const trigger = h.indexOf('会话模式：交流');
    const send = h.indexOf('aria-label="发送"');
    expect(card).toBeLessThan(trigger);
    expect(trigger).toBeLessThan(send);
    // 单选下拉的通用标记；旧的四颗并排（role=group）不再出现
    expect(h).toContain('aria-haspopup="menu"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).not.toContain('role="group" aria-label="会话模式"');
  });

  it('默认交流态：触发器显示「交流」，收起时不渲染其他三档', () => {
    const h = html();
    expect(h).toContain('会话模式：交流，点击选择');
    expect(buttonTag(h, '会话模式：交流')).toContain('border-brand-200 bg-brand-50 text-brand-700');
    // 收起时菜单不渲染：辩论 / 反驳 / 执行 都不在初始态
    expect(h).not.toContain('role="menu"');
    expect(h).not.toContain('>辩论<');
    expect(h).not.toContain('>反驳<');
    expect(h).not.toContain('>执行<');
    // 旧二档文案不再出现
    expect(h).not.toContain('并发（同时回答）');
    expect(h).not.toContain('串行（互相反驳）');
    expect(h).not.toContain('bg-warning-50');
  });

  it('辩论态：触发器换成「辩论」，悬停说明要求漏洞给出反例/数据', () => {
    const h = html({ mode: 'debate' });
    expect(h).toContain('会话模式：辩论，点击选择');
    expect(h).toContain('当前辩论；点这里切换交流 / 辩论 / 反驳 / 执行');
    expect(h).not.toContain('会话模式：交流');
  });

  it('反驳态与执行态：触发器分别显示「反驳」「执行」，四档都能被选中回显', () => {
    expect(html({ mode: 'rebut' })).toContain('会话模式：反驳，点击选择');
    expect(html({ mode: 'execute' })).toContain('会话模式：执行，点击选择');
  });

  it('参谋单聊（solo）：模式胶囊与「收束」都不渲染，只留发送 / 中止', () => {
    // 模式只属于多模型讨论。参谋会话在主进程里一律回落成无模式
    // （`normalizeStaffMode` 的调用点见 chat.ts），留着胶囊等于给用户一个
    // 点了不生效的开关；「收束」对一对一对话只会产出一份凭空捏的三项结论。
    const idle = html({ solo: true });
    expect(idle).not.toContain('会话模式：');
    expect(idle).toContain('aria-label="发送"');

    const busy = html({ solo: true, running: true });
    expect(busy).not.toContain('收束本轮讨论');
    expect(buttonTag(busy, 'aria-label="中止本轮讨论"')).not.toContain('disabled=""');
    // 不 solo 时这两样照旧（群聊一侧不受影响）
    expect(html()).toContain('会话模式：交流');
    expect(html({ running: true })).toContain('收束本轮讨论');
  });
});

describe('输入区：运行模式下拉（默认规划模式）', () => {
  it('默认规划：选择器排在选人之前，卡片品牌色，菜单与确认条都不在初始态', () => {
    const h = html();
    expect(h).toContain('规划模式');
    expect(h).toContain('运行模式：规划模式，点击选择档位');
    expect(h.indexOf('运行模式：规划模式')).toBeLessThan(h.indexOf('让谁回答：所有Agent'));
    expect(h).toContain('border-brand-200 bg-zh-card');
    expect(h).not.toContain('border-danger-300 bg-zh-card');
    // 下拉与二次确认都是点击后才出现，SSR 初始态不该有
    expect(h).not.toContain('role="menu"');
    expect(h).not.toContain('role="alert"');
    expect(h).not.toContain('手动模式');
    expect(h).not.toContain('自动模式');
  });

  for (const [perm, label] of [
    ['manual', '手动模式'],
    ['auto', '自动模式'],
  ] as const) {
    it(`可写档「${label}」：整卡危险色、模式选择器仍可用，强制串行只在菜单说明里`, () => {
      const h = html({ permission: perm, mode: 'debate', disclaimer: `当前档位：${label}` });
      expect(h).toContain(`运行模式：${label}，点击选择档位`);
      expect(h).toContain('border-danger-300 bg-zh-card');
      expect(h).toContain(`当前档位：${label}`);
      // 写档必须把范围警示显示出来，不能因为默认档删了提示就一起丢掉
      expect(h).toContain('m-0 mt-2 flex items-center');
      expect(h).toContain('text-danger-700');
      // 模式是「这一轮在干什么」，写档只改调度（强制串行），不该锁死选择：
      // 触发器仍是可点的下拉，只是当前档回显为「辩论」
      expect(buttonTag(h, '会话模式：辩论')).not.toContain('disabled=""');
      expect(h).toContain('title="当前辩论；点这里切换交流 / 辩论 / 反驳 / 执行"');
    });
  }

  it('规划档不出现「强制串行」的说明', () => {
    expect(html()).not.toContain('强制串行');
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
    expect(buttonTag(h, '运行模式：规划模式')).toContain(TONE);
    expect(buttonTag(h, '让谁回答：所有Agent')).toContain(TONE);
    expect(buttonTag(h, '会话模式：交流')).toContain(TONE);
    // 恰好四处：三颗状态胶囊 + 附件「＋」（2026-11-30 用户要求 ＋ 也统一成同款底色）
    expect(countOf(h, TONE)).toBe(4);
  });

  it('可写模式态是危险色，不被常态色覆盖', () => {
    const h = html({ permission: 'manual', disclaimer: '当前档位：手动模式' });
    expect(buttonTag(h, '运行模式：手动模式')).toContain('bg-danger-50');
    expect(buttonTag(h, '运行模式：手动模式')).not.toContain(TONE);
  });

  it('模式触发器始终带品牌浅底（无论当前是哪一档），是当前档的回显', () => {
    for (const mode of ['exchange', 'debate', 'rebut', 'execute'] as const) {
      const tag = buttonTag(html({ mode }), '会话模式：');
      expect(tag).toContain(TONE);
    }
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
    /**
     * 三处消费方：栏头「管理Agent」（2026-11 从 ChatViews.tsx 拆到 AgentBar.tsx）、
     * 权限胶囊、@ 选择器。拆文件时这份清单要跟着搬 —— 否则这条用例会变成
     * 「检查一个已经不存在的消费方」，绿得毫无意义。
     */
    for (const file of [
      'AgentBar.tsx',
      'PermissionPicker.tsx',
      'MentionPicker.tsx',
      'ComposerAttachments.tsx',
    ]) {
      const src = readFileSync(join(SRC, 'agent-chat', file), 'utf-8');
      expect(src, `${file} 没引 pill-tone`).toContain("from './pill-tone'");
      // 拷贝一份就会在改主题色时漂移，且漂移的那颗在深色模式下最先露馅
      expect(src, `${file} 里又手写了一份色值`).not.toContain(
        'border-brand-200 bg-brand-50 text-brand-700',
      );
    }
  });
});

/**
 * 附件（＋ 号入口）。
 *
 * 锁五件事：
 * 1. **只有一个「＋」**，不再有「图片」「文件」两枚按钮 —— 分类对程序没有影响，
 *    让用户先分类只是多一步思考；
 * 2. ＋ 在工具行**最左**，紧挨在「只讨论」权限胶囊之前（离输入框最近）；
 * 3. 没选附件时整条附件区不渲染（不留空行把输入卡片顶高）；
 * 4. 选了附件后 chip 显示原名与尺寸，且带可删按钮；
 * 5. 只带附件、正文为空也能发送 ——「拍张图问这是什么」是真实用法。
 */
describe('输入区：附件', () => {
  it('只有一个 ＋ 号入口，排在最左（权限胶囊之前），不再是两枚文字按钮', () => {
    const h = html();
    const attach = h.indexOf('aria-label="添加附件"');
    const permission = h.indexOf('aria-label="运行模式：规划模式，点击选择档位"');
    const send = h.indexOf('aria-label="发送"');

    expect(attach).toBeGreaterThan(-1);
    // 工具行内最左：比权限胶囊更靠前
    expect(attach).toBeLessThan(permission);
    expect(permission).toBeLessThan(send);
    // 旧的「图片 / 文件」两枚入口不再存在
    expect(h).not.toContain('aria-label="添加图片"');
    expect(h).not.toContain('aria-label="添加文件"');
    // 2026-11-30 用户要求「＋ 改成和输入框其它三个按钮一样的背景色外圈」：
    // 现在 ++ 与权限/@/并发三颗胶囊同色（品牌浅底 + 品牌描边），不再是一颗中性灰点。
    const tag = buttonTag(h, 'aria-label="添加附件"');
    expect(tag).toContain('bg-brand-50');
    expect(tag).toContain('border-brand-200');
    expect(tag).toContain('text-brand-700');
    expect(tag).not.toContain('bg-zh-panel');
    // 底色变了不代表它变成「状态」：仍是动作，不带 aria-pressed
    expect(tag).not.toContain('aria-pressed');
  });

  it('没有附件时附件区整块不渲染', () => {
    expect(html()).not.toContain('待发送附件');
  });

  it('已选附件显示原名与尺寸，并带移除按钮', () => {
    const h = html({ attachments: [ATTACH] });
    expect(h).toContain('aria-label="待发送附件"');
    expect(h).toContain('设计稿.png');
    expect(h).toContain('3.0 MB');
    expect(h).toContain('aria-label="移除附件 设计稿.png"');
    // 图片给缩略图（data URL）
    expect(h).toContain('src="data:image/png;base64,AAA"');
  });

  it('缩略图是可点的按钮（用户 2026-11-30 报「点击无法查看」）', () => {
    // 缩略图只有 32px，看不清选得对不对；草稿还没发出去，也没法从消息区回看，
    // 所以点开大图是这一步唯一能自证的方式 —— 裸 <img> 没有 onClick 就是死图。
    const h = html({ attachments: [ATTACH] });
    const tag = buttonTag(h, 'aria-label="预览附件 设计稿.png"');
    expect(tag).toContain('<button');
    // 可点性也要能看出来：放大光标比只给 title 更早被察觉
    expect(tag).toContain('cursor-zoom-in');
  });

  it('项目外的附件标注出来（Agent 可能读不到），项目内不标', () => {
    // 桌面上的截图 vs 项目在 /Users/me/work/repo → 提示「项目外」
    expect(html({ attachments: [ATTACH], projectPath: '/Users/me/work/repo' })).toContain('项目外');
    // 选的是项目内的文件 → 不提示
    expect(html({ attachments: [ATTACH], projectPath: '/Users/me/Desktop' })).not.toContain(
      '项目外',
    );
    // 临时群聊没绑项目目录 → 不做任何提示（不是「项目外」）
    expect(html({ attachments: [ATTACH] })).not.toContain('项目外');
  });

  it('只有附件、正文为空也能发送；两者都空才禁用', () => {
    expect(html({ attachments: [ATTACH] })).not.toMatch(SEND_DISABLED);
    expect(html()).toMatch(SEND_DISABLED);
    // 讨论中仍然不能发（不能让第二批发给排队）：那一格已是暂停，没有发送键
    expect(html({ attachments: [ATTACH], running: true })).not.toContain('aria-label="发送"');
  });
});
