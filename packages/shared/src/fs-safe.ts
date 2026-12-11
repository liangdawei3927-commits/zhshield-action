import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * 展开路径开头的 `~` 为用户 home 目录。
 *
 * 配置里的备份目录形如 `~/zhshield-backups/<project>`，是**字面量 `~`**（
 * `BackupConfigManager` 原样读写，不做展开）。任何把它交给 `path.resolve()`
 * 的地方都必须先经过本函数 —— `resolve('~/x')` 得到的是 `<cwd>/~/x`，不是 home。
 *
 * 2026-10-24 实证：`backup:openFolder` 的包含性校验用 `resolve(backupDir)` 求备份根，
 * 而同一路径的打开端自行展开 `~`，两侧口径不一致导致校验恒假、所有备份目录都打不开
 * （表现为「路径可能已被清理」）。
 */
export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * 安全列目录：返回 `withFileTypes` 的目录项；目录不可读（权限不足、扫描途中被删除）时返回空数组。
 *
 * 递归扫描器此前在每个实现里重复同一段 `let entries; try { readdirSync } catch { return; }`，
 * 与 garbage-scan / security 域的 walk 实现逐字重复。此处收敛为唯一实现，
 * 语义与原实现一致（读取失败 = 该目录无可遍历项，不向上抛错）。
 */
export function safeReadDirEntries(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** `parseJsonObject` 的可选开关 */
export interface ParseJsonObjectOptions {
  /**
   * true 时把 JSON 数组判为非法（返回 null）；默认 false，数组按普通对象处理。
   *
   * 存在两种调用语义：桌面端合并配置要求顶层必须是对象，安全扫描读取
   * package.json 时不排除数组（历史行为，保持原样避免判分漂移）。
   */
  rejectArray?: boolean;
}

/**
 * 解析 JSON 文本并要求顶层是对象；解析失败或顶层不是对象时返回 null。
 *
 * 此前 desktop 的 opencode.json 解析与 security 的 package.json 读取
 * 各自重复同一段 `try { JSON.parse } catch { null }` 守卫，收紧到此处。
 * 调用方各自的差异（JSONC 注释剥离、空串兜底、是否拒绝数组）留在调用方，
 * 本函数只负责共性的「安全解析 + 顶层对象校验」。
 */
export function parseJsonObject(
  text: string,
  options: ParseJsonObjectOptions = {},
): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return null;
    if (options.rejectArray && Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 写 JSON 文件：自动创建父目录，统一 2 空格缩进与 utf-8。
 *
 * 此前 tool-manager / wisdom-brain-sync / evolve-engine 三处逐字重复，收紧到此处。
 */
export async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
}
