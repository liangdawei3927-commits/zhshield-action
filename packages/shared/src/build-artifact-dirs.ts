/**
 * 可证明可由构建重新产出的目录名（垃圾判定与安全扫描共用同一份名单）。
 *
 * 只共享「名字」：garbage 侧按整棵子树判为可再生成，security 侧仅在项目根级
 * 识别同名目录（嵌套同名目录不视为垃圾）。两处匹配语义不同，不要合并判定逻辑。
 */
export const REGENERABLE_BUILD_DIRS: ReadonlySet<string> = new Set([
  'dist',
  'build',
  '.next',
  'coverage',
  '.turbo',
  '.cache',
  'release',
  'dist-electron',
]);
