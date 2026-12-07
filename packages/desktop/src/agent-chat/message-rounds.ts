/**
 * 把消息流按轮次切开（2026-12-07 用户要求）。
 *
 * 之前「任务过程」是底部一张聚合卡：所有轮次的步骤挤在一起，和消息流里
 * 每一轮的讨论对不上。用户的原话是「每轮讨论了什么、任务做了什么，对不上」。
 *
 * ## 为什么按起止时间而不是按消息内容猜
 *
 * 轮次摘要表（迁移 027）本来就存了 `started_at` / `ended_at`，还记了触发
 * 这一轮的用户消息 id。消息自己的 `createdAt` 和这两个时间同机、同源：
 * - 发起该轮的用户消息早于 `started_at`（先发言、再开轮），只能靠 id 认领；
 * - Agent 发言落在 `[started_at, ended_at]` 里，按时间落段即可。
 *
 * 不去猜「哪句话像开场白」：那种启发式一遇到续跑（没有用户消息）就失效。
 */
import type { ChatMessage } from './chat-core';
import type { RoundCardView } from './chat-contract';

export interface MessageRoundSegment {
  /** 该段的轮次；`null` = 认不出（早于第一张轮次摘要的历史消息） */
  round: number | null;
  /** 对应的轮次卡；`null` 表示这一轮还没收尾（正在跑，或没有摘要） */
  card: RoundCardView | null;
  messages: ChatMessage[];
}

/**
 * 数据库时间按 UTC 解析。
 *
 * SQLite 的 `CURRENT_TIMESTAMP` 写出来是 `"YYYY-MM-DD HH:MM:SS"`，不带时区，
 * 但它确实是 UTC。JS 会把这种串当本地时间解析，东八区整体偏 8 小时，
 * 轮次窗口就会错位 —— 消息落不进任何一轮，最后全被兜到当前轮，
 * 界面上看起来就是「任务卡又跑回底部聚合了」。
 */
function parseDbTime(value: string): number {
  const hasZone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value);
  const normalized = hasZone ? value : `${value.replace(' ', 'T')}Z`;
  return Date.parse(normalized);
}

function startOf(card: RoundCardView): number {
  const t = parseDbTime(card.createdAt);
  return Number.isFinite(t) ? t : 0;
}

function endOf(card: RoundCardView): number | null {
  if (card.endedAt === undefined) return null;
  const t = parseDbTime(card.endedAt);
  return Number.isFinite(t) ? t : null;
}

/**
 * 一条消息是否落在这张卡的认领窗口里。
 *
 * 老库没有 `ended_at`：用下一轮开轮时间封口。按「无上限」处理会把之后
 * 所有轮次的消息全吞进这一轮，卡片就挂错了位置。
 */
function withinRound(
  card: RoundCardView,
  next: RoundCardView | undefined,
  at: number,
  activeRound: number | null,
): boolean {
  const start = startOf(card);
  if (at < start) return false;
  const end = endOf(card);
  if (end !== null) return at <= end;
  if (next !== undefined) return at < startOf(next);
  // 最后一张老卡也没有收尾时间：只有「没有更新的轮次在跑」时才认
  return activeRound === null || activeRound <= card.round;
}

/** 先按发起消息 id 认领；认不到再找时间窗口 */
function cardFor(
  message: ChatMessage,
  ordered: readonly RoundCardView[],
  byUserMessage: ReadonlyMap<string, RoundCardView>,
  activeRound: number | null,
): RoundCardView | null {
  const byUser = byUserMessage.get(message.id);
  if (byUser !== undefined) return byUser;
  return (
    ordered.find((c, i) =>
      withinRound(c, ordered[i + 1], message.createdAt, activeRound),
    ) ?? null
  );
}

/** 比最后一张卡还新的消息落到当前轮；更早的认不出就不硬塞 */
function activeRoundFor(
  message: ChatMessage,
  ordered: readonly RoundCardView[],
  activeRound: number | null,
): number | null {
  if (activeRound === null) return null;
  const last = ordered[ordered.length - 1];
  if (last === undefined) return activeRound;
  const lastEdge = endOf(last) ?? startOf(last);
  return message.createdAt >= lastEdge ? activeRound : null;
}

function pushSegment(
  segments: MessageRoundSegment[],
  message: ChatMessage,
  round: number | null,
  card: RoundCardView | null,
): void {
  const prev = segments[segments.length - 1];
  if (prev !== undefined && prev.round === round) {
    prev.messages.push(message);
    return;
  }
  segments.push({ round, card, messages: [message] });
}

/**
 * 按轮切段。传入的 `cards` 可以是界面拿到的倒序（最新在前），这里自己排。
 *
 * `activeRound` 只用于「比最后一张卡还新的消息」：这一轮还在跑、摘要还没写，
 * 消息总得有个去处，落到当前轮上，界面不会给它挂卡（没有卡可挂）。
 */
export function splitMessagesByRound(
  messages: readonly ChatMessage[],
  cards: readonly RoundCardView[],
  activeRound: number | null = null,
): MessageRoundSegment[] {
  const ordered = [...cards].sort((a, b) => a.round - b.round || startOf(a) - startOf(b));
  const byUserMessage = new Map<string, RoundCardView>();
  for (const card of ordered) {
    if (card.userMessageId !== undefined) byUserMessage.set(String(card.userMessageId), card);
  }

  const segments: MessageRoundSegment[] = [];
  let lastRound: number | null = null;
  let lastCard: RoundCardView | null = null;

  for (const message of messages) {
    const card = cardFor(message, ordered, byUserMessage, activeRound);
    let round = card?.round ?? activeRoundFor(message, ordered, activeRound);
    // 时钟回拨或补写消息可能让轮次倒退；轮次只许前进，否则同一轮会在流里
    // 出现两张卡（一张在中间、一张在末尾），看起来像两轮
    if (round !== null && lastRound !== null && round < lastRound) {
      round = lastRound;
    }
    // 显式标注打破推断环：`lastCard` 在循环回边依赖本变量，靠推断会报 TS7022
    const resolvedCard: RoundCardView | null = round === lastRound ? lastCard : card;
    pushSegment(segments, message, round, resolvedCard);
    lastRound = round;
    lastCard = resolvedCard;
  }

  return segments;
}
