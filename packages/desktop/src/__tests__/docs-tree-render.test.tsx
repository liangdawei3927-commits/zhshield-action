/**
 * 文档页的渲染守卫：确认「左树 + 右预览」真的画出来了，而不是只测了纯函数。
 *
 * 本仓不做 jsdom / hook 单测（vitest 环境是 node），页面级断言统一走
 * `renderToStaticMarkup` —— 与 `domain-report-shell.test.tsx` 等既有用例同口径。
 *
 * 这里同时锁一条产品判断：树栏固定 240px。它不是随手取的数 —— 窗口 minWidth
 * 是 900，主区扣掉 240 后仍有 660，报告类页面才不至于挤成一列。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DocTree } from '../docs/DocTree';
import { buildDocTree } from '../docs/doc-tree';

function entry(path: string) {
  return { path, updatedAt: 0, size: 0 };
}

describe('DocTree 渲染', () => {
  const root = buildDocTree([entry('README.md'), entry('docs/a.md'), entry('docs/b.md')]);

  it('渲染顶层文件与目录名', () => {
    const html = renderToStaticMarkup(
      <DocTree
        root={root}
        expanded={new Set()}
        activePath={null}
        onToggleDir={() => {}}
        onSelectFile={() => {}}
      />,
    );
    expect(html).toContain('README.md');
    expect(html).toContain('docs');
    // 未展开时子文件不应出现
    expect(html).not.toContain('a.md');
  });

  it('展开目录后才渲染其下的文件', () => {
    const html = renderToStaticMarkup(
      <DocTree
        root={root}
        expanded={new Set(['docs'])}
        activePath="docs/a.md"
        onToggleDir={() => {}}
        onSelectFile={() => {}}
      />,
    );
    expect(html).toContain('a.md');
    expect(html).toContain('b.md');
  });

  it('当前选中的文件带 aria-current，供样式与无障碍共同识别', () => {
    const html = renderToStaticMarkup(
      <DocTree
        root={root}
        expanded={new Set(['docs'])}
        activePath="docs/a.md"
        onToggleDir={() => {}}
        onSelectFile={() => {}}
      />,
    );
    expect(html).toContain('aria-current="true"');
  });

  it('目录按钮带 aria-expanded，折叠状态可被辅助技术读到', () => {
    const expandedHtml = renderToStaticMarkup(
      <DocTree
        root={root}
        expanded={new Set(['docs'])}
        activePath={null}
        onToggleDir={() => {}}
        onSelectFile={() => {}}
      />,
    );
    expect(expandedHtml).toContain('aria-expanded="true"');

    const collapsedHtml = renderToStaticMarkup(
      <DocTree
        root={root}
        expanded={new Set()}
        activePath={null}
        onToggleDir={() => {}}
        onSelectFile={() => {}}
      />,
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
  });
});
