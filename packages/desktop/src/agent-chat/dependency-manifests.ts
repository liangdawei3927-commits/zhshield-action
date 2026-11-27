/**
 * 各语言生态的依赖清单文件名。
 *
 * 两个互不相干的判断都要用到这一组名字，故集中在此，避免各写一份后漂移：
 *   · `chat-permission.ts` 的 `PROTECTED_NAMES` —— 这些文件「不许 Agent 改」；
 *   · `electron/profile-drift.ts` 的 `WATCHED_MANIFESTS` —— 这些文件「改了要重探画像」。
 *
 * 两个集合的**其余成员并不相同**（前者含凭据与 CI 配置，后者含非 JS 生态清单），
 * 所以只共用本文件这一组，不合并集合本身。
 */

/** JS 生态：任一包管理器的写入都意味着依赖树变了 */
export const JS_LOCKFILES = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
] as const;
