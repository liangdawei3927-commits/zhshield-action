/**
 * 文档树构建的守卫（纯函数，无 IO）。
 *
 * 输入主进程给的扁平相对路径列表（`a/b/c.md`），输出按目录分层的树。
 * 这条逻辑独立于 Markdown 解析，所以单独成文件 —— 之前它与解析器用例混在
 * 一起，替换解析器时会把无关的断言一起带走。
 */
import { describe, expect, it } from 'vitest';
import { ancestorDirs, buildDocTree, countTree, findDocNode } from '../docs/doc-tree';

/** 造一条树输入 */
function entry(path: string) {
  return { path, updatedAt: 0, size: 0 };
}

describe('buildDocTree：扁平路径 → 目录树', () => {
  it('按目录分层，目录在前、文件在后', () => {
    const tree = buildDocTree([entry('README.md'), entry('docs/a.md'), entry('docs/b.md')]);
    expect(tree.children.map((c) => `${c.kind}:${c.name}`)).toEqual(['dir:docs', 'file:README.md']);
    const docs = tree.children[0]!;
    expect(docs.children.map((c) => c.name)).toEqual(['a.md', 'b.md']);
  });

  it('隐式创建中间目录（路径里没单独列出父目录也能建出来）', () => {
    const tree = buildDocTree([entry('a/b/c/d.md')]);
    const node = findDocNode(tree, 'a/b/c/d.md');
    expect(node?.kind).toBe('file');
    // ancestorDirs 返回累积路径：展开状态按完整相对路径键控，不是只用目录名
    expect(ancestorDirs('a/b/c/d.md')).toEqual(['a', 'a/b', 'a/b/c']);
  });

  it('同一目录下重复路径只保留一份', () => {
    const tree = buildDocTree([entry('a.md'), entry('a.md')]);
    expect(tree.children.filter((c) => c.name === 'a.md')).toHaveLength(1);
  });

  it('中文目录名按 zh-Hans 排序（不会排到字母之后）', () => {
    const tree = buildDocTree([entry('中文.md'), entry('zz.md')]);
    expect(tree.children.map((c) => c.name)).toEqual(['中文.md', 'zz.md']);
  });

  it('countTree 统计文件与目录数', () => {
    const tree = buildDocTree([entry('a.md'), entry('d/b.md'), entry('d/e/c.md')]);
    expect(countTree(tree)).toEqual({ files: 3, dirs: 2 });
  });

  it('findDocNode 找不到时返回 null（文件被删的场景）', () => {
    const tree = buildDocTree([entry('a.md')]);
    expect(findDocNode(tree, 'gone.md')).toBeNull();
  });
});
