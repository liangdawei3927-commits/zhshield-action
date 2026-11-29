/**
 * 「选中正文的几行 → 剪贴板里的定位串」整条链路。
 *
 * 前面几组用例各测一层（行号映射 / 选区换算 / 定位串构造），但把三层接起来时仍有
 * 两处只有连接处才会暴露的问题，所以这组用例直接走完整链路：
 *
 * 1. **渲染出的属性名要与解析层、选区层用的是同一个常量**。`data-line-start`
 *    在三处各写一遍字面量，任何一处打错都不会有测试变红 —— 只会表现为
 *    「选中了但工具条不弹」，难查。
 * 2. **块上的行号必须真的落进复制出去的定位串里**。哪怕前面都对，
 *    `DocReader` 若把 `span` 拼错（例如传成了块序号），定位串照样生成，
 *    只是行号指向别处 —— 那是这类功能最难发现的失效方式。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseMarkdown } from '../docs/md-blocks';
import { MarkdownView } from '../docs/MarkdownView';
import { buildDocLocator, scanDocForInjection } from '../docs/doc-path-ref';
import {
  LINE_END_ATTR,
  LINE_START_ATTR,
  nearestLineSpan,
  selectionLineSpan,
} from '../docs/selection-to-range';

/**
 * 从 SSR 出的 HTML 里取出某个元素的起止行号（模拟浏览器读 DOM）。
 *
 * `marker` 必须是**该元素自己的开标签**（例如 `<li class=`），而不是块里的文字：
 * 按文字往前找会找到外层容器的标签 —— 文字所在的最小元素未必是带行号那个。
 */
function spanOfTag(html: string, marker: string): { start: number; end: number } | null {
  const at = html.indexOf(marker);
  if (at === -1) return null;
  const window = html.slice(at, at + 400);
  const get = (name: string): string | null =>
    new RegExp(`${name}="([^"]*)"`).exec(window)?.[1] ?? null;
  const s = Number(get(LINE_START_ATTR));
  const e = Number(get(LINE_END_ATTR));
  return Number.isFinite(s) && Number.isFinite(e) ? { start: s, end: e } : null;
}

describe('链路：解析 → 渲染出 data-line → 选区 → 消息', () => {
  const MD = [
    '---', // 1
    'title: 设计', // 2
    '---', // 3
    '# 背景', // 4
    '', // 5
    '第一段说明。', // 6
    '第二段说明。', // 7
    '', // 8
    '- 甲', // 9
    '- 乙', // 10
    '', // 11
    '收尾段落。', // 12
  ].join('\n');

  it('渲染属性用的常量与选区层一致（三写字面量的漂移在这里红灯）', () => {
    const html = renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(MD)} />);
    expect(html).toContain(`${LINE_START_ATTR}="`);
    expect(html).toContain(`${LINE_END_ATTR}="`);
  });

  it('带 front matter 的文档：块上行号是原文件行号', () => {
    const html = renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(MD)} />);
    // 「# 背景」在原文第 4 行
    expect(spanOfTag(html, '<h1')).toEqual({ start: 4, end: 4 });
    // 段落跨第 6–7 行
    expect(spanOfTag(html, '<p class')).toEqual({ start: 6, end: 7 });
    // 列表外层覆盖两项
    expect(spanOfTag(html, '<ul')).toEqual({ start: 9, end: 10 });
    // 第一项只占第 9 行
    expect(spanOfTag(html, '<li')).toEqual({ start: 9, end: 9 });
  });

  it('选中段落 → 定位串里写的是这个块的原文行号', () => {
    const html = renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(MD)} />);
    const span = spanOfTag(html, '<p class');
    expect(span).toEqual({ start: 6, end: 7 });

    const locator = buildDocLocator({ path: 'docs/design.md', range: span! });
    // 行号真的进了定位串，且是原文件口径（6-7 而不是 3-4）
    expect(locator).toBe('docs/design.md:6-7');
    // 仍然只给位置，不给正文
    expect(locator).not.toContain('第二段说明');
    // 检测仍扫整篇原文（供界面提示用），与定位串互不影响
    expect(scanDocForInjection(MD, 'docs/design.md')).toEqual([]);
  });

  it('浏览器把行号读回来（模拟 DOM 上的属性）', () => {
    const html = renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(MD)} />);
    // 最后一节的收尾段落
    const lastP = html.slice(html.lastIndexOf('<p class'));
    const span = spanOfTag(lastP, '<p class');
    expect(span).toEqual({ start: 12, end: 12 });

    // 造一个与渲染结果同形的假块节点，验证 selection 层能读回同一个区间
    const blockNode = {
      parentElement: null,
      getAttribute: (n: string) =>
        n === LINE_START_ATTR ? String(span!.start) : n === LINE_END_ATTR ? String(span!.end) : null,
    };
    const text = { parentElement: blockNode };
    expect(nearestLineSpan(text)).toEqual(span);
    expect(
      selectionLineSpan({
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => ({ startContainer: text, endContainer: text }),
        toString: () => '收尾段落。',
      }),
    ).toEqual(span);
  });

  it('列表项的行号比整个列表更窄（只发一项不会带出整个列表）', () => {
    const html = renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(MD)} />);
    const listSpan = spanOfTag(html, '<ul');
    const firstItem = spanOfTag(html, '<li');
    const secondItem = spanOfTag(html.slice(html.indexOf('<li') + 3), '<li');
    expect(listSpan).toEqual({ start: 9, end: 10 });
    expect(firstItem).toEqual({ start: 9, end: 9 });
    expect(secondItem).toEqual({ start: 10, end: 10 });
    // 关键：项区间严格窄于列表区间
    expect(firstItem!.end - firstItem!.start).toBeLessThan(listSpan!.end - listSpan!.start);
  });
});
