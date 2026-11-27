/**
 * 项目文档扫描与边界校验的守卫（docs-scan 是纯逻辑，无需 Electron 即可测）。
 *
 * 锁三件事：
 * 1) **路径穿越被拒**：`../` 与符号链接逃逸都不得读到项目外内容；
 * 2) **只认文档扩展名**：`docs:read` 不能变成「读项目里任意文件」的通道；
 * 3) **遍历口径**：噪声目录与隐藏目录跳过，大小写扩展名都认。
 */
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectDocPaths, collectDocs, isDocFile, readDoc } from '../../electron/docs-scan';

let root = '';
let outside = '';

beforeEach(async () => {
  // 夹具一律建在 mkdtemp 子目录：临时目录根若残留 package.json 会污染其他用例
  const base = await mkdtemp(path.join(tmpdir(), 'zh-docs-'));
  root = path.join(base, 'project');
  outside = path.join(base, 'outside');
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
});

afterEach(async () => {
  await rm(path.dirname(root), { recursive: true, force: true });
});

describe('isDocFile：扩展名判定', () => {
  it('认 .md / .markdown / .mdx，且大小写不敏感', () => {
    expect(isDocFile('README.md')).toBe(true);
    expect(isDocFile('a/b.md')).toBe(true);
    expect(isDocFile('X.MD')).toBe(true);
    expect(isDocFile('notes.Markdown')).toBe(true);
    expect(isDocFile('page.mdx')).toBe(true);
  });

  it('不认源码与无扩展名文件', () => {
    expect(isDocFile('index.ts')).toBe(false);
    expect(isDocFile('package.json')).toBe(false);
    expect(isDocFile('LICENSE')).toBe(false);
    // 只认「以该扩展名结尾」，不能被文件名中间出现骗过
    expect(isDocFile('md.ts')).toBe(false);
    expect(isDocFile('.md')).toBe(false);
  });
});

describe('collectDocPaths：遍历口径', () => {
  it('收集嵌套目录下的文档，路径统一用 / 分隔且按名称排序', async () => {
    await mkdir(path.join(root, 'docs', 'design'), { recursive: true });
    await writeFile(path.join(root, 'README.md'), '# top');
    await writeFile(path.join(root, 'docs', 'a.md'), '# a');
    await writeFile(path.join(root, 'docs', 'design', 'b.md'), '# b');

    const { entries } = await collectDocPaths(root);
    expect(entries).toEqual(['docs/a.md', 'docs/design/b.md', 'README.md'].sort((a, b) =>
      a.localeCompare(b, 'zh-Hans'),
    ));
  });

  it('跳过 node_modules / .git / .zhshield / dist 与所有隐藏目录', async () => {
    for (const dir of ['node_modules', '.git', '.zhshield', 'dist', '.vscode']) {
      await mkdir(path.join(root, dir), { recursive: true });
      await writeFile(path.join(root, dir, 'secret.md'), '# 不该出现');
    }
    await writeFile(path.join(root, 'README.md'), '# ok');

    const { entries } = await collectDocPaths(root);
    expect(entries).toEqual(['README.md']);
  });

  it('跳过符号链接：项目内指向外部的 md 不应出现在树里', async () => {
    await writeFile(path.join(outside, 'external.md'), '# 项目外');
    await symlink(path.join(outside, 'external.md'), path.join(root, 'linked.md'));
    await writeFile(path.join(root, 'README.md'), '# ok');

    const { entries } = await collectDocPaths(root);
    expect(entries).toEqual(['README.md']);
  });

  it('collectDocs 带回 mtime 与 size', async () => {
    await writeFile(path.join(root, 'README.md'), '# hello');
    const docs = await collectDocs(root);
    expect(docs).toHaveLength(1);
    expect(docs[0]?.path).toBe('README.md');
    expect(docs[0]?.size).toBe(7);
    expect(docs[0]?.updatedAt).toBeGreaterThan(0);
  });
});

describe('readDoc：边界校验 fail-closed', () => {
  it('读取项目内的文档', async () => {
    await writeFile(path.join(root, 'README.md'), '# 标题\n\n正文');
    const result = await readDoc(root, 'README.md');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.file.content).toContain('# 标题');
      expect(result.file.path).toBe('README.md');
    }
  });

  it('拒绝 ../ 路径穿越', async () => {
    await writeFile(path.join(outside, 'secret.md'), '# 机密');
    const result = await readDoc(root, '../outside/secret.md');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('traversal');
  });

  it('拒绝绝对路径（绝对 target 忽略 base，必须被包含性校验拦住）', async () => {
    await writeFile(path.join(outside, 'secret.md'), '# 机密');
    const result = await readDoc(root, path.join(outside, 'secret.md'));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('traversal');
  });

  it('拒绝指向项目外的符号链接', async () => {
    await writeFile(path.join(outside, 'secret.md'), '# 机密');
    await symlink(path.join(outside, 'secret.md'), path.join(root, 'linked.md'));
    const result = await readDoc(root, 'linked.md');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('traversal');
  });

  it('拒绝非文档扩展名：不能借这个通道读任意文件', async () => {
    await writeFile(path.join(root, 'package.json'), '{"a":1}');
    const result = await readDoc(root, 'package.json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('not-a-doc');
  });

  it('文件不存在时报 not-a-file，且不透露磁盘上是否存在别处同名路径', async () => {
    const result = await readDoc(root, 'nope.md');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('not-a-file');
  });

  it('目录不算文档（即使名字以 .md 结尾）', async () => {
    await mkdir(path.join(root, 'fake.md'));
    const result = await readDoc(root, 'fake.md');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('not-a-file');
  });
});
