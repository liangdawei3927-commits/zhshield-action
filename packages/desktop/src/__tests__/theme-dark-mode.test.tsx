/**
 * 深色主题在聊天侧的自证（2026-11-25 晚）。
 *
 * 起因：用户发来一张深色模式截图 —— 「深色模式不正常」。截图里三处明显不对：
 *
 * 1. **Agent 气泡没有底色**。代码写的是 `rgb(var(--zh-card))`，而 `--zh-card`
 *    这个变量从来不存在（真实名字是 `--zh-bg-tertiary`）。CSS 变量未定义 ⇒
 *    整条 `background` 声明在计算值阶段失效 ⇒ 透明。浅色下看不出来（页面本来就是
 *    白的），深色下气泡就和背景糊在一起。
 * 2. **失败气泡是一块刺眼的浅粉**。`rgb(254 242 242)` / `rgb(185 28 28)` 是写死的
 *    浅色值，不随主题走。
 * 3. **一票菜单、输入框、按钮是白块**。`bg-white` 是 Tailwind 的 `#fff`，
 *    不是主题 token（`bg-zh-card` 才是）。
 *
 * 所以这里不测「有没有某个 class」，而是守四条真会翻车的规律：
 *
 * - 引用的 CSS 变量必须真的存在（第 1 条的根因，且**只能靠这条抓**）；
 * - 深色下四套语义色阶必须整阶反转（否则 `bg-x-50 text-x-700` 在深底上不成对）；
 * - 关键「字 / 底」配对的对比度达标（用 WCAG 公式算，不靠肉眼）；
 * - 聊天侧不许再出现写死的浅底与 `bg-white`。
 *
 * node 环境无 DOM，全部是对源码与 token 的静态分析 —— 这也正是它能覆盖
 * 两种主题的原因：主题切换是 CSS 变量层面的，不需要真跑浏览器。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CSS = readFileSync(join(SRC_DIR, 'index.css'), 'utf-8');

/**
 * 取出某个选择器块里**所有** `--zh-*: value;` 声明（不限于颜色三元组）。
 *
 * 早先只抓 `--zh-x: R G B;` 三元组，因为当时唯一要查的缺陷是「颜色 token 写错名」。
 * 但 token 里还有长度类（`--zh-header-nav-h: 60px`）、字体栈等非颜色值 ——
 * 判断「这个变量存不存在」时必须把它们算进去，否则引用一个真实存在的
 * 布局变量会被误报成未定义（2026-11-30 看图浮层踩到）。
 */
function declarationsOf(body: string): string[] {
  const names: string[] = [];
  for (const m of body.matchAll(/--(zh-[a-z0-9-]+)\s*:/g)) names.push(m[1] as string);
  return names;
}

/** 某个选择器块的声明体 */
function blockOf(selector: string): string {
  const at = CSS.indexOf(selector);
  expect(at, `index.css 里找不到 ${selector}`).toBeGreaterThan(-1);
  const start = CSS.indexOf('{', at) + 1;
  const end = CSS.indexOf('}', start);
  return CSS.slice(start, end);
}

/**
 * 取出某个选择器块里的 `--zh-x: R G B;` 三元组（浅色 `:root` / 深色 `[data-theme='dracula']`）。
 *
 * 只收颜色：对比度计算需要对三通道做算术，长度 / 字体栈塞进来会让 `luminance` 读出 NaN。
 */
function tokensOf(selector: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const m of blockOf(selector).matchAll(
    /--(zh-[a-z0-9-]+):\s*([0-9]+ [0-9]+ [0-9]+);/g,
  )) {
    map[m[1] as string] = m[2] as string;
  }
  return map;
}

const LIGHT = tokensOf(':root');
const DARK: Record<string, string> = { ...LIGHT, ...tokensOf("[data-theme='dracula']") };

/**
 * 所有已定义的 `--zh-*` 名字（颜色 + 长度 + 字体栈…），三个主题块合起来。
 *
 * 用于「引用了就必须定义」那条：它问的是**存在性**，不是颜色。
 */
const DEFINED = new Set<string>([
  ...declarationsOf(blockOf(':root')),
  ...declarationsOf(blockOf("[data-theme='dracula']")),
]);

/** 相对亮度（WCAG 2.1） */
function luminance(rgb: string): number {
  const [r, g, b] = rgb.split(' ').map(Number) as [number, number, number];
  const ch = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** 半透明前景压在实底上的实际颜色（两层都是 token 名） */
function blend(theme: Record<string, string>, fg: string, bg: string, alpha: number): string {
  const f = theme[fg]!.split(' ').map(Number);
  const b = theme[bg]!.split(' ').map(Number);
  return f.map((c, i) => Math.round(c * alpha + b[i]! * (1 - alpha))).join(' ');
}

/** 聊天侧源码（agent-chat + docs）：这一侧的配色由本文件守护 */
function chatSources(): { path: string; source: string }[] {
  const dirs = ['agent-chat', 'docs'];
  const out: { path: string; source: string }[] = [];
  for (const dir of dirs) {
    for (const name of readdirSync(join(SRC_DIR, dir))) {
      if (!name.endsWith('.tsx') && !name.endsWith('.ts')) continue;
      const path = join(SRC_DIR, dir, name);
      out.push({ path: `${dir}/${name}`, source: readFileSync(path, 'utf-8') });
    }
  }
  return out;
}

/**
 * 注释要剥掉再断言。
 *
 * 这些文件里到处是「曾用 `bg-white`」这类解释性注释 —— 不剥注释的话，
 * 记录历史的注释本身会把检查打成假红（本轮改动前踩过一次同类坑）。
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('主题 token：引用了就必须定义', () => {
  /** 这条是本轮报障的根因：`--zh-card` 从来没存在过，代码却一直在用 */
  it('聊天侧引用的每个 var(--zh-*) 都在 index.css 里有定义', () => {
    const undefinedRefs: string[] = [];
    for (const { path, source } of chatSources()) {
      for (const m of stripComments(source).matchAll(/var\(--(zh-[a-z0-9-]+)/g)) {
        if (!DEFINED.has(m[1] as string)) undefinedRefs.push(`${path}: --${m[1]}`);
      }
    }
    expect(undefinedRefs).toEqual([]);
  });

  /**
   * 自证这条检查**不是靠空集合过关**。
   *
   * `DEFINED` 早先只收颜色三元组，于是布局类 token（`--zh-header-nav-h: 60px`）
   * 会被误报成未定义；修法是改成收所有 `--zh-*` 声明。但放宽之后必须确认
   * 「真的没有的变量」仍会被抓到 —— 否则这条断言就退化成永远为真。
   * 这里用一个**必然不存在**的名字走同一条判定路径。
   */
  it('检查本身有效：不存在的变量会被判为未定义', () => {
    const probe = 'zz-definitely-absent';
    expect(DEFINED.has(probe)).toBe(false);
    // 颜色类与布局类都必须真的在集合里（两类各取一个代表）
    expect(DEFINED.has('zh-bg-primary')).toBe(true);
    expect(DEFINED.has('zh-header-nav-h')).toBe(true);
  });

  it('深色主题覆盖了四套语义色阶的「底纹档」与「文字档」', () => {
    // 底纹档 50/100/200 决定 `bg-x-50` 在深底上是不是一块白，文字档 700 决定字看不看得见
    const missing: string[] = [];
    for (const hue of ['danger', 'success', 'warning', 'info']) {
      for (const stop of ['50', '100', '200', '700']) {
        const key = `zh-${hue}-${stop}`;
        if (!tokensOf("[data-theme='dracula']")[key]) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
  });

  /** 深色阶必须「比浅色阶暗」（底纹档）—— 顺序反了就是又一块白 */
  it('深色底纹档比浅色暗，深色文字档比浅色亮', () => {
    const backs: [string, string][] = [];
    for (const hue of ['danger', 'success', 'warning', 'info']) {
      backs.push([`${hue}-50`, `${hue}-700`]);
    }
    for (const [bgKey, fgKey] of backs) {
      const lightBg = luminance(LIGHT[`zh-${bgKey}`]!);
      const darkBg = luminance(DARK[`zh-${bgKey}`]!);
      expect(darkBg, `--zh-${bgKey} 深色下没变暗`).toBeLessThan(lightBg);
      const lightFg = luminance(LIGHT[`zh-${fgKey}`]!);
      const darkFg = luminance(DARK[`zh-${fgKey}`]!);
      expect(darkFg, `--zh-${fgKey} 深色下没提亮`).toBeGreaterThan(lightFg);
    }
  });
});

/**
 * 关键配对：用户真正在读的那几组「字 / 底」。
 *
 * 只列深色 —— 浅色是既有设计，本轮不动它（并且浅色下选中行白字 4.14、
 * 时间是 2.83，本来就没到 AA，那是另一件事，改它等于改版式）。
 */
describe('深色下的对比度（WCAG，正文 ≥4.5 / 次要 ≥3）', () => {
  const pairs: { label: string; fg: string; bg: string; min: number }[] = [
    { label: 'AI 气泡正文', fg: 'zh-ink', bg: 'zh-bg-tertiary', min: 4.5 },
    { label: '失败气泡正文', fg: 'zh-danger-700', bg: 'zh-danger-50', min: 4.5 },
    { label: '失败标签（页面底）', fg: 'zh-danger-700', bg: 'zh-bg-primary', min: 4.5 },
    { label: '群名（卡片底）', fg: 'zh-ink', bg: 'zh-bg-tertiary', min: 4.5 },
    { label: '群预览（卡片底）', fg: 'zh-ink-2', bg: 'zh-bg-tertiary', min: 4.5 },
    { label: '选中群名（品牌色底）', fg: 'zh-text-on-brand', bg: 'zh-brand-600', min: 4.5 },
    { label: '缺失成员提示', fg: 'zh-warning-700', bg: 'zh-warning-50', min: 4.5 },
    { label: '删除确认警告块', fg: 'zh-danger-700', bg: 'zh-danger-100', min: 4.5 },
    { label: '停止按钮', fg: 'zh-danger-700', bg: 'zh-danger-50', min: 4.5 },
    { label: '群管理 按钮', fg: 'zh-brand-700', bg: 'zh-brand-50', min: 4.5 },
    { label: '输入框文字', fg: 'zh-ink', bg: 'zh-bg-tertiary', min: 4.5 },
    { label: '时间戳（卡片底）', fg: 'zh-muted', bg: 'zh-bg-tertiary', min: 3 },
  ];

  for (const p of pairs) {
    it(`${p.label} ≥ ${p.min}`, () => {
      expect(DARK[p.fg], `深色缺 ${p.fg}`).toBeDefined();
      expect(contrast(DARK[p.fg]!, DARK[p.bg]!)).toBeGreaterThanOrEqual(p.min);
    });
  }

  /** 半透明字：选中行的 11px 时间、行尾图标的 80% 白 */
  it('选中行时间（70% 白）≥3，行尾图标（80% 白）≥3', () => {
    const time = contrast(
      blend(DARK, 'zh-text-on-brand', 'zh-brand-600', 0.7),
      DARK['zh-brand-600']!,
    );
    const icons = contrast(
      blend(DARK, 'zh-text-on-brand', 'zh-brand-800', 0.8),
      DARK['zh-brand-800']!,
    );
    expect(time).toBeGreaterThanOrEqual(3);
    expect(icons).toBeGreaterThanOrEqual(3);
  });
});

/**
 * 第二轮（本轮）：把同一类毛病从聊天侧扩到**用户也会开深色看的页面**。
 *
 * 第一批只治了聊天侧，但 `bg-white` 在别的页面里还留着 —— 备份中心的四个
 * 下拉/输入框、领域评分卡、报告浮按钮、Agent 工作区回退按钮、群头像角标。
 * 这些在浅色下全是「正常的一点白」，切到深色就是一块块白斑，一眼就能看出没做主题。
 *
 * 这里只锁「已经修过的文件」，不做全仓一刀切 —— 侧栏开关的白色圆钮
 * （`bg-white translate-x-4`）本来就是设计，误伤它会改坏交互观感。
 */
describe('深色：修过的页面不许退回写死浅色', () => {
  const FIXED = [
    'pages/backup-parts.tsx',
    'components/DomainScoreCard.tsx',
    'components/business/ReportShell.tsx',
    'components/layout/agent-workspace.tsx',
    'agent-chat/ProviderRail.tsx',
  ];

  it('没有实心 bg-white（带透明度的 /45 高光不在此列）', () => {
    const offenders: string[] = [];
    for (const path of FIXED) {
      const code = stripComments(readFileSync(join(SRC_DIR, path), 'utf-8'));
      for (const m of code.matchAll(/bg-white(?![-\w/])/g)) {
        offenders.push(`${path}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('没有写死的浅色 rgb()（三通道全 ≥180 = 深底上一定是白斑）', () => {
    const offenders: string[] = [];
    for (const path of FIXED) {
      const code = stripComments(readFileSync(join(SRC_DIR, path), 'utf-8'));
      for (const m of code.matchAll(/rgb\((\d{1,3}) (\d{1,3}) (\d{1,3})\)/g)) {
        const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (r >= 180 && g >= 180 && b >= 180) offenders.push(`${path}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  /** 「多Agent核实」的按钮与提示词模板必须走语义 token，不写死颜色 */
  it('核实入口与模板走 token，不写死颜色', () => {
    const code = stripComments(
      readFileSync(join(SRC_DIR, 'agent-verify/verify-logic.ts'), 'utf-8'),
    );
    // 提示词里没有任何 UI，不该出现颜色字面量（出现即说明有人往里塞了展示逻辑）
    expect(code).not.toMatch(/rgb\(\d/);
  });
});

describe('聊天侧不再写死浅色', () => {
  it('没有 bg-white（白块），也没有写死的浅底 rgb()', () => {
    const offenders: string[] = [];
    for (const { path, source } of chatSources()) {
      const code = stripComments(source);
      if (/bg-white/.test(code)) offenders.push(`${path}: bg-white`);
      // 三通道都 ≥180 = 一定是浅色/近白；深色主题下它一定是块白斑
      for (const m of code.matchAll(/rgb\((\d{1,3}) (\d{1,3}) (\d{1,3})\)/g)) {
        const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (r >= 180 && g >= 180 && b >= 180) offenders.push(`${path}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('失败态与提示态走语义色（不再出现难看的裸红裸黄）', () => {
    // 气泡与尾部在 `MessageBubble.tsx`：`MessageStream.tsx` 现在只负责
    // 「按轮串起来 + 接任务卡」，颜色不在它那里，判据要跟着实现走
    const stream = readFileSync(join(SRC_DIR, 'agent-chat/MessageBubble.tsx'), 'utf-8');
    expect(stream).toContain('rgb(var(--zh-danger-50))');
    expect(stream).toContain('rgb(var(--zh-danger-700))');
    // 气泡卡片底走「第三层背景」（卡片），这个名字才是真的
    expect(stream).toContain('rgb(var(--zh-bg-tertiary))');
    expect(stream).not.toContain('var(--zh-card)');
  });
});
