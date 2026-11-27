/**
 * Agent 竖栏「macOS Dock 式放大」契约（2026-11-26）。
 *
 * 要锁的不是「hover 会变大」这种一句话能说清的事，而是三条容易悄悄漂移的规格：
 *
 * 1. **连续衰减**：尺寸是「到指针的距离」的函数，不是 hover 布尔值。指针在两格
 *    之间移动时两边一起渐变，没有台阶；半径外的格子必须精确回到 1。
 * 2. **不裁切**：72px 竖栏 + overflow-y-auto 会裁掉放大后的文字标签与角标，
 *    所以只缩放 34px 图标本体，且峰值边长必须仍在 64px 格子里。
 * 3. **不与 Bounce 打架**：上一轮接的入场 / 按压弹跳也改 transform，若 Dock 层
 *    被挪成 `.zh-bounce` 的直接子级，会被 `.zh-bounce > *` 重写掉。这里从
 *    SSR 结构锁住它是「孙级」。
 *
 * node 环境无 DOM，pointermove 的连续映射无法自动化，只能锁纯函数 + 结构 +
 * 源码真源；手感仍需 dev 模式下实机滑过一遍。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { PROVIDER_CATALOG } from '../agent-chat/provider-catalog';
import {
  DOCK_CELL_PX,
  DOCK_FALLOFF_PX,
  DOCK_ICON_PX,
  DOCK_MAX_SCALE,
  dockScaleAt,
} from '../agent-chat/dock-magnify';

const SRC = join(import.meta.dirname, '..');

function railHtml(): string {
  return renderToStaticMarkup(
    <ProviderRail providersInGroup={[]} channels={[]} disabled={false} onAddProvider={() => {}} />,
  );
}

describe('Dock 放大曲线：连续、有界、脏值不放大', () => {
  it('正中心取峰值，半径外精确归 1，负距离按绝对值', () => {
    expect(dockScaleAt(0)).toBeCloseTo(DOCK_MAX_SCALE, 6);
    expect(dockScaleAt(DOCK_FALLOFF_PX)).toBe(1);
    expect(dockScaleAt(DOCK_FALLOFF_PX + 500)).toBe(1);
    expect(dockScaleAt(-24)).toBe(dockScaleAt(24));
  });

  it('严格单调递减：相邻那格被带动，隔一格完全不动', () => {
    const steps = [0, 8, 16, 32, 48, 64, 80, 96, 112, 128];
    for (let i = 1; i < steps.length; i += 1) {
      expect(dockScaleAt(steps[i - 1]!)).toBeGreaterThanOrEqual(dockScaleAt(steps[i]!));
    }
    // 中心间距 62+2=64px：邻居约 1.21x，隔一格（128px）回到 1
    expect(dockScaleAt(64)).toBeGreaterThan(1.15);
    expect(dockScaleAt(64)).toBeLessThan(DOCK_MAX_SCALE);
    expect(dockScaleAt(128)).toBe(1);
  });

  it('NaN / Infinity 一律按最保守的 1 处理', () => {
    expect(dockScaleAt(Number.NaN)).toBe(1);
    expect(dockScaleAt(Number.POSITIVE_INFINITY)).toBe(1);
    expect(dockScaleAt(Number.NEGATIVE_INFINITY)).toBe(1);
  });

  it('峰值边长仍落在格子里，放大不会撑破滚动容器被裁', () => {
    const grown = DOCK_ICON_PX * DOCK_MAX_SCALE;
    expect(grown).toBeLessThan(DOCK_CELL_PX);
    // 居中放大时左右各余 7.85px，角标（-4px）也在余量内
    expect((DOCK_CELL_PX - grown) / 2).toBeGreaterThan(4);
  });
});

describe('竖栏结构：Dock 层是 Bounce 的孙级', () => {
  it('每家格子各有 data-dock-item 与 zh-dock-icon，官方 LOGO 不丢', () => {
    const h = railHtml();
    // 按目录取数：目录新增 WorkBuddy 后这里曾写死 5 而假红
    expect(h.split('data-dock-item').length - 1).toBe(PROVIDER_CATALOG.length);
    expect(h.split('zh-dock-icon').length - 1).toBe(PROVIDER_CATALOG.length);
    for (const id of PROVIDER_CATALOG.map((p) => p.id)) {
      expect(h).toContain(`data-provider="${id}"`);
    }
  });

  it('上一轮 Bounce 弹跳仍是根按钮，且 Dock 图标不是它的直接子级', () => {
    const h = railHtml();
    expect(h.split('zh-bounce').length - 1).toBe(PROVIDER_CATALOG.length);
    expect(h.split('<button').length - 1).toBe(PROVIDER_CATALOG.length);
    const at = h.indexOf('zh-dock-icon');
    const seg = h.slice(h.lastIndexOf('<button', at), at);
    // button → slot span → icon span：会数到 2 个 `<span`，第二个正是 icon
    // 自身开标签（class 值在标签内、故被切片截断）。若哪天把 zh-dock-icon
    // 挪成 .zh-bounce 的直接子级，这里只剩 1，缩放会被 `.zh-bounce > *` 重写。
    expect(seg.split('<span').length - 1).toBe(2);
  });

  it('栏头底边线仍排在滚动容器之前，relative 没挤掉既有布局', () => {
    const h = railHtml();
    expect(h.indexOf('border-b')).toBeGreaterThanOrEqual(0);
    expect(h.indexOf('border-b')).toBeLessThan(h.indexOf('overflow-y-auto'));
    expect(h).toContain('relative flex flex-col items-center gap-0.5');
  });
});

describe('真源、跟手时长与无障碍', () => {
  it('组件复用同一份曲线，没有另写 keyframes / animation', () => {
    const rail = readFileSync(join(SRC, 'agent-chat/ProviderRail.tsx'), 'utf8');
    // 跟手逻辑已抽到 use-dock-magnify：曲线引用与行为契约都跟着搬过去，
    // 故这里改看它；ProviderRail 只负责把 hook 返回值接到 DOM 上。
    const dock = readFileSync(join(SRC, 'agent-chat/use-dock-magnify.ts'), 'utf8');
    expect(dock).toContain("from './dock-magnify'");
    expect(rail).not.toContain('@keyframes');
    expect(rail).not.toMatch(/animation:/);
    expect(dock).not.toContain('@keyframes');
    // 行为契约：滚动补偿、键盘焦点复用曲线、离开时复位，缺一项都会悄悄退化
    expect(dock).toContain('scrollTop');
    expect(dock).toContain('onFocusIn');
    // onPointerLeave={resetDock} 挂在列表容器上（已抽到 ProviderList），
    // 断言仍指向 ProviderRail，因为它是唯一的注册处。
    expect(rail).toContain('onPointerLeave={dock.resetDock}');
    // 进入时就得按当前位置算一次；只 measure 不 apply 会让「窗口恢复 / 触屏点入」
    // 停在鼠标压着图标却不放大的状态
    expect(rail).toContain('onPointerEnter={dock.onPointerIn}');
    expect(dock).toContain('onPointerMove(e);');
  });

  it('CSS 只有一条 transform 规则，带跟手/收起两档与 reduced-motion', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8');
    expect(css).toContain('.zh-dock-icon');
    expect(css).toContain('var(--dock-scale, 1)');
    expect(css).toContain("[data-dock-tracking='1']");
    expect(css).toContain('transition: transform 0.18s');
    expect(css).toContain('transition-duration: 0.05s');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    const block = css.slice(
      css.indexOf('.zh-dock-icon {'),
      css.indexOf("[data-dock-tracking='1']"),
    );
    expect(block, 'Dock 不该复制 Bounce 的入场 keyframes').not.toContain('animation');
    // 顶格定义主体规则的地方只能有一处；tracking / reduced-motion 里的
    // `.zh-dock-icon {` 是带前缀选择器的子串，用行首锚定排除掉
    expect([...css.matchAll(/^\.zh-dock-icon \{/gm)].length).toBe(1);
  });
});
