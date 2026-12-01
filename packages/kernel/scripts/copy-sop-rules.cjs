const fs = require('fs');
const path = require('path');

const srcDir = path.join(__dirname, '..', 'src', 'sop');
const distDir = path.join(__dirname, '..', 'dist', 'sop');
const assetsSrcDir = path.join(__dirname, '..', 'assets');
const assetsDistDir = path.join(__dirname, '..', 'dist', 'assets');

const YAML_EXT = /\.ya?ml$/i;

/**
 * 本脚本是否「拥有」这个文件。
 * SOP 目录只同步 YAML（dist/sop 里同时有 tsc 编出的 .js，不能整体清空）；
 * assets 目录整体镜像，全部拥有。
 */
function isOwned(name, onlyYaml) {
  return !onlyYaml || YAML_EXT.test(name);
}

/** 递归拷贝目录下所有文件（SOP 规则只保留 YAML；assets 全部保留） */
function copyFiles(dir, rootDir, distRoot, onlyYaml) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, srcPath);
    const destPath = path.join(distRoot, relPath);
    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      copyFiles(srcPath, rootDir, distRoot, onlyYaml);
    } else if (entry.isFile() && isOwned(entry.name, onlyYaml)) {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(srcPath, destPath);
      console.log(`  [copy] ${relPath}`);
    }
  }
}

/**
 * 删除 dist 里「源侧已不存在」的本脚本所属文件，并回收空目录。
 *
 * 为什么必须有这一步：`copyFileSync` 只增不减，任何被删除或改名的规则都会在
 * dist 里永生。2026-10-31 删掉 `garbage/scan/cleanup/duplicate-code.yml` 后，
 * `kernel/dist` 至今仍留着它，而打包运行时 `resolveDefaultSopRulesDir()`
 * 指向的正是 `kernel/dist` —— 结果源码态 48 条、打包态 49 条，
 * 已被产品决定不再上报的规则在发布包里继续上报。
 */
function pruneStale(dir, rootDir, distRoot, onlyYaml) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const distPath = path.join(dir, entry.name);
    const relPath = path.relative(distRoot, distPath);
    const srcPath = path.join(rootDir, relPath);
    if (entry.isDirectory()) {
      pruneStale(distPath, rootDir, distRoot, onlyYaml);
      // 目录清空后一并移除，避免 dist 里留下一层层空壳
      if (fs.existsSync(distPath) && fs.readdirSync(distPath).length === 0) {
        fs.rmdirSync(distPath);
      }
    } else if (entry.isFile() && isOwned(entry.name, onlyYaml) && !fs.existsSync(srcPath)) {
      fs.unlinkSync(distPath);
      console.log(`  [prune] ${relPath}`);
    }
  }
}

console.log('Copying SOP YAML rules to dist...');
copyFiles(srcDir, srcDir, distDir, true);
console.log('Pruning stale SOP YAML from dist...');
pruneStale(distDir, srcDir, distDir, true);
console.log('Copying assets to dist...');
copyFiles(assetsSrcDir, assetsSrcDir, assetsDistDir, false);
console.log('Pruning stale assets from dist...');
pruneStale(assetsDistDir, assetsSrcDir, assetsDistDir, false);
console.log('Done.');
