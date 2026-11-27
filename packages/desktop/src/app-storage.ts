/**
 * 应用级 localStorage 访问（渲染进程）。
 *
 * 为什么单独成一个模块：这个「取 localStorage，取不到就当没有」的写法在
 * `app-logic-projects.ts` 与 `app-logic-workspace.ts` 里各有一份，重构门禁把它记为
 * 重复代码。两处要处理的边界完全一样（隐私模式 / node 环境 / SSR / 访问抛 SecurityError），
 * 收敛到一处后，这些边界只需在一处想清楚。
 *
 * 注意：本模块**不**做任何键名或值语义的处理 —— 那只属于各自的业务模块。
 */

import type { PathStorage } from './project-selection';

/** 存储契约复用 `project-selection.ts` 的 Shape：两者都是「最小读写接口」，不另立第二份 */
export type KeyValueStorage = PathStorage;

/**
 * 取 localStorage；不可用时返回 null。
 *
 * `typeof localStorage === 'undefined'` 覆盖 node 环境与 SSR，
 * 而包一层 try 是因为某些隐私模式下**访问这个属性本身**就会抛 SecurityError。
 */
export function getLocalStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** 读取一个字符串键；存储不可用或键不存在时返回 null */
export function readStoredString(key: string): string | null {
  try {
    return getLocalStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 写入一个字符串键；写失败（配额满 / 隐私模式）静默，不影响本次会话可用性 */
export function writeStoredString(key: string, value: string): void {
  try {
    getLocalStorage()?.setItem(key, value);
  } catch {
    /* ignore */
  }
}
