/**
 * 「选中正文的几行发给群聊」——行号映射的守卫。
 *
 * ## 为什么这组用例是重点
 *
 * 行号会被**真的发给 Agent**，它拿这个数字去 Read 那个文件。算错了不会报错：
 * 只是从段落中间开始读一截，然后据此回答 —— 比「读不到文件」更难发现。
 * 所以这里断言的不是「有没有算出行号」，而是**那个区间落在原文的哪几行**：
 * 把 `source` 切回原文核对，是唯一能证明映射正确的方式。
 *
 * ## 两个最容易错的点
 *
 * 1. **front matter**：解析前被剥掉了，但 Agent 打开的文件里还在。行号必须按
 *    原文件口径，否则整篇偏移 3–5 行（本项目文档大多带 front matter，不是边角）。
 * 2. **列表项**：一个 `<ul>` 是一个块，但用户常常只想发其中一项。项的行号漏了，
 *    选中第三项会发出整个列表。
 */
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../docs/md-blocks';

/** 取原文第 start..end 行（1-based 闭区间），用来核对行号是否指向正确内容 */
function linesOf(md: string, span: { start: number; end: number }): string {
  return md
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .slice(span.start - 1, span.end)
    .join('\n');
}

describe('块 → 原文件行号', () => {
  it('每个块都带行号，且该区间确实包含这段文字', () => {
    const md = '# 标题\n\n第一段\n第二行\n\n```ts\ncode\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      expect(block.source, `${block.type} 缺行号`).toBeDefined();
      const slice = linesOf(md, block.source!);
      if (block.type === 'heading' || block.type === 'paragraph') {
        const text = block.nodes.find((n) => n.type === 'text');
        if (text && text.type === 'text') expect(slice).toContain(text.value.split('\n')[0]);
      }
      if (block.type === 'code') expect(slice).toContain('```ts');
      if (block.type === 'table') expect(slice).toContain('| a | b |');
    }
  });

  it('front matter 被剥掉，但行号按原文件算（Agent 打开的是原文件）', () => {
    const md = '---\ntitle: X\ndate: 2026\n---\n# 标题\n\n正文\n';
    const [heading] = parseMarkdown(md);
    // 标题在原文第 5 行；若按剥离后的正文算会得到第 1 行
    expect(heading.source).toEqual({ start: 5, end: 5 });
    expect(linesOf(md, heading.source!)).toBe('# 标题');
  });

  it('front matter 不存在时行号不偏移', () => {
    const md = '# 标题\n\n正文\n';
    const [heading, para] = parseMarkdown(md);
    expect(heading.source).toEqual({ start: 1, end: 1 });
    expect(para.source).toEqual({ start: 3, end: 3 });
  });

  it('多行段落覆盖到末行（不是只标首行）', () => {
    const md = '甲\n乙\n丙\n';
    const [para] = parseMarkdown(md);
    expect(para.source).toEqual({ start: 1, end: 3 });
    expect(linesOf(md, para.source!)).toBe('甲\n乙\n丙');
  });

  it('列表项各自带行号：只发其中一项时不会变成整个列表', () => {
    const md = '前言\n\n- 甲\n- 乙\n- 丙\n';
    const list = parseMarkdown(md).find((b) => b.type === 'list');
    if (list?.type !== 'list') throw new Error('没解析出列表');
    expect(list.items.map((i) => i.source)).toEqual([
      { start: 3, end: 3 },
      { start: 4, end: 4 },
      { start: 5, end: 5 },
    ]);
    expect(linesOf(md, list.items[1].source!)).toBe('- 乙');
  });

  it('列表项带 front matter 时同样按原文件算', () => {
    const md = '---\ntitle: X\n---\n- a\n- b\n';
    const list = parseMarkdown(md).find((b) => b.type === 'list');
    if (list?.type !== 'list') throw new Error('没解析出列表');
    expect(list.items[0].source).toEqual({ start: 4, end: 4 });
    expect(list.items[1].source).toEqual({ start: 5, end: 5 });
  });

  it('有序列表与任务列表的项也有行号', () => {
    const md = '1. 甲\n2. 乙\n\n- [ ] 待办\n- [x] 已办\n';
    const lists = parseMarkdown(md).filter((b) => b.type === 'list');
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      if (list.type !== 'list') continue;
      for (const item of list.items) expect(item.source).toBeDefined();
    }
  });

  it('行号区间不倒序、不越界（对一篇边界齐全的文档）', () => {
    const md = '---\nkey: v\n---\n# A\n\n段落一\n段落二\n\n> 引用\n\n- x\n- y\n\n```\ncode\n```\n';
    const total = md.split('\n').length;
    for (const block of parseMarkdown(md)) {
      const s = block.source;
      if (!s) continue;
      expect(s.start).toBeGreaterThanOrEqual(1);
      expect(s.end).toBeGreaterThanOrEqual(s.start);
      expect(s.end).toBeLessThanOrEqual(total);
    }
  });
});

describe('行号在真实文档上仍然成立', () => {
  it('本项目 docs/ 下每篇文档的每个块，区间切片都含该块的特征文字', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(import.meta.dirname, '../../../..', 'docs');
    const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);

    const problems: string[] = [];
    for (const file of files) {
      const md = readFileSync(join(dir, file), 'utf8');
      const lines = md.replace(/\r\n?/g, '\n').split('\n');
      for (const block of parseMarkdown(md)) {
        const s = block.source;
        if (!s) {
          problems.push(`${file}: ${block.type} 无行号`);
          continue;
        }
        if (s.end < s.start || s.end > lines.length) {
          problems.push(`${file}: ${block.type} 区间非法 ${s.start}-${s.end}`);
          continue;
        }
        const slice = linesOf(md, s);
        const probe =
          block.type === 'heading' || block.type === 'paragraph'
            ? block.nodes.find((n) => n.type === 'text' && n.value.length > 3)
            : undefined;
        if (probe && probe.type === 'text' && !slice.includes(probe.value.slice(0, 20))) {
          problems.push(`${file}: ${block.type} ${s.start}-${s.end} 不含「${probe.value.slice(0, 20)}」`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
