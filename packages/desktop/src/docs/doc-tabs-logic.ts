/**
 * 已打开文档的标签集（纯函数，无 React）。
 *
 * 2026-11-26 用户要求：「支持打开多份文档，显示多份文档后方便选择要关闭的文档」。
 * 于是「当前文件」从**一个路径**升级成**一有序列表 + 一个选中项**，两边必须
 * 同时更新（关掉中间某篇时选中项可能要换人），合在一起算才不会出现
 * 「列表里已经没了、选中还指着它」的中间态。
 *
 * 单独成文件的原因和 `doc-tree.ts` 一样：这类顺序 / 边界判断是能在 node 里
 * 一条条摁住的，混进 `useDocs` 就只能靠点界面验。
 */

/** 取文件名（无目录部分）；路径本来就是文件名时原样返回 */
function basename(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** 取父目录名；顶层文件返回空串 */
function parentOf(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.length > 1 ? (parts[parts.length - 2] ?? '') : '';
}

/**
 * 标签上显示的名字。
 *
 * 默认只显示文件名（路径太长，标签条放不下）。但 `docs/a.md` 与 `src/a.md`
 * 同名时，两枚一模一样的标签等于没有标签 —— 这时补一级父目录；补完还撞
 * 就退到完整路径。`all` 传当前打开的整批路径。
 */
export function tabLabel(path: string, all: readonly string[] = []): string {
  const name = basename(path);
  const rivals = all.filter((p) => basename(p) === name);
  if (rivals.length <= 1) return name;

  const dir = parentOf(path);
  if (!dir) return path;
  const sameDir = rivals.filter((p) => parentOf(p) === dir);
  return sameDir.length <= 1 ? `${dir}/${name}` : path;
}

/**
 * 打开一篇：已在列表里就**不重复添加**（再点一次只是切过去），
 * 新的一律追加到末尾 —— 标签顺序 = 打开顺序，跟用户的记忆一致。
 */
export function openDoc(paths: readonly string[], path: string): string[] {
  return paths.includes(path) ? [...paths] : [...paths, path];
}

/**
 * 关掉一篇。
 *
 * 关的不是当前这篇：列表少一个，选中项不变。
 * 关的是当前这篇：优先接**右边**那篇（关掉标签后视线自然往右落到相邻项），
 * 右边没有了就接左边；全关光则回到 `null`。
 */
export function closeDoc(
  paths: readonly string[],
  active: string | null,
  path: string,
): { paths: string[]; active: string | null } {
  const idx = paths.indexOf(path);
  if (idx === -1) return { paths: [...paths], active };

  const next = paths.filter((p) => p !== path);
  if (active !== path) return { paths: next, active };
  // 删掉 idx 之后，原来 idx+1 的元素落到了 idx 上
  return { paths: next, active: next[idx] ?? next[idx - 1] ?? null };
}
