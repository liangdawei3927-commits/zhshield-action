/**
 * 项目文档扫描与读取的**纯逻辑**（不依赖 Electron，可直接单测）。
 *
 * 与 `electron/ipc/docs-files.ts` 的分工：
 *   - 本文件：遍历、过滤、边界校验、读盘。全部异步 IO，无 Electron 依赖。
 *   - 那边的文件：读 projects.json 判定「项目是否已登记」+ 注册 ipcMain 通道。
 *
 * 之所以拆开：`ipc/docs-files.ts` 顶层 import 了 `PROJECTS_FILE`，而后者在模块加载
 * 时调用 `app.getPath()` —— 单测在 Electron 之外加载它必然抛错。把纯逻辑搬到这里，
 * 「路径穿越被拒」这类用例才能真正跑到被测代码。
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { NOISE_DIRS, safeResolveReal } from '@zh/shared';
import type { DocEntryData, DocFileData } from '../src/types/electron';

/**
 * 文档树额外排除的目录（在 `NOISE_DIRS` 基线之上）。
 *
 * `NOISE_DIRS` 只承载「包依赖 / 构建输出 / 工具缓存」的共同基线，不含 `.git`
 * 与工具自身的状态目录；文档树若不排这两项，会把 git 对象库和历代备份里的
 * md 一起列进树里（本仓 `.zhshield/backups` 就存有整棵源码树的副本）。
 */
const EXTRA_EXCLUDE_DIRS: ReadonlySet<string> = new Set(['.git', '.zhshield', 'build-output']);

/** 只认这些扩展名为「文档」；大小写不敏感 */
const DOC_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.markdown', '.mdx']);

/** 树深度上限：防止病态目录结构把遍历拖死 */
const MAX_DEPTH = 12;

/** 条目数上限：超出即截断（页面据 `truncated` 明确告知用户，不静默丢） */
const MAX_ENTRIES = 3000;

/** 单文件读取上限 4MB：文档不该有这么大，超了大概率是误命名的大文件 */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** 是否为受支持的文档扩展名（大小写不敏感） */
export function isDocFile(name: string): boolean {
  return DOC_EXTENSIONS.has(path.extname(name).toLowerCase());
}

/**
 * 是否在遍历时跳过该目录。
 *
 * 除基线噪声目录外，还跳过所有以 `.` 开头的目录：隐藏目录里放的多是工具状态
 * （.vscode / .idea / .github 的模板除外，但它们的 md 不是产品文档，列进树只是噪声）。
 */
function isSkippedDir(name: string): boolean {
  return NOISE_DIRS.has(name) || EXTRA_EXCLUDE_DIRS.has(name) || name.startsWith('.');
}

/** 遍历结果：相对路径列表（统一 `/` 分隔）+ 是否因上限被截断 */
export interface CollectDocsResult {
  entries: string[];
  truncated: boolean;
}

/**
 * 递归收集项目内的文档相对路径。
 *
 * 符号链接一律跳过：`safeResolveReal` 能挡住逃离项目根的**读取**，但列目录阶段
 * 若跟随符号链接，会把项目外部的 md 也列进树里 —— 用户看到的是一份不存在的文档。
 */
export async function collectDocPaths(root: string): Promise<CollectDocsResult> {
  const entries: string[] = [];
  let truncated = false;

  async function walk(dir: string, relDir: string, depth: number): Promise<void> {
    if (truncated || depth > MAX_DEPTH) return;

    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      // 目录不可读（权限 / 扫描途中被删）不中断整棵树，跳过该分支
      return;
    }

    for (const dirent of dirents) {
      if (entries.length >= MAX_ENTRIES) {
        truncated = true;
        return;
      }
      if (dirent.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (isSkippedDir(dirent.name)) continue;
        await walk(path.join(dir, dirent.name), rel, depth + 1);
      } else if (dirent.isFile() && isDocFile(dirent.name)) {
        entries.push(rel);
      }
    }
  }

  await walk(root, '', 0);
  entries.sort((a, b) => a.localeCompare(b, 'zh-Hans'));
  return { entries, truncated };
}

/** 列出项目内全部文档（相对路径 + 文件系统 mtime / size，供树排序与展示） */
export async function collectDocs(root: string): Promise<DocEntryData[]> {
  const { entries } = await collectDocPaths(root);
  // 个别文件在列目录与 stat 之间被删：保留条目、时间戳置 0，不让整页失败
  return Promise.all(
    entries.map(async (rel): Promise<DocEntryData> => {
      let updatedAt = 0;
      let size = 0;
      try {
        const st = await stat(path.join(root, rel));
        updatedAt = st.mtimeMs;
        size = st.size;
      } catch {
        /* 文件已消失：树要能列出来，缺失的元信息按 0 处理 */
      }
      return { path: rel, updatedAt, size };
    }),
  );
}

/** 读取失败的原因码：领域层只回码，文案留在调用方 */
export type DocReadFailure = 'not-a-doc' | 'not-a-file' | 'too-large' | 'traversal';

/** 读取结果：成功带内容，失败带原因码（不抛异常，调用方决定如何呈现） */
export type DocReadResult =
  | { ok: true; file: DocFileData }
  | { ok: false; reason: DocReadFailure };

/**
 * 读取单个文档内容。
 *
 * 边界判定按 fail-closed：扩展名不符 / 不是普通文件 / 超限 / 路径逃出项目根，
 * 一律拒绝且不透露磁盘上是否存在该路径。
 */
export async function readDoc(root: string, relPath: string): Promise<DocReadResult> {
  if (!relPath || typeof relPath !== 'string') return { ok: false, reason: 'not-a-doc' };
  if (!isDocFile(relPath)) return { ok: false, reason: 'not-a-doc' };

  let absolute: string;
  try {
    // 词法 + realpath 双重包含性校验：项目内若存在指向外部的符号链接，读取必须被拒绝
    absolute = safeResolveReal(root, relPath);
  } catch {
    return { ok: false, reason: 'traversal' };
  }

  let st;
  try {
    st = await stat(absolute);
  } catch {
    return { ok: false, reason: 'not-a-file' };
  }
  if (!st.isFile()) return { ok: false, reason: 'not-a-file' };
  if (st.size > MAX_FILE_BYTES) return { ok: false, reason: 'too-large' };

  let content: string;
  try {
    content = await readFile(absolute, 'utf-8');
  } catch {
    return { ok: false, reason: 'not-a-file' };
  }

  return { ok: true, file: { path: relPath, content, updatedAt: st.mtimeMs, size: st.size } };
}
