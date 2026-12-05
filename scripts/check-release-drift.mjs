#!/usr/bin/env node
/**
 * 发布漂移门禁 —— 防止「代码改了一堆，版本号纹丝不动」。
 *
 * 为什么需要这道门（2026-10-29 实锤的根因）：
 *   0.2.0 之后累计 103 个提交（feat/fix 70 个）从未触发版本递进，版本号一直停在 0.2.0。
 *   客户端 electron-updater 的更新判定是「latest-mac.yml 的 version > 本地 app.getVersion()」，
 *   版本不变 ⇒ 客户端恒判定「已是最新」⇒ 那批修复一个都送不到用户机器上。
 *   版本号本身不该自动递增（semver 语义只能人定），但「忘了声明」必须立刻变红，
 *   而不是像这次一样静默漂移三个月。
 *
 * 判定逻辑（不依赖 PR/base branch，对本仓库「单人线性往 main 推」的场景同样成立）：
 *   取最近一个合法 X.Y.Z 语义 tag 作为「上一次发版」锚点：
 *   - package version > tag  ⇒ 已递进，等打 tag ⇒ 通过（仅提示）
 *   - package version == tag ⇒ 检查 tag..HEAD 有无影响发布产物的源码改动
 *       · 无改动 ⇒ 通过
 *       · 有改动 ⇒ **失败**（代码变了但版本没升，正是本次故障形态）
 *   - package version < tag  ⇒ 版本倒退 ⇒ 失败
 *   - 不存在任何合法 tag     ⇒ 首次发布，提示后放行（不做无谓阻断）
 *
 * 为什么不用 `changeset status --since=origin/main`：
 *   本仓库几乎全是直接推 main，CI 检出后 origin/main 就是 HEAD 自身，
 *   `--since` 永远为空 ⇒ 门禁结构上永不红。这正是必须换成「锚定 tag」的原因。
 *
 * 用法：
 *   node scripts/check-release-drift.mjs            # 默认硬失败（已作为 build:mac 前置）
 *   node scripts/check-release-drift.mjs --allow    # 逃逸舱：本地临时试包，明确承认本次不递进
 *   node scripts/check-release-drift.mjs --strict   # CI/发布通道：等同默认，语义显式化
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP_PKG = path.join(ROOT, 'packages/desktop/package.json');

const STRICT = process.argv.includes('--strict');
const ALLOW = process.argv.includes('--allow');

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * 纳入漂移统计的路径：能进入发布产物的源码目录。
 *
 * 这里用 JS 正则过滤，**不用 git pathspec**（2026-10-29 修的真缺陷）：
 * 原实现把路径交给了 `git diff --name-only tag..HEAD -- <pathspec...>`，
 * 其中「通配符 + 目录名」形式的 pathspec 恒不匹配 —— git 的通配 pathspec
 * 不做隐式递归补全，必须显式写到 `/**`。10-29 实测（同一 commit 区间）：
 *   git diff -- 带 `packages/(星)/src`        → 0 条
 *   git diff -- 带 `packages/(星)/src/(星)(星)` → 2 条
 * 于是门禁对**所有源码改动视而不见**，只剩 packages 下各包的直接文件
 * （如 package.json）能命中 ⇒ 一道看着在跑、实际 95% 恒绿的假门。
 * 发现契机：改完 electron/main.ts 后门禁仍报「自 v0.3.0 以来无发布产物改动」。
 * 改为「先取全量 diff，再在 JS 里过滤」，路径语义不再依赖 git 的 glob 规则。
 */
const INCLUDE_RE = [
  /^packages\/[^/]+\/(src|electron|bin|assets|presets)\//,
  /^packages\/[^/]+\/package\.json$/,
  /^packages\/desktop\/vite\.config\.ts$/,
];

/**
 * 反空转自检样本：每个样本都必须能被 INCLUDE_RE 命中至少一次。
 * 防止将来改正则时写成「永不匹配」，把门禁悄悄变回假绿。
 */
const INCLUDE_SAMPLES = [
  'packages/desktop/electron/main.ts',
  'packages/kernel/src/runner.ts',
  'packages/cli/bin/zhshield.mjs',
  'packages/kernel/assets/eslint/eslint.config.mjs',
  'packages/desktop/package.json',
  'packages/desktop/vite.config.ts',
];

/** 明确不算「发布产物改动」的：测试、文档、快照、覆盖率 */
const EXCLUDE_RE = [
  /(^|\/)__tests__\//,
  /(^|\/)test-results\//,
  /\.test\.tsx?$/,
  /\.spec\.tsx?$/,
  /\.snap$/,
  /\.md$/,
];

function readVersion() {
  return JSON.parse(readFileSync(DESKTOP_PKG, 'utf-8')).version ?? '';
}

/** 某个提交里 `packages/desktop/package.json` 的 version（用来判断版本改动是否已提交） */
function gitShowVersion(commit) {
  try {
    const raw = execFileSync('git', ['show', `${commit}:packages/desktop/package.json`], {
      cwd: ROOT,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(raw).version ?? '';
  } catch {
    return '';
  }
}

/**
 * 最近一个「合法语义版本」tag —— **只用于防止版本倒退**，不再充当漂移锚点。
 *
 * 必须白名单过滤：`v1` 是 zhshield-action 官方 Action 的 bundle 引用，
 * 它不是产品版本，把它当锚点会让整个判定错位。
 *
 * 用 tag 当漂移锚点是旧实现的病根（见 `versionBumpCommit`）。
 */
function latestReleaseTag() {
  try {
    const tags = execFileSync('git', ['tag', '-l', '--sort=-v:refname', '--merged', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    return tags.find((t) => /^v/.test(t) && SEMVER_RE.test(t.slice(1))) ?? '';
  } catch {
    return '';
  }
}

/** semver 数值段比较（预发布后缀不影响主版本号判定） */
function cmpVersion(a, b) {
  const pa = a.split('-')[0].split('.').map(Number);
  const pb = b.split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

/**
 * 版本号最后一次被修改的那个提交（`packages/desktop/package.json` 上
 * `"version"` 行的最后一次变更）。
 *
 * ## 为什么锚点必须是「版本修改提交」而不是「最近 tag」（2026-12-06 实锤）
 *
 * 原实现用最近的语义 tag 当锚点，逻辑是「版本 > tag ⇒ 已递进 ⇒ 放行」。
 * 可仓库里的 tag 停在 v0.3.0（10-29），而版本号在 11-15 就走到了 0.4.1 ——
 * 从此每次比较都是 `0.4.1 > 0.3.0`，门禁恒走「已递进」分支直接 exit 0，
 * **再也走不到「检查改动」那一段**。结果 11-15 之后 273 个发布产物文件、
 * 90 个提交全部从这道门禁底下溜过去（含整个多 Agent 协作功能）。
 *
 * 根因是「版本递进」与「打 tag」被当成了同一件事。tag 只在发版时补，
 * 而版本号应该在每次功能落地时就递进；拿 tag 当锚点，等于要求「没发版
 * 就别谈漂移」，把这道理所当然地废掉了。
 *
 * 改用「版本修改提交」后，判据回到它本来的问题：
 *   「自上次声明版本以来，有没有动过发布产物？」
 * 这与 tag 完全解耦，没发版也照样生效。
 */
function versionBumpCommit() {
  try {
    // 沿历史逐个提交读 `packages/desktop/package.json` 的 version，取最近
    // 一个「值与前一个提交不同」的提交。
    //
    // 为什么这么笨：试过的三条 git 捷径都不可靠（2026-12-06 实测）——
    // - `-S '"version"'`：该串恒出现一次，改了值次数不变，只会命中项目初始化；
    // - `-G <含空格正则>`：实测 Apple Git 2.39.5 上对 new-file 与普通改动均不命中；
    // - `-L '/"version"/,...:path'`：pathspec 语法在不同 git 版本上行为不一。
    // 锚点一旦取错（尤其是取成「项目初始提交」），漂移检查就会把全部历史算成
    // 一次改动量、或反过来恒放行 —— 这两种错误都会让门禁形同虚设。
    // 直接比较版本值没有这些语义陷阱，慢一点但每次调用只有几十个提交。
    const commits = execFileSync('git', ['rev-list', 'HEAD', '--', 'packages/desktop/package.json'], {
      cwd: ROOT,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (commits.length === 0) return '';

    // commits 是最新在前。对每个提交，与它的父提交（列表中的下一个）比版本：
    // 值不同 ⇒ 就是这个提交改了版本。从新往旧扫，第一个命中的即最近一次变更。
    for (let i = 0; i < commits.length; i++) {
      const v = gitShowVersion(commits[i]);
      const parentV = i + 1 < commits.length ? gitShowVersion(commits[i + 1]) : null;
      // 列表末端（最早的提交 / 该文件的首次创建）没有「前一个值」，跳过，
      // 避免把「项目初始化时的版本」误当成一次版本变更。
      if (parentV !== null && v !== parentV) return commits[i];
    }
    return ''; // 版本从未变过
  } catch {
    return '';
  }
}

/**
 * tag..HEAD 之间影响发布产物的改动文件（全量 diff + JS 过滤）。
 *
 * `since` 可以是 tag 名或提交 SHA —— 两者都是合法的 git revision。
 */
function driftFilesSince(since) {
  const out = execFileSync('git', ['diff', '--name-only', `${since}..HEAD`], {
    cwd: ROOT,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((f) => INCLUDE_RE.some((re) => re.test(f)))
    .filter((f) => !EXCLUDE_RE.some((re) => re.test(f)));
}

// 反空转自检（fail-closed）：样本必须被命中，否则门禁会退化成「永远说无改动」
const unmatchedSamples = INCLUDE_SAMPLES.filter((s) => !INCLUDE_RE.some((re) => re.test(s)));
if (unmatchedSamples.length > 0) {
  console.error(
    `[release-drift] ✗ 内部自检失败：以下样本路径未被任何 INCLUDE_RE 命中 —— ${unmatchedSamples.join(', ')}\n` +
      '  说明路径过滤器写坏了，门禁会静默放行所有源码改动。请先修正 INCLUDE_RE。',
  );
  process.exit(1);
}

const pkgVersion = readVersion();

if (!SEMVER_RE.test(pkgVersion)) {
  console.error(
    `[release-drift] ✗ packages/desktop/package.json 的 version "${pkgVersion}" 不是合法 semver`,
  );
  process.exit(1);
}

const fixHint = [
  '  修复任选其一：',
  '  · 语义递进：pnpm --filter @zh/desktop exec npm version minor --no-git-tag-version',
  '    （patch / minor / major 按改动性质自行判断，工具无法代劳）',
  '  · 或写 changeset 后跑 pnpm changeset:version',
  '  · 本地临时试包确实不想递进：node scripts/check-release-drift.mjs --allow',
].join('\n');

// ── 一、版本倒退：拿已发布的 tag 兜底，防止把版本号改小 ──────────────
const tag = latestReleaseTag();
if (tag) {
  const tagVersion = tag.replace(/^v/, '');
  if (cmpVersion(pkgVersion, tagVersion) < 0) {
    console.error(
      `[release-drift] ✗ 版本倒退：tag ${tag} 对应 ${tagVersion}，而 packages/desktop 当前为 ${pkgVersion}。\n${fixHint}`,
    );
    process.exit(1);
  }
}

// ── 二、漂移：自「版本号最后一次声明」以来，有没有动过发布产物 ────────
const anchor = versionBumpCommit();
if (!anchor) {
  // 拿不到锚点就 fail-closed：宁可被看见，也不要重演「门禁空转三个月」
  console.error(
    '[release-drift] ✗ 找不到版本号的修改提交（无法确定漂移锚点）。\n' +
      '  通常是浅克隆导致（CI 需 fetch-depth: 0），或 packages/desktop/package.json 从未提交过。',
  );
  process.exit(1);
}

let files = [];
try {
  files = driftFilesSince(anchor);
} catch (err) {
  console.error(
    `[release-drift] ✗ 无法计算 ${anchor.slice(0, 8)}..HEAD 的改动（${err.message}）。浅克隆请加 fetch-depth: 0。\n${fixHint}`,
  );
  process.exit(1);
}

if (files.length === 0) {
  console.log(
    `[release-drift] ✓ 自版本 ${pkgVersion} 声明以来无发布产物改动，无需递进。` +
      (tag ? '' : '（提示：尚无合法语义 tag，发版后请补 v' + pkgVersion + '）'),
  );
  process.exit(0);
}

const shown = files.slice(0, 15);
const rest = files.length - shown.length;
const anchorInTree = execFileSync('git', ['log', '-1', '--format=%H', anchor, '--'], {
  cwd: ROOT,
  encoding: 'utf-8',
  stdio: ['ignore', 'pipe', 'ignore'],
}).trim();
// 版本号已在工作区改过、但还没提交 ⇒ 锚点仍是旧的。此时报「版本号未递进」会
// 让人对着一个已经改过的版本号发愣，所以分开说：先把版本改动提交掉。
const pendingBump = pkgVersion !== gitShowVersion(anchorInTree);
console.error(
  [
    `[release-drift] ✗ 自上次版本声明（${anchor.slice(0, 8)}）以来有 ${files.length} 个发布产物文件改动，而版本号自那次声明之后未再递进。`,
    '  版本号不变 ⇒ 客户端 electron-updater 比对 latest-mac.yml 后判定「已是最新」，这批改动一个都送不到用户端。',
    ...(pendingBump
      ? [`  检测到工作区已把版本改为 ${pkgVersion}，但**尚未提交** —— 提交后门禁即可通过。`]
      : []),
    '  涉及文件：',
    ...shown.map((f) => `    - ${f}`),
    ...(rest > 0 ? [`    … 另有 ${rest} 个`] : []),
    pendingBump ? '' : fixHint,
  ]
    .filter((line) => line !== '')
    .join('\n'),
);

if (ALLOW) {
  console.warn('[release-drift] ⚠ 已指定 --allow，本次放行。**严禁**用于对外发布的安装包。');
  process.exit(0);
}

if (!STRICT) {
  console.error(
    '[release-drift] 本地打包确需跳过，加 --allow；这是留给开发者的临时逃逸舱，CI 通道请勿使用。',
  );
}

process.exit(1);
