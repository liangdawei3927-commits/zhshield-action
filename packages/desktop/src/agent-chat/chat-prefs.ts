/**
 * 输入区三个选择器的「记忆」：会话模式 / 写权限档位 / 让谁回答。
 *
 * ## 为什么要记忆
 *
 * 这三个选择器原先都跟着会话重置：换群、重开应用一律回到默认档。
 * 用户 2026-11-28 的反馈是「手动选完，每次一结束又回到默认，每次都得再选一次」——
 * 一旦用户表达过偏好（比如常驻辩论、常驻 @Claude），那就是**应用级偏好**，
 * 不该被一次会话切换抹掉。所以把它落到 localStorage，并在初始化时读回。
 *
 * ## 为什么和 provider-order 分开
 *
 * 那个模块管厂商排序，语义与存储键都不同；本模块只做「读回来要归一化、写出去要
 * 脏值不炸」这两条，键名各自带版本（v1），将来换结构另起 v2 不会误读老数据。
 *
 * ## 一条安全边界
 *
 * `@选人` 与 `模式` 读了之后都要在下游再判一次（`pickSpeakers` 会过滤掉不存在的
 * key、执行档选中时上层会把权限抬到可改代码），这里只负责如实存、如实取，
 * 不承担任何业务判定。
 */
import { readStoredString, writeStoredString } from '../app-storage';
import { normalizeSessionMode, type ChatSessionMode } from './chat-session-mode';
import { normalizeChatPermission, type ChatPermission } from './chat-permission';

/** 会话模式记忆键（带版本：将来换结构另起 v2，不误读老数据） */
export const CHAT_MODE_KEY = 'zh.chat-session-mode.v1';
/** 写权限档位记忆键 */
export const CHAT_PERMISSION_KEY = 'zh.chat-permission.v1';
/** @ 选人记忆键（存单个 key 的数组，与 `mention: string[]` 同形） */
export const CHAT_MENTION_KEY = 'zh.chat-mention.v1';

/** 读会话模式；无存储 / 脏值回落 `fallback`（调用方传默认档） */
export function loadChatMode(fallback: ChatSessionMode): ChatSessionMode {
  const raw = readStoredString(CHAT_MODE_KEY);
  return raw === null ? fallback : normalizeSessionMode(raw);
}

/** 写会话模式；写失败（隐私模式 / 配额满）静默，本次会话仍按当前值生效 */
export function saveChatMode(mode: ChatSessionMode): void {
  writeStoredString(CHAT_MODE_KEY, mode);
}

/** 读写权限档位；无存储 / 脏值回落 `fallback` */
export function loadChatPermission(fallback: ChatPermission): ChatPermission {
  const raw = readStoredString(CHAT_PERMISSION_KEY);
  return raw === null ? fallback : normalizeChatPermission(raw);
}

/** 写权限档位 */
export function saveChatPermission(permission: ChatPermission): void {
  writeStoredString(CHAT_PERMISSION_KEY, permission);
}

/**
 * 读 @ 选人。选择器是**单选**，故只保留至多一个 key；空数组 = 所有 Agent。
 *
 * 坏 JSON / 非数组 / 非字符串一律当「没有记忆」，不能让一条坏存储把群聊的默认
 * 「所有 Agent」顶成空指针。
 */
export function loadChatMention(): string[] {
  const raw = readStoredString(CHAT_MENTION_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const keys = parsed.filter((v): v is string => typeof v === 'string' && v.length > 0);
    return keys.slice(0, 1);
  } catch {
    return [];
  }
}

/** 写 @ 选人：只存至多一个 key，空数组存成 `[]`（= 所有 Agent） */
export function saveChatMention(keys: readonly string[]): void {
  writeStoredString(CHAT_MENTION_KEY, JSON.stringify(keys.slice(0, 1)));
}
