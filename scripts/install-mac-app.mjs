#!/usr/bin/env node
/**
 * 把 `build-output/mac/智汇码盾.app` 原地同步到 `/Applications/智汇码盾.app`。
 *
 * 为什么不用 `mv 旧包 → backs/ + ditto 新包`（之前的做法，2026-12-05 查明的根因）：
 * Dock 的「最近使用的应用程序」用书签里的文件身份（含顶层目录 inode）来辨识「这个 app」。
 * 先移走旧包再拷新包，顶层目录的 inode 每次都变，Dock 认作两个不同应用，于是每装一次
 * 就多一条记录。一天重装七八次，就堆出七八个一模一样的绿盾图标；而普通软件几个月
 * 才更新一次，几乎不会累积到肉眼可见。QQ 后来自动更新，Dock 里同样留下了两条重复。
 *
 * rsync 做的是「原地覆盖内容」：目标目录本身不动，inode 与创建时间保持不变，
 * 只有里面的文件按哈希差异更新（app.asar、Electron Framework 等大文件也会跳过未变部分）。
 *
 * 语义副作用（有意为之）：同步是镜像式的，`--delete` 会清掉目标里构建产物不再有的文件，
 * 避免残留旧版本资源被新版加载。旧包不再自动留档到 backs/——要留旧版应在安装前显式备份。
 *
 * 用法：
 *   node scripts/install-mac-app.mjs            # 同步 + xattr + ad-hoc 签名
 *   node scripts/install-mac-app.mjs --dry-run  # 只打印差异，不动文件系统
 *   node scripts/install-mac-app.mjs --no-sign  # 跳过签名（仅调试，装完大概率起不来）
 */

import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, '..', 'build-output', 'mac', '智汇码盾.app');
const DEST = '/Applications/智汇码盾.app';

const DRY_RUN = process.argv.includes('--dry-run');
const NO_SIGN = process.argv.includes('--no-sign');

function fail(message) {
  console.error(`install-mac-app: ${message}`);
  process.exit(1);
}

function formatInode(file) {
  const st = statSync(file);
  return `inode=${st.ino} mtime=${st.mtime.toISOString()}`;
}

if (!existsSync(SRC))
  fail(
    `构建产物不存在：${SRC}（先跑 pnpm --filter zhshield-cli build:mac 或 desktop 的 --dir 打包）`,
  );
if (!existsSync(DEST))
  fail(`目标不存在：${DEST}。首次安装请手动把 .app 放进 /Applications，本脚本只负责原地更新。`);

const srcAsar = path.join(SRC, 'Contents/Resources/app.asar');
const destAsar = path.join(DEST, 'Contents/Resources/app.asar');

console.log('安装前：');
console.log(`  目标 ${formatInode(DEST)}`);
console.log(`  源   ${formatInode(SRC)}`);

if (DRY_RUN) {
  execFileSync('rsync', ['-an', '--delete', '--itemize-changes', `${SRC}/`, `${DEST}/`], {
    stdio: 'inherit',
  });
  console.log('\n--dry-run：未改动文件系统。');
  process.exit(0);
}

// 镜像同步：目标目录本身（顶层 .app）保持不变，只更新内部内容
execFileSync('rsync', ['-a', '--delete', `${SRC}/`, `${DEST}/`], { stdio: 'inherit' });

if (!NO_SIGN) {
  // 从网上下载/构建出来的包带隔离属性，且 ad-hoc 签名会因内容变化失效，必须重签
  execFileSync('xattr', ['-cr', DEST], { stdio: 'inherit' });
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', DEST], { stdio: 'inherit' });
}

execFileSync(
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
  ['-f', DEST],
  {
    stdio: 'inherit',
  },
);

console.log('\n安装后：');
console.log(`  目标 ${formatInode(DEST)}`);

if (existsSync(srcAsar) && existsSync(destAsar)) {
  const shasum = (file) =>
    execFileSync('shasum', ['-a', '256', file], { encoding: 'utf-8' }).split(/\s+/)[0];
  const a = shasum(srcAsar);
  const b = shasum(destAsar);
  console.log(`  app.asar 构建 ${a}`);
  console.log(`  app.asar 安装 ${b}`);
  if (a !== b) fail('app.asar 哈希不一致，安装结果与构建产物不符');
}

console.log('\n完成。启动：env -u ELECTRON_RUN_AS_NODE open /Applications/智汇码盾.app');
