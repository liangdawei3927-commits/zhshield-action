/**
 * 侧边栏厂商的**可编辑顺序**（纯逻辑，不依赖 React / DOM）。
 *
 * ## 为什么目录不再够用
 *
 * `PROVIDER_CATALOG` 是产品约定（有哪几家、叫什么、什么色），顺序只是它的默认展示序。
 * 用户拖动排序后，顺序变成**用户偏好**：需要持久化、需要脏值归一化、还要被建群弹窗
 * 读到。把这件事塞进组件 state 会让「弹窗按什么顺序排列」变成不可推导的副作用，
 * 所以单独成模块：目录给候选集，本模块给次序。
 *
 * ## 三条不变量
 *
 * 1. **全集不变**：无论存了什么，结果恰好是目录里的每一家各一次 —— 排序不能让一家消失。
 * 2. **脏值不炸**：未知 id / 重复 / 非数组 / 坏 JSON 一律回落，不能让一条坏 localStorage
 *    把侧边栏清空（用户以为厂商被删了）。
 * 3. **补齐在尾部**：目录新增厂商后，老用户没排过它，按默认顺序追加到末尾，不插队。
 */
import { readStoredString, writeStoredString } from '../app-storage';
import { catalogEntry, PROVIDER_CATALOG, type ProviderCatalogEntry } from './provider-catalog';

/** localStorage key。带版本：将来换目录结构时可另起 v2，不误读老数据 */
export const PROVIDER_ORDER_KEY = 'zh.agent-provider-order.v1';

/** 目录默认顺序（侧边栏首次打开、存储不可用时用） */
export const DEFAULT_PROVIDER_ORDER: readonly string[] = PROVIDER_CATALOG.map((p) => p.id);

/**
 * 归一化任意输入为一份合法顺序。
 *
 * 先按输入顺序收已知且未重复的 id，再把目录里漏掉的按默认顺序补到末尾。
 * 这样「用户把 Claude 拖到最后」是有效偏好，而「用户存了一条没见过的 id」不会
 * 把 Claude 挤掉。
 */
export function normalizeProviderOrder(input: unknown): string[] {
  const known = new Set(DEFAULT_PROVIDER_ORDER);
  const seen = new Set<string>();
  const result: string[] = [];
  if (Array.isArray(input)) {
    for (const value of input) {
      if (typeof value !== 'string' || !known.has(value) || seen.has(value)) continue;
      seen.add(value);
      result.push(value);
    }
  }
  for (const id of DEFAULT_PROVIDER_ORDER) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}

/**
 * 把 `fromId` 移到 `toId` 的位置，返回新数组（不改入参）。
 *
 * 用「移动到目标位置」而不是「交换两者」：拖 A 到 B 上时 A 落在 B 原位置，
 * 中间几家顺延，符合常见列表拖拽的直觉。未知 id 或拖到自己身上返回归一化原序。
 */
export function reorderProvider(order: readonly string[], fromId: string, toId: string): string[] {
  const clean = normalizeProviderOrder(order);
  const from = clean.indexOf(fromId);
  const to = clean.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return clean;
  const next = [...clean];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** 两份顺序是否逐项相同 —— 用于避免同序拖动写盘 */
export function sameProviderOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** 读用户顺序；无存储 / 坏 JSON / 脏数据一律回落默认序 */
export function loadProviderOrder(): string[] {
  const raw = readStoredString(PROVIDER_ORDER_KEY);
  if (raw === null) return [...DEFAULT_PROVIDER_ORDER];
  try {
    return normalizeProviderOrder(JSON.parse(raw));
  } catch {
    return [...DEFAULT_PROVIDER_ORDER];
  }
}

/** 写用户顺序；写失败（隐私模式 / 配额满）静默，本次会话仍按新序显示 */
export function saveProviderOrder(order: readonly string[]): void {
  writeStoredString(PROVIDER_ORDER_KEY, JSON.stringify(normalizeProviderOrder(order)));
}

/**
 * 按给定顺序返回目录条目（侧边栏与建群列表共用的展示数据源）。
 *
 * 经过 normalize 补齐，返回值恒与目录等长；目录里查不到的 id 已被过滤，
 * 所以断言非空后可直接取，不需要在渲染层到处写 `!`。
 */
export function orderedProviders(order: readonly string[]): ProviderCatalogEntry[] {
  return normalizeProviderOrder(order)
    .map((id) => catalogEntry(id))
    .filter((entry): entry is ProviderCatalogEntry => entry !== undefined);
}
