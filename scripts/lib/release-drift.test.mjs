/**
 * `check-release-drift.mjs` 的回归测试（2026-12-06）。
 *
 * ## 为什么这个脚本必须有测试
 *
 * 它是一道「防版本号漂移」的门禁，而它的失效形态是**恒放行** —— 不报错、
 * 不告警，只是每次都打印一句「已递进」然后退出 0。这种失败在真实项目里
 * 藏了整整三周：版本号停在 0.4.1，其间 90 个提交、273 个发布产物文件
 * （含整个多 Agent 协作功能）全从门禁底下溜过去，客户端也因此一个更新
 * 都收不到。门禁自身的 bug 不会有人 report，只会表现为「一切正常」。
 *
 * 所以这里用真实 git 仓库跑真脚本（而不是 mock）：门禁的全部判据都来自
 * git 历史，mock 出来的历史恰恰测不到锚点选错这类问题。
 *
 * 跑法：node --test scripts/lib/*.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../check-release-drift.mjs');

/** 在临时目录里建一个最小 git 仓库，并把真脚本拷进去（脚本按自身路径定位仓库根） */
function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'zh-drift-'));
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  mkdirSync(path.join(dir, 'packages/desktop'), { recursive: true });
  copyFileSync(SCRIPT, path.join(dir, 'scripts/check-release-drift.mjs'));

  const git = (args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });

  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'test']);
  // 关掉 gpg 签名：某些环境全局开了 commit.gpgsign，会让测试卡在交互
  git(['config', 'commit.gpgsign', 'false']);

  return { dir, git, run: () => runScript(dir) };
}

function runScript(dir) {
  try {
    const stdout = execFileSync(process.execPath, ['scripts/check-release-drift.mjs'], {
      cwd: dir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

function writePkg(dir, version) {
  writeFileSync(
    path.join(dir, 'packages/desktop/package.json'),
    JSON.stringify({ name: '@zh/desktop', version }, null, 2),
  );
}

function writeSource(dir, name, body) {
  const p = path.join(dir, `packages/desktop/src/${name}`);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, body);
}

const alive = new Set();

test.after(() => {
  for (const dir of alive) rmSync(dir, { recursive: true, force: true });
  alive.clear();
});

/**
 * 建仓并造出「一次版本声明」的真实形态：先提交 0.0.1，再提交目标版本。
 *
 * 必须有两个提交：锚点的判据是「版本值与父提交不同」。只有一个提交时
 * 没有父值可比，脚本会（正确地）走到 fail-closed 分支，测到的就不是
 * 漂移逻辑而是锚点缺失分支。
 */
function bootstrapped(version = '0.4.1') {
  const repo = makeRepo();
  alive.add(repo.dir);
  writeSource(repo.dir, 'index.ts', 'export const a = 1;\n');
  writePkg(repo.dir, '0.0.1');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'init']);
  writePkg(repo.dir, version);
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', `chore(release): 0.0.1 -> ${version}`]);
  return repo;
}

test('版本声明后改了源码、没升版本 ⇒ 报错（这正是 2026-12-06 的故障形态）', () => {
  const repo = bootstrapped();
  writeSource(repo.dir, 'index.ts', 'export const a = 2;\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'feat: 改了源码']);

  const r = repo.run();

  assert.equal(r.code, 1, '版本没升却有源码改动，门禁必须失败');
  assert.match(r.stderr, /个发布产物文件改动，而版本号自那次声明之后未再递进/);
});

test('版本声明后只动测试/文档 ⇒ 通过（那些不进发布产物）', () => {
  const repo = bootstrapped();
  writeSource(repo.dir, '__tests__/index.test.ts', 'test\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'test: 加测试']);

  const r = repo.run();

  assert.equal(r.code, 0);
  assert.match(r.stdout, /无发布产物改动/);
});

test('升了版本、之后没再动源码 ⇒ 通过', () => {
  const repo = bootstrapped();
  writePkg(repo.dir, '0.5.0');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'chore(release): 0.4.1 -> 0.5.0']);

  const r = repo.run();

  assert.equal(r.code, 0);
  // 锚点必须是这次版本提交本身，因此自那以后无改动
  assert.match(r.stdout, /无发布产物改动/);
});

test('升版本之后又改了源码 ⇒ 仍然报错（递进一次管不住后续改动）', () => {
  const repo = bootstrapped();
  writePkg(repo.dir, '0.5.0');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'chore(release): bump']);
  writeSource(repo.dir, 'index.ts', 'export const a = 3;\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'feat: 又改了']);

  const r = repo.run();

  assert.equal(r.code, 1, '版本声明之后又改源码，必须再次递进');
  assert.match(r.stderr, /个发布产物文件改动，而版本号自那次声明之后未再递进/);
});

test('锚点选的是最后一次版本变更，不是首次创建', () => {
  const repo = bootstrapped('0.4.0');
  // 第一次升版本
  writePkg(repo.dir, '0.4.1');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'chore(release): 0.4.0 -> 0.4.1']);
  // 升版本之后改源码
  writeSource(repo.dir, 'index.ts', 'export const a = 9;\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'feat: 改动']);

  const r = repo.run();

  assert.equal(r.code, 1);
  // 锚点应是那次升版本提交本身；报错里带上它的短 SHA，说明没退回到首次创建
  assert.match(r.stderr, /自上次版本声明（[0-9a-f]{8}）/);
});

test('tag 落后不影响漂移判定（拿 tag 当锚点正是旧实现的病根）', () => {
  const repo = bootstrapped('0.4.1');
  // 打一个远落后于版本号的 tag，模拟「发版忘了补 tag」
  repo.git(['tag', 'v0.3.0']);
  writeSource(repo.dir, 'index.ts', 'export const a = 4;\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'feat: 改源码']);

  const r = repo.run();

  assert.equal(r.code, 1, 'tag 落后不能让漂移检查空转');
});

test('版本已在工作区改过但没提交 ⇒ 报错并提示「尚未提交」', () => {
  const repo = bootstrapped('0.4.1');
  // 造出「版本已声明过后又改过源码」的已提交历史（否则没有漂移可报）
  writeSource(repo.dir, 'index.ts', 'export const a = 7;\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'feat: 改源码']);
  // 再把版本改到工作区但不提交
  writePkg(repo.dir, '0.5.0');

  const r = repo.run();

  assert.equal(r.code, 1);
  assert.match(r.stderr, /尚未提交/);
  assert.match(r.stderr, /0\.5\.0/);
});

/**
 * 已知局限（不改，写清楚）：脚本只看已提交历史（`tag..HEAD` / `anchor..HEAD`），
 * 工作区里未提交的改动不参与判定。CI 上无害 —— 检出的本来就是已提交代码。
 * 本地打包时如果源码改了没提交、版本也没动，门禁会放行；但这并不产生
 * 「版本号与实际内容不符」的发布物，真正的风险（同一版本号对应不同内容）
 * 仍然拦得住，因为那种情况下改动必然已经提交过。
 */
test('工作区有未提交的源码改动、版本也没动 ⇒ 放行（只看已提交历史）', () => {
  const repo = bootstrapped('0.4.1');
  writeSource(repo.dir, 'index.ts', 'export const a = 8;\n'); // 不 add、不 commit

  const r = repo.run();

  assert.equal(r.code, 0);
});

test('version 不是合法 semver ⇒ 失败', () => {
  const repo = makeRepo();
  alive.add(repo.dir);
  writePkg(repo.dir, 'not-a-version');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'chore: 乱写版本']);

  const r = repo.run();

  assert.equal(r.code, 1);
  assert.match(r.stderr, /不是合法 semver/);
});
