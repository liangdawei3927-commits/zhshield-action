/**
 * Markdown 解析与渲染的守卫。
 *
 * 分两类断言，缺一不可：
 *
 * 1) **语法正确性**：这组用例是"自研解析器→marked 词法"这次替换的动因。
 *    之前自写的识别逻辑在 11 个常见语法里错了 9 个（嵌套列表被压平、
 *    setext 标题丢成正文、松散列表裂成多个 <ol>、引用式链接不解析等），
 *    而本仓自己的 18 篇文档里就有 7 篇用了嵌套列表 —— 不是边角。
 *
 * 2) **安全性质**：`marked.parse()` **默认原样透传原始 HTML**（实测 <script>
 *    与 onerror= 会照抄进输出），所以绝不能取它的字符串输出。本层只用它的
 *    词法器 token，并在映射时丢弃 `html` token、对地址做协议白名单。
 *    这两条一旦回潮，一篇恶意 README 就能在带 preload 的页面上下文执行脚本。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseMarkdown, stripFrontMatter } from '../docs/md-blocks';
import { sanitizeHref } from '../docs/md-inline';
import { MarkdownView } from '../docs/MarkdownView';

/** 渲染一段 Markdown 为 HTML 字符串 */
function render(md: string): string {
  return renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(md)} />);
}

describe('语法正确性：嵌套结构', () => {
  it('嵌套列表分层渲染，不被压平成同级项', () => {
    const html = render('- 父项\n  - 子项 A\n  - 子项 B\n- 第二父项');
    // 内层 <ul> 必须出现在顶层 <li> 之内
    expect(html.match(/<ul/g)?.length).toBe(2);
    expect(html).toContain('子项 A');
    expect(html).toMatch(/父项<ul/);
    // 顶层只有两个 li
    const topLevel = html.slice(0, html.indexOf('<ul', html.indexOf('<ul') + 1));
    expect(topLevel.match(/<li/g)?.length).toBe(1);
  });

  it('松散列表（空行分隔）合并为一个列表，标注项数而非裂成多个', () => {
    const html = render('1. 第一\n\n2. 第二\n\n3. 第三');
    expect(html.match(/<ol/g)?.length).toBe(1);
    expect(html.match(/<li/g)?.length).toBe(3);
  });

  it('列表项内的代码块保留为代码块，不并入标签文字', () => {
    const html = render('- 项目\n\n  ```ts\n  const a = 1;\n  ```');
    expect(html).toContain('<pre');
    expect(html).toContain('const a = 1;');
  });

  it('引用块内的多段内容保留为多个段落', () => {
    const html = render('> 第一段\n>\n> 第二段');
    expect(html.match(/<blockquote/g)?.length).toBe(1);
    expect(html).toContain('第一段');
    expect(html).toContain('第二段');
  });
});

describe('语法正确性：块级语法', () => {
  it('setext 标题（下划线式）识别为标题', () => {
    const html = render('标题一\n=====\n\n标题二\n-----');
    expect(html).toContain('<h1');
    expect(html).toContain('<h2');
    // 不能把 ===== 当正文留在段落里
    expect(html).not.toContain('=====');
  });

  it('缩进四空格识别为代码块', () => {
    const html = render('    缩进四空格的代码');
    expect(html).toContain('<pre');
  });

  it('表格保留对齐方式与转义竖线', () => {
    const html = render('| A | B |\n| --- | ---: |\n| a\\|b | c |');
    expect(html).toContain('<table');
    expect(html).toContain('a|b');
    expect(html).toContain('text-align:right');
  });

  it('任务列表只对真任务项渲染复选框', () => {
    const html = render('- [x] 已完成\n- [ ] 未完成');
    expect(html.match(/type="checkbox"/g)?.length).toBe(2);
  });

  it('普通无序列表不渲染复选框（把 checked 判成 typeof 会全错）', () => {
    const html = render('- 项目一\n- 项目二');
    expect(html).not.toContain('checkbox');
  });

  it('YAML front matter 被剥离，不进正文', () => {
    const blocks = parseMarkdown('---\ntitle: x\ntags: [a]\n---\n\n# 正文标题');
    expect(blocks[0]?.type).toBe('heading');
    expect(stripFrontMatter('---\na: 1\n---\n正文').trim()).toBe('正文');
  });

  it('未闭合代码围栏吃到文末，不丢内容', () => {
    const blocks = parseMarkdown('```\nabc');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe('code');
  });
});

describe('语法正确性：行内语法', () => {
  it('引用式链接与自动链接都能解析', () => {
    expect(render('见 [文档][ref]\n\n[ref]: https://example.com')).toContain(
      'href="https://example.com"',
    );
    expect(render('访问 <https://example.com> 即可')).toContain('href="https://example.com"');
  });

  it('双反引号包裹的代码里含单个反引号', () => {
    const html = render('用 `` a`b `` 表示');
    expect(html).toContain('a`b');
    // 不能把内容切成两半（之前的实现会把 "` a" 当成代码）
    expect(html).not.toContain('b `` ');
  });

  it('粗体 / 斜体 / 删除线 / 行内代码都能渲染', () => {
    const html = render('**粗** *斜* ~~删~~ `码`');
    expect(html).toContain('<strong');
    expect(html).toContain('<em');
    expect(html).toContain('<del');
    expect(html).toContain('<code');
  });
});

describe('安全性质：不产生原始 HTML 通路', () => {
  it('块级原始 HTML 被丢弃：<script> 不成为 DOM', () => {
    const html = render('<script>alert(1)</script>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(1)');
  });

  it('行内 HTML 被丢弃：<img onerror> 不成为 DOM', () => {
    const html = render('文字 <img src=x onerror="alert(1)"> 结尾');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('onerror');
    expect(html).toContain('文字');
    expect(html).toContain('结尾');
  });

  it('HTML 里的危险链接也不生效（整段被丢弃）', () => {
    const html = render('<a href="javascript:alert(1)">点我</a>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<a ');
  });

  it('Markdown 语法里的 javascript: 链接退化为纯文本，不生成 <a>', () => {
    const html = render('[点我](javascript:alert(1))');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<a ');
    // 文字保留：不丢失信息，只是不可点击
    expect(html).toContain('点我');
  });

  it('https 链接正常生成 <a>', () => {
    expect(render('[文档](https://example.com)')).toContain('href="https://example.com"');
  });

  it('组件源码里不存在 dangerouslySetInnerHTML（回潮即红）', async () => {
    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(new URL('../docs/MarkdownView.tsx', import.meta.url), 'utf-8');
    // 剥掉注释再断言：说明性文字里提到这个 API 不算违规，代码里真用了才算
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toContain('dangerouslySetInnerHTML');
  });

  it('解析层不使用 marked 的 HTML 输出（只用词法器）', async () => {
    const { readFileSync } = await import('node:fs');
    const raw = readFileSync(new URL('../docs/md-blocks.ts', import.meta.url), 'utf-8');
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // marked.parse / marked.parseInline 会把原始 HTML 透传进字符串，绝不能用
    expect(src).not.toMatch(/marked\.parse(Inline)?\s*\(/);
  });
});

describe('sanitizeHref：协议白名单', () => {
  it('放行 http / https / mailto / 页内锚点 / 相对路径', () => {
    expect(sanitizeHref('https://example.com')).toBe('https://example.com');
    expect(sanitizeHref('http://example.com')).toBe('http://example.com');
    expect(sanitizeHref('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeHref('#section')).toBe('#section');
    expect(sanitizeHref('./other.md')).toBe('./other.md');
  });

  it('拒绝 javascript: / data: / file: / vbscript:', () => {
    expect(sanitizeHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeHref('JavaScript:alert(1)')).toBeNull();
    expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeHref('file:///etc/passwd')).toBeNull();
    expect(sanitizeHref('vbscript:msgbox(1)')).toBeNull();
  });

  it('空与空白返回 null', () => {
    expect(sanitizeHref('')).toBeNull();
    expect(sanitizeHref('   ')).toBeNull();
  });
});
