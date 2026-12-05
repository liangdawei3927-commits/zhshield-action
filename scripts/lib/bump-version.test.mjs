/**
 * `bump-version.mjs` 的回归测试。
 *
 * 这个脚本要替人回答「这次该升 patch / minor / major」，判错就会把
 * 「加了一个功能」标成「修了个错字」，changelog 与更新提示都会失真。
 * 判错的形态还很隐蔽 —— 版本号照常 +1，只是级别不对，没人会当场发现。
 *
 * 用真实 git 临时仓库跑真脚本：判据全部来自提交历史与提交信息，
 * mock 出的历史测不到「按约定式提交推导」这件事本身。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../bump-version.mjs');
const alive = new Set();

function gitIn(dir, args) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** 建仓：两个提交造出「版本声明」锚点（0.0.1 → 目标版本） */
function bootstrapped(version = '0.1.0') {
  const dir = mkdtempSync(path.join(tmpdir(), 'zh-bump-'));
  alive.add(dir);
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  mkdirSync(path.join(dir, 'packages/desktop/src'), { recursive: true });
  copyFileSync(SCRIPT, path.join(dir, 'scripts/bump-version.mjs'));

  gitIn(dir, ['init', '-q']);
  gitIn(dir, ['config', 'user.email', 'test@example.com']);
  gitIn(dir, ['config', 'user.name', 'test']);
  gitIn(dir, ['config', 'commit.gpgsign', 'false']);

  writeFileSync(
    path.join(dir, 'packages/desktop/package.json'),
    `${JSON.stringify({ name: '@zh/desktop', version: '0.0.1' }, null, 2)}\n`,
  );
  writeFileSync(path.join(dir, 'packages/desktop/CHANGELOG.md'), '# @zh/desktop\n\n## 0.0.1\n');
  writeFileSync(path.join(dir, 'packages/desktop/src/i.ts'), 'export const a = 1;\n');
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'chore: init']);

  if (version !== '0.0.1') {
    writeFileSync(
      path.join(dir, 'packages/desktop/package.json'),
      `${JSON.stringify({ name: '@zh/desktop', version }, null, 2)}\n`,
    );
    gitIn(dir, ['add', '-A']);
    gitIn(dir, ['commit', '-q', '-m', `chore(release): 0.0.1 -> ${version}`]);
  }
  return dir;
}

function commitChange(dir, subject, { name = 'i.ts' } = {}) {
  const file = path.join(dir, 'packages/desktop/src', name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `export const a = ${Date.now()};\n`);
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', subject]);
}

function run(dir, args = []) {
  try {
    const stdout = execFileSync(process.execPath, ['scripts/bump-version.mjs', ...args], {
      cwd: dir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out: stdout };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

function readVersion(dir) {
  return JSON.parse(readFileSync(path.join(dir, 'packages/desktop/package.json'), 'utf-8')).version;
}

test.after(() => {
  for (const dir of alive) rmSync(dir, { recursive: true, force: true });
  alive.clear();
});

test('只有 fix 提交 ⇒ patch', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'fix(chat): 修个 bug');

  const r = run(dir, ['--dry-run']);

  assert.equal(r.code, 0);
  assert.match(r.out, /0\.1\.0 → 0\.1\.1（patch/);
});

test('有 feat 提交 ⇒ minor（即使同时有 fix）', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'fix(chat): 修个 bug');
  commitChange(dir, 'feat(chat): 新功能');

  const r = run(dir, ['--dry-run']);

  assert.match(r.out, /0\.1\.0 → 0\.2\.0（minor/);
});

test('有惊叹号/ BREAKING ⇒ major', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'feat!: 破坏性改动');

  const r = run(dir, ['--dry-run']);

  assert.match(r.out, /0\.1\.0 → 1\.0\.0（major/);
});

test('只动测试文件不算发布产物改动 ⇒ 版本不动', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'test: 加点用例', { name: '__tests__/x.test.ts' });

  const r = run(dir, ['--dry-run']);

  assert.equal(r.code, 0);
  assert.match(r.out, /版本保持不变/);
});

test('无改动 ⇒ 版本不动（幂等）', () => {
  const dir = bootstrapped('0.1.0');

  const r = run(dir, ['--dry-run']);

  assert.match(r.out, /无发布产物改动，版本保持不变/);
});

test('真实写入：改 package.json 并补 changelog 段', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'feat(chat): 新功能');

  const r = run(dir);

  assert.equal(r.code, 0);
  assert.equal(readVersion(dir), '0.2.0');
  const log = readFileSync(path.join(dir, 'packages/desktop/CHANGELOG.md'), 'utf-8');
  assert.match(log, /## 0\.2\.0/);
  assert.match(log, /feat\(chat\): 新功能/);
});

test('--level 强制指定级别（人工覆盖推导）', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'fix(chat): 只改了个错字');

  const r = run(dir, ['--dry-run', '--level', 'major']);

  assert.match(r.out, /0\.1\.0 → 1\.0\.0（major/);
});

test('写入后版本已成为新锚点 ⇒ 再跑一次不动（幂等）', () => {
  const dir = bootstrapped('0.1.0');
  commitChange(dir, 'feat(chat): 新功能');
  run(dir); // 第一次：0.1.0 → 0.2.0 并写入
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'chore(release): 0.2.0']);

  const r = run(dir, ['--dry-run']);

  assert.match(r.out, /无发布产物改动，版本保持不变/);
});

test('版本非法 ⇒ 失败（不猜着递进）', () => {
  const dir = bootstrapped('0.1.0');
  writeFileSync(
    path.join(dir, 'packages/desktop/package.json'),
    `${JSON.stringify({ name: '@zh/desktop', version: 'abc' }, null, 2)}\n`,
  );
  gitIn(dir, ['add', '-A']);
  gitIn(dir, ['commit', '-q', '-m', 'chore: 乱写版本']);

  const r = run(dir, ['--dry-run']);

  assert.equal(r.code, 1);
  assert.match(r.out, /不是合法 semver/);
});
