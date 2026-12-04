#!/usr/bin/env node
/**
 * 参谋索引稳定 ID 迁移（R8 C5）。
 *
 * 默认干跑：只打印将改动的行，不写文件。
 * `--write` 才写入，写前备份 `index.md.bak-<时间>`。
 * `--index=<path>` 可显式指定索引路径（默认找开发版与打包版的 userData）。
 *
 * 用法：
 *   node scripts/migrate-staff-index-ids.mjs
 *   node scripts/migrate-staff-index-ids.mjs --write
 */
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { migrateIndexText } from './lib/staff-index-ids.mjs';

const args = process.argv.slice(2);
const shouldWrite = args.includes('--write');
const explicit = args.find((arg) => arg.startsWith('--index='))?.slice('--index='.length);

/** 开发版与打包版的 userData 位置（Mac）；其他平台用 --index 指定 */
function candidates() {
  const home = homedir();
  return [
    join(home, 'Library', 'Application Support', '@zh', 'desktop', 'chief-of-staff', 'index.md'),
    join(home, 'Library', 'Application Support', '智汇码盾', 'chief-of-staff', 'index.md'),
  ];
}

async function pickIndex() {
  if (explicit) return explicit;
  for (const path of candidates()) {
    try {
      await readFile(path);
      return path;
    } catch {
      // 不存在就试下一个；两个都没有时统一报错
    }
  }
  throw new Error('找不到 index.md；用 --index=<path> 指定');
}

const indexPath = await pickIndex();
const before = await readFile(indexPath, 'utf8');
const { text, changes } = migrateIndexText(before);

if (changes.length === 0) {
  console.log(`${indexPath}: 已是稳定 ID，无需迁移。`);
  process.exit(0);
}

console.log(`${indexPath}: 将迁移 ${changes.length} 条指针`);
for (const change of changes) {
  console.log(`  L${change.line}: ${change.before.trim()}`);
  console.log(`      → ${change.after.trim()}`);
}

if (!shouldWrite) {
  console.log('\n干跑结束；确认后加 --write 写入（会先备份 index.md.bak-<时间>）。');
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = `${indexPath}.bak-${stamp}`;
await copyFile(indexPath, backup);
await writeFile(indexPath, text, 'utf8');
console.log(`\n已写入；备份：${backup}`);
