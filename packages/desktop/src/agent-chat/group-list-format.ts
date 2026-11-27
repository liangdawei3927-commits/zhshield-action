/**
 * 群行第二行与右侧时间的格式化（纯函数，便于单测）。
 *
 * ## 为什么要解析 SQLite 的时间串
 *
 * `chat_message.created_at` 是 SQLite 的 `CURRENT_TIMESTAMP`，形如
 * `2026-11-25 10:00:00` 且**是 UTC**、不带时区标记。直接 `new Date('2026-11-25 10:00:00')`
 * 会被浏览器当成**本地时间**，于是东八区用户看到的「最后一条」时间早了 8 小时 ——
 * 表现为「刚才说的话显示成 8 小时前」。所以这里先补成 ISO（`T` + `Z`）再解析。
 *
 * ## 为什么时间格式学微信
 *
 * 侧边栏是「扫一眼找群」的地方：今天只给 `HH:mm`，昨天给「昨天」，
 * 今年内给「8月12日」，更早才给完整日期。信息密度随时间衰减，
 * 越近的越精确 —— 这也是微信/大多数 IM 的取舍。
 */
import type { GroupLastMessage } from './chat-contract';

/** SQLite DATETIME（UTC，无标记）与 ISO 串都要能解析；解析不出来返回 null */
export function parseDbTime(raw: string): Date | null {
  const text = raw.trim();
  if (text === '') return null;
  // 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DD HH:MM:SS.SSS' 一律按 UTC 解释
  const asUtc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text)
    ? `${text.replace(' ', 'T')}Z`
    : text;
  const date = new Date(asUtc);
  return Number.isNaN(date.getTime()) ? null : date;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 群行右上角的时间：今天 `17:24` / 昨天 / 今年 `8月12日` / 更早 `2025/8/12` */
export function formatGroupTime(raw: string, now: Date = new Date()): string {
  const date = parseDbTime(raw);
  if (!date) return '';
  if (sameDay(date, now)) return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(date, yesterday)) return '昨天';
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/**
 * 群行第二行：「谁：说了什么」。
 *
 * 空态分两种，因为它们指向不同的下一步：
 * 有成员但没说话 → 等你说第一句；没有成员 → 先去左侧 Agent 栏拉人。
 */
export function groupPreview(
  last: GroupLastMessage | null,
  hasMembers: boolean,
): string {
  if (!last) return hasMembers ? '还没有消息' : '空群 · 从左侧 Agent 栏拉人';
  const text = last.text.trim();
  return text === '' ? `${last.authorName}：…` : `${last.authorName}：${text}`;
}
