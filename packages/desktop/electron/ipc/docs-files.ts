/**
 * 项目文档（Markdown）读取 IPC —— 「文档」页左树右预览的数据来源。
 *
 * 三层分工（与本仓其他 IPC 一致，别混）：
 *   1. 渲染层只传「项目绝对路径 + 项目内相对路径」，两段都不可信；
 *   2. 本文件判定「项目必须已登记」，其余遍历 / 边界 / 读盘交给 `docs-scan.ts` 纯逻辑；
 *   3. 读盘一律异步 —— 主进程同步 IO 会阻塞主线程（no-fs-sync 门禁）。
 *
 * 为什么只读不写：本页第一版是**查看**文档。写盘需要「备份 + 磁盘冲突比对 + 撤销」
 * 一整套闭环（见 refactor-autofix-backup.ts 的既有范式），没有那套东西就不能落写口
 * —— 否则一次保存就能静默覆盖掉用户 AI 工具刚写的内容。
 */
import { ipcMain } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { t } from '@zh/i18n';
import { collectDocs, readDoc, type DocReadFailure } from '../docs-scan';
import type { DocEntryData, DocFileData } from '../../src/types/electron';
import { PROJECTS_FILE } from './projects-file';

/** 读取失败原因码 → i18n 键（翻译留在主进程，语言切换不影响判据） */
const READ_FAILURE_TEXT: Readonly<Record<DocReadFailure, string>> = {
  'not-a-doc': 'electron.invalidParams',
  'not-a-file': 'docs.fileUnreadable',
  'too-large': 'docs.fileTooLarge',
  traversal: 'electron.invalidParams',
};

/**
 * 断言项目路径已登记在 projects.json。
 *
 * 渲染层能拿到项目路径，但主进程不能因此信任它：任意绝对路径传进来就等于
 * 把整个磁盘的 md 暴露给一次 IPC 调用。
 */
async function assertRegisteredProject(projectPath: string): Promise<string> {
  if (!projectPath || typeof projectPath !== 'string') {
    throw new Error(t('electron.invalidProjectPath'));
  }
  const normalized = path.normalize(path.resolve(projectPath));
  let projects: Array<{ path?: unknown }>;
  try {
    projects = JSON.parse(await readFile(PROJECTS_FILE, 'utf-8')) as Array<{ path?: unknown }>;
  } catch {
    throw new Error(t('electron.invalidProjectPath'));
  }
  const registered = projects.some(
    (p) => typeof p.path === 'string' && path.normalize(path.resolve(p.path)) === normalized,
  );
  if (!registered) throw new Error(t('electron.invalidProjectPath'));
  return normalized;
}

/** 列出项目内全部文档（相对路径 + mtime / size，供树排序与展示） */
export async function listDocsHandler(projectPath: string): Promise<DocEntryData[]> {
  const root = await assertRegisteredProject(projectPath);
  return collectDocs(root);
}

/**
 * 读取单个文档内容。
 *
 * 未登记项目 / 参数类型错误 → 抛错（调用方 bug）；路径越界、文件不可读等
 * → 抛带文案的错，由渲染层的 catch 呈现为页面内提示而非白屏。
 */
export async function readDocHandler(projectPath: string, relPath: string): Promise<DocFileData> {
  const root = await assertRegisteredProject(projectPath);
  if (!relPath || typeof relPath !== 'string') {
    throw new Error(t('electron.invalidParams'));
  }
  const result = await readDoc(root, relPath);
  if (!result.ok) {
    throw new Error(t(READ_FAILURE_TEXT[result.reason]));
  }
  return result.file;
}

/** 注册文档读取 IPC（通道名与 preload 的 docs 子域一一对应） */
export function registerDocsIpc(): void {
  ipcMain.handle('docs:list', (_event, projectPath: string) => listDocsHandler(projectPath));
  ipcMain.handle('docs:read', (_event, projectPath: string, relPath: string) =>
    readDocHandler(projectPath, relPath),
  );
}
