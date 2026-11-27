/**
 * 多份文档同时打开 + 每枚标签带 ×（2026-11-26 用户要求）。
 *
 * 原话：「添加文档后应该在每个文档后面添加叉号可以点击直接关闭，同时支持打开
 * 多份文档，显示多份文档后方便选择要关闭的文档。」
 *
 * 分三层守：
 *   1) 纯逻辑（顺序 / 关掉当前篇接谁 / 同名标签怎么区分）—— 这是唯一会算错的部分；
 *   2) 标签条渲染（× 的可读名、当前项标记）—— node 环境无 DOM，只能结构断言；
 *   3) 接线（关掉最后一枚 ⇒ 回对话流）—— 读源码，因为点击在 SSR 里发不出来。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { I18nProvider } from '../i18n';
import { DocTabs } from '../docs/DocTabs';
import { closeDoc, openDoc, tabLabel } from '../docs/doc-tabs-logic';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

const A = 'docs/001-架构总览.md';
const B = 'docs/002-接口约定.md';
const C = 'docs/003-发布流程.md';

describe('标签集：打开与关闭的顺序', () => {
  it('再点一次已打开的那篇：不产生第二个标签（只是切过去）', () => {
    expect(openDoc([A, B], A)).toEqual([A, B]);
  });

  it('新打开的一律追加到末尾（标签顺序 = 打开顺序）', () => {
    expect(openDoc([A], B)).toEqual([A, B]);
  });

  it('关掉的不是当前那篇：选中项不动', () => {
    expect(closeDoc([A, B, C], B, A)).toEqual({ paths: [B, C], active: B });
  });

  it('关掉当前那篇：接右边那篇（视线自然往右落）', () => {
    expect(closeDoc([A, B, C], B, B)).toEqual({ paths: [A, C], active: C });
  });

  it('关掉当前那篇且它是最后一枚：接左边那篇', () => {
    expect(closeDoc([A, B], B, B)).toEqual({ paths: [A], active: A });
  });

  it('关掉唯一一篇：选中回到 null', () => {
    expect(closeDoc([A], A, A)).toEqual({ paths: [], active: null });
  });

  it('关一个本来就不在列表里的路径：原样返回（幂等，不误伤相邻项）', () => {
    expect(closeDoc([A, B], A, 'docs/ghost.md')).toEqual({ paths: [A, B], active: A });
  });
});

describe('标签名：默认文件名，撞名才补目录', () => {
  it('默认只显示文件名', () => {
    expect(tabLabel(A)).toBe('001-架构总览.md');
    expect(tabLabel(A, [A, B])).toBe('001-架构总览.md');
  });

  it('同名不同目录：补一级父目录来区分', () => {
    const all = ['docs/README.md', 'src/README.md'];
    expect(tabLabel('docs/README.md', all)).toBe('docs/README.md');
    expect(tabLabel('src/README.md', all)).toBe('src/README.md');
  });

  it('连父目录也同名：退回完整路径（宁可长，也不能两枚一样的）', () => {
    const all = ['x/docs/a.md', 'y/docs/a.md'];
    expect(tabLabel('x/docs/a.md', all)).toBe('x/docs/a.md');
    expect(tabLabel('y/docs/a.md', all)).toBe('y/docs/a.md');
  });

  it('顶层同名文件没有父目录可补：退回完整路径', () => {
    expect(tabLabel('a.md', ['a.md', 'docs/a.md'])).toBe('a.md');
    expect(tabLabel('docs/a.md', ['a.md', 'docs/a.md'])).toBe('docs/a.md');
  });
});

describe('标签条渲染', () => {
  const html = render(
    <DocTabs paths={[A, B]} activePath={B} onSelect={() => {}} onClose={() => {}} />,
  );

  it('每篇一枚标签，正文仍是当前那篇', () => {
    expect(html).toContain('001-架构总览.md');
    expect(html).toContain('002-接口约定.md');
    expect(html.match(/role="tab"/g)?.length).toBe(2);
  });

  it('每枚标签后面都有 ×，且 × 带「关哪一篇」的可读名', () => {
    expect(html).toContain('aria-label="关闭：001-架构总览.md"');
    expect(html).toContain('aria-label="关闭：002-接口约定.md"');
    // × 不是字符而是 svg 的叉，避免和文件名里的字混在一起
    expect(html).toContain('M6 6l12 12M18 6L6 18');
    expect(html).not.toContain('>×<');
  });

  it('只有当前那篇是选中态（切换时高亮跟着走）', () => {
    expect(html.match(/aria-selected="true"/g)?.length).toBe(1);
    expect(html.match(/aria-selected="false"/g)?.length).toBe(1);
  });

  it('全路径挂在 title 上：标签名被截断时仍能确认是哪一篇', () => {
    expect(html).toContain(`title="${A}"`);
    expect(html).toContain(`title="${B}"`);
  });

  it('没有打开的文档时整条不渲染（不留一条空标签条）', () => {
    expect(render(<DocTabs paths={[]} activePath={null} onSelect={() => {}} onClose={() => {}} />)).toBe(
      '',
    );
  });
});

describe('接线：标签条在栏头那一行，关掉最后一枚回对话流', () => {
  const src = readFileSync(resolve(SRC, 'docs/DocReader.tsx'), 'utf-8');

  it('关的是最后一篇时才调 onClose（还开着别的就留在阅读区）', () => {
    expect(src).toMatch(/const last = docs\.openPaths\.length <= 1;/);
    expect(src).toMatch(/if \(last\) onClose\(\);/);
  });

  it('标签条只渲染一次，且在栏头里（2026-11-26 搬进顶部导航，不再自占一行）', () => {
    expect(src.match(/<DocTabs/g)?.length).toBe(1);
    // 同一行：栏头容器（PANEL_HEADER）之后紧接标签条
    expect(src.indexOf('{PANEL_HEADER}')).toBeGreaterThan(-1);
    expect(src.indexOf('<DocTabs')).toBeGreaterThan(src.indexOf('{PANEL_HEADER}'));
    // 行尾是「回聊天」图标，不再有文字版「返回对话」按钮
    expect(src.indexOf('<ViewToggle')).toBeGreaterThan(src.indexOf('<DocTabs'));
    expect(src).toContain('<ViewToggle to="chat"');
    expect(src).not.toContain('{t(\'docs.backToChat\')}');
  });
});
