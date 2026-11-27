/**
 * 真实文档回归：把本仓自己的 md 全量解析一遍，断言"不崩、不空、不出标签"。
 *
 * 这条用例的价值在于：纯语法用例用的是我挑的样例，而这里跑的是仓库里
 * 真实存在的文档（含表格、嵌套列表、代码块、长段落）。任何一篇解析出空
 * 结果，都意味着用户打开它会看到空白页。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { parseMarkdown } from '../docs/md-blocks';
import { collectDocPaths } from '../../electron/docs-scan';

const REPO = path.resolve(__dirname, '../../../..');

describe('本仓真实文档解析', () => {
  it('每篇文档都能解析出内容，且不产出原始 HTML 标签', async () => {
    const { entries } = await collectDocPaths(REPO);
    expect(entries.length).toBeGreaterThan(0);

    // 逐篇检查：空结果会让用户看到空白页，是最坏的一种"看起来能用"
    const empties: string[] = [];
    const rawHtmlLeaks: string[] = [];

    for (const rel of entries) {
      const blocks = parseMarkdown(readFileSync(path.join(REPO, rel), 'utf-8'));
      if (blocks.length === 0) empties.push(rel);

      // 结构层面检查：块级节点类型必须是闭合集合内的一种
      for (const block of blocks) {
        if (!['heading', 'paragraph', 'code', 'quote', 'list', 'table', 'hr'].includes(block.type)) {
          rawHtmlLeaks.push(`${rel}: 非受控块类型 ${block.type}`);
        }
      }
    }

    expect(empties).toEqual([]);
    expect(rawHtmlLeaks).toEqual([]);
  }, 60000);

  it('嵌套列表在真实文档里能分层（这是之前自研解析器最严重的缺陷）', async () => {
    const { entries } = await collectDocPaths(REPO);
    const agents = entries.find((e) => e.endsWith('AGENTS.md'));
    if (!agents) return;

    const blocks = parseMarkdown(readFileSync(path.join(REPO, agents), 'utf-8'));
    const lists = blocks.filter((b) => b.type === 'list');
    // AGENTS.md 里有大量嵌套列表；至少存在一项带子块的列表项
    const hasNested = lists.some(
      (l) => l.type === 'list' && l.items.some((item) => item.children.length > 0),
    );
    expect(hasNested).toBe(true);
  }, 60000);
});
