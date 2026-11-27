/**
 * 群名的输入规整：**唯一入口**，不要在调用处各写一遍 `trim()`。
 *
 * 为什么单独一个模块：改名这条链上有三处要判「这个名字到底算不算改」——
 * 弹窗的保存按钮、提交时的守卫、以及测试。三处各写一份 `trim()` 的话，
 * 「只删了首尾空格」这种情况在一处算改、另一处算没改，用户就会看到弹窗关了但名字没变。
 */

/** 群名长度上限：侧边栏一行只放得下这么多字，再长也只能靠 tooltip 看全 */
export const GROUP_NAME_MAX = 40;

/**
 * 返回要落库的新名字；`null` = 不用发请求（空名 / 与原名等价）。
 *
 * 空白折叠：中文输入法容易带全角空格，`a  b` 与 `a b` 视为同名，
 * 否则用户连按两次保存会看到「名字变了但其实只多了个空格」。
 */
export function normalizeGroupName(raw: string, current: string): string | null {
  const next = raw.trim().replace(/\s+/g, ' ').slice(0, GROUP_NAME_MAX);
  if (next === '') return null;
  if (next === current.trim().replace(/\s+/g, ' ')) return null;
  return next;
}
