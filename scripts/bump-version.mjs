#!/usr/bin/env node
/**
 * 按「自上次版本声明以来的提交」自动推断并写入版本递进级别。
 *
 * ## 为什么需要它
 *
 * `check-release-drift.mjs` 只能**发现**漂移（报错阻断），不能替你决定该升到
 * 哪个号。而这个决定一旦靠人记，就会重演 2026-11-15 → 12-06 那次：三周 90 个
 * 提交、273 个发布产物改动全挤在同一个 0.4.1 里，用户一个更新都收不到。
 *
 * 所以把「该升哪一级」也从人脑里拿走，留给脚本按约定式提交推导：
 *   - 有 `type!:` 或 `BREAKING CHANGE`  ⇒ major
 *   - 有 `feat:`                        ⇒ minor
 *   - 只有 `fix:` / `perf:` 等          ⇒ patch
 *
 * ## 为什么不干脆每次打包 +1
 *
 * 版本号是给用户和更新链路读的语义，不是计数器。无脑 patch+1 会把
 * 「加了一个功能」和「修了一个错字」标成同一件事，changelog 也就没法读。
 * 按提交类型推导既自动化、又保住语义。
 *
 * ## 与漂移门禁的分工
 *
 * 本脚本是「决定并写入」，漂移门禁是「检查有没有忘了做」。
 * `build:mac` 先跑本脚本（自动补上），门禁随后自然会过 —— 只有在本脚本
 * 无法判断（拿不到提交、版本非法）时才让门禁兜底报错。
 *
 * 用法：
 *   node scripts/bump-version.mjs            # 推断并写入（幂等：已升过则跳过）
 *   node scripts/bump-version.mjs --dry-run  # 只打印将要发生的递进
 *   node scripts/bump-version.mjs --level minor  # 强制指定级别（人工覆盖推导）
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP_PKG = path.join(ROOT, 'packages/desktop/package.json');
const CHANGELOG = path.join(ROOT, 'packages/desktop/CHANGELOG.md');

const DRY_RUN = process.argv.includes('--dry-run');
const FORCED_LEVEL = (() => {
  const i = process.argv.indexOf('--level');
  const v = i >= 0 ? process.argv[i + 1] : '';
  return ['patch', 'minor', 'major'].includes(v) ? v : '';
})();

/** 能进入发布产物的路径（与 check-release-drift.mjs 的 INCLUDE_RE 保持一致） */
const INCLUDE_RE = [
  /^packages\/[^/]+\/(src|electron|bin|assets|presets)\//,
  /^packages\/[^/]+\/package\.json$/,
  /^packages\/desktop\/vite\.config\.ts$/,
];
const EXCLUDE_RE = [/(^|\/)__tests__\//, /\.test\.tsx?$/, /\.spec\.tsx?$/, /\.snap$/, /\.md$/];

const git = (args) =>
  execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 32 * 1024 * 1024,
  });

function readPkg() {
  return JSON.parse(readFileSync(DESKTOP_PKG, 'utf-8'));
}

function gitShowVersion(sha) {
  try {
    return JSON.parse(git(['show', `${sha}:packages/desktop/package.json`])).version ?? '';
  } catch {
    return '';
  }
}

/**
 * 版本号最后一次声明的提交 —— 与 check-release-drift.mjs 同一套算法。
 *
 * 刻意重复而不抽公共模块：两个脚本都是「无依赖、单文件可跑」的形态，
 * 被 CI 和其它 submodule（zhshield-action）直接调用。抽公共模块会让
 * 调用方多一条路径依赖，收益不抵风险。代价是改锚点规则要改两处，
 * 已用注释互相指认。
 */
function versionBumpCommit() {
  const commits = git(['rev-list', 'HEAD', '--', 'packages/desktop/package.json'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = 0; i < commits.length; i++) {
    const v = gitShowVersion(commits[i]);
    const parentV = i + 1 < commits.length ? gitShowVersion(commits[i + 1]) : null;
    if (parentV !== null && v !== parentV) return commits[i];
  }
  return '';
}

/** 锚点之后、影响发布产物的提交（含标题，用于判类型） */
function commitsSince(anchor) {
  const out = git(['log', '--format=%H%x00%s', `${anchor}..HEAD`]);
  const rows = out
    .split('\n')
    .map((line) => line.split('\x00'))
    .filter((parts) => parts.length === 2 && parts[0])
    .map(([sha, subject]) => ({ sha, subject }));

  const relevant = [];
  for (const { sha, subject } of rows) {
    const files = git(['diff', '--name-only', `${sha}~1..${sha}`])
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const touchesRelease = files.some(
      (f) => INCLUDE_RE.some((re) => re.test(f)) && !EXCLUDE_RE.some((re) => re.test(f)),
    );
    if (touchesRelease) relevant.push({ sha, subject });
  }
  return relevant;
}

function inferLevel(commits) {
  if (commits.length === 0) return '';
  const subjects = commits.map((c) => c.subject);
  if (subjects.some((s) => /^[a-z]+(\([^)]*\))?!:/.test(s) || /BREAKING CHANGE/.test(s))) {
    return 'major';
  }
  if (subjects.some((s) => /^feat(\([^)]*\))?!?:/.test(s))) return 'minor';
  // 有 fix/perf/refactor 等也值得发一次 patch —— 只要动过发布产物就要有号
  return 'patch';
}

function bump(version, level) {
  const [maj, min, pat] = version.split('-')[0].split('.').map(Number);
  if (level === 'major') return `${maj + 1}.0.0`;
  if (level === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

// ── 主流程 ──────────────────────────────────────────────────────────
const pkg = readPkg();
const current = pkg.version ?? '';

if (!/^\d+\.\d+\.\d+/.test(current)) {
  console.error(`[bump-version] ✗ 当前版本 "${current}" 不是合法 semver，无法自动递进`);
  process.exit(1);
}

const anchor = versionBumpCommit();
if (!anchor) {
  console.error(
    '[bump-version] ✗ 找不到版本号修改提交（浅克隆需 fetch-depth: 0），无法确定起点',
  );
  process.exit(1);
}

const commits = commitsSince(anchor);
if (commits.length === 0) {
  console.log(`[bump-version] 自版本 ${current} 声明以来无发布产物改动，版本保持不变`);
  process.exit(0);
}

const level = FORCED_LEVEL || inferLevel(commits);
if (!level) {
  console.log('[bump-version] 无法从提交推断递进级别，保持不变');
  process.exit(0);
}

const next = bump(current, level);

console.log(
  `[bump-version] ${current} → ${next}（${level}；依据 ${commits.length} 个发布产物提交）`,
);
for (const c of commits.slice(0, 8)) console.log(`    - ${c.subject}`);
if (commits.length > 8) console.log(`    … 另有 ${commits.length - 8} 个`);

if (DRY_RUN) {
  console.log('[bump-version] --dry-run，未写入');
  process.exit(0);
}

pkg.version = next;
writeFileSync(DESKTOP_PKG, `${JSON.stringify(pkg, null, 2)}\n`);

// changelog：只补占位，细节仍由人/发版流程完善。不写的话下一个版本
// 就没法回答「这个号里有什么」。
try {
  const log = readFileSync(CHANGELOG, 'utf-8');
  const section = [
    `## ${next}`,
    '',
    `### ${level === 'patch' ? 'Patch' : level === 'major' ? 'Major' : 'Minor'} Changes`,
    '',
    ...commits.map((c) => `- ${c.subject}`),
    '',
    '',
  ].join('\n');
  const idx = log.indexOf('\n## ');
  const nextLog = idx >= 0 ? `${log.slice(0, idx + 1)}${section}${log.slice(idx + 1)}` : `${log}\n${section}`;
  writeFileSync(CHANGELOG, nextLog);
  console.log(`[bump-version] 已写入 CHANGELOG.md 的 ${next} 段`);
} catch (err) {
  console.warn(`[bump-version] ⚠ CHANGELOG 更新失败（${err.message}），版本号已写入`);
}

console.log(
  `[bump-version] 完成。记得：git add packages/desktop/package.json packages/desktop/CHANGELOG.md && git commit`,
);
