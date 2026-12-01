/**
 * Agent 页弹跳动作的「复用」契约（2026-11-26）。
 *
 * 主页的弹跳真源只有一个：`components/ui/Bounce.tsx` + `index.css` 的
 * `.zh-bounce` / `zh-bounce-enter` / `zh-bounce-pressed`（入场弹一次 + 按压
 * 快缩回弹，对齐 tianyin BouncePressable）。TopNav 的分类按钮就是这么用的。
 *
 * Agent 页侧边栏 LOGO 与输入卡片要用**同一套**，不许复制 keyframes 或
 * 另起一个 `animation:`。这类漂移不会被视觉测试抓到，只能从源码断言。
 *
 * node 环境无 DOM，按压交互无法自动化（usePress 靠 pointer 事件），
 * 这里只锁 SSR 能看见的部分：类名、容器层级、真源引用。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { ChatComposer } from '../agent-chat/ChatViews';
import { PROVIDER_CATALOG } from '../agent-chat/provider-catalog';

const SRC = join(import.meta.dirname, '..');

type ComposerProps = Parameters<typeof ChatComposer>[0];

const COMPOSER: ComposerProps = {
  agents: [],
  draft: '',
  mention: [],
  running: false,
  disabled: false,
  mode: 'exchange',
  permission: 'discuss',
  disclaimer: '',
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

function railHtml(): string {
  return renderToStaticMarkup(
    <ProviderRail providersInGroup={[]} channels={[]} disabled={false} onAddProvider={() => {}} />,
  );
}

function composerHtml(over: Partial<ComposerProps> = {}): string {
  return renderToStaticMarkup(<ChatComposer {...COMPOSER} {...over} />);
}

describe('Agent 页复用主页 Bounce 弹跳', () => {
  it('侧边栏每家 LOGO 都是带 zh-bounce 的按钮，官方图形与可点语义不丢', () => {
    const h = railHtml();
    // 每家一个 Bounce，SSR 初始态不会有 -pressed；按目录取数避免写死家数
    expect(h.split('zh-bounce').length - 1).toBe(PROVIDER_CATALOG.length);
    expect(h.split('<button').length - 1).toBe(PROVIDER_CATALOG.length);
    expect(h.split('（点击加入）').length - 1).toBe(PROVIDER_CATALOG.length);
    for (const id of PROVIDER_CATALOG.map((p) => p.id)) {
      expect(h).toContain(`data-provider="${id}"`);
    }
  });

  it('输入卡片带 zh-bounce，圆角卡片与内部控件层级不变', () => {
    const h = composerHtml();
    const card = h.indexOf('zh-bounce rounded-xl');
    const input = h.indexOf('<textarea');
    const send = h.indexOf('aria-label="发送"');
    expect(card).toBeGreaterThanOrEqual(0);
    expect(card).toBeLessThan(input);
    expect(input).toBeLessThan(send);
    // 焦点态提亮仍在：Bounce 的 transition 不能把 focus-within 效果吃掉。
    // 但只提亮边框本身，不再叠一圈 focus ring —— 那圈浅色 halo 会糊在呼吸边框外面。
    expect(h).toContain('focus-within:border-brand-400');
    expect(h).not.toContain('focus-within:ring');
  });

  it('写档危险色卡片同样复用弹跳，不因换皮丢掉动画', () => {
    const h = composerHtml({ permission: 'all' });
    expect(h).toContain('zh-bounce rounded-xl border border-danger-300');
    expect(h.split('zh-bounce').length - 1).toBe(1);
  });

  it('两处都引用同一个 Bounce 真源，没有另写 keyframes / animation', () => {
    for (const file of ['agent-chat/ProviderRail.tsx', 'agent-chat/ChatViews.tsx']) {
      const src = readFileSync(join(SRC, file), 'utf8');
      expect(src, `${file} 没有复用 Bounce`).toContain("from '../components/ui/Bounce'");
      expect(src, `${file} 私自写了 keyframes`).not.toContain('@keyframes');
      expect(src, `${file} 私自写了 animation`).not.toMatch(/animation:/);
    }
    const css = readFileSync(join(SRC, 'index.css'), 'utf8');
    expect(css).toContain('@keyframes zh-bounce-enter');
    expect(css).toContain('.zh-bounce-pressed');
  });
});
