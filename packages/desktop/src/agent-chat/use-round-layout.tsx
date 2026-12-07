/**
 * 消息流按轮排版所需的状态（2026-12-07）。
 *
 * 从 `MessageScrollBody` 抽出来：那里原本把「拉卡片 / 切轮次 / 造页脚 /
 * 滚动跳转」塞在组件里，函数越过行数与复杂度门禁；这里只负责算，
 * 组件负责画。
 */
import type { ReactNode } from 'react';
import type { ChatMessage } from './chat-core';
import type { RoundCardView } from './chat-contract';
import { useRoundCards } from './useRoundCards';
import { splitMessagesByRound } from './message-rounds';
import { RoundTaskCard } from './RoundFeed';

export interface RoundLayout {
  cards: RoundCardView[];
  /** 这条发言属于第几轮；`null` = 认不出（历史消息） */
  roundOfMessage: (m: ChatMessage) => number | null;
  /** 某轮最后一条消息之后的任务卡；没有步骤的轮次返回 null */
  renderFooter: (round: number) => ReactNode;
  /** 底部总览点某行：滚回该轮的内联卡片 */
  jumpToRound: (roundId: string) => void;
}

export function useRoundLayout(p: {
  sessionId: string | null;
  running: boolean;
  messages: readonly ChatMessage[];
  activeRound: number | null;
}): RoundLayout {
  const { cards } = useRoundCards(p.sessionId, p.running);
  const segments = splitMessagesByRound(p.messages, cards, p.activeRound);
  const roundById = new Map<string, number>();
  const cardByRound = new Map<number, RoundCardView>();
  for (const card of cards) cardByRound.set(card.round, card);
  for (const seg of segments) {
    if (seg.round === null) continue;
    for (const m of seg.messages) roundById.set(m.id, seg.round);
  }

  return {
    cards,
    roundOfMessage: (m) => roundById.get(m.id) ?? null,
    renderFooter: (round) => {
      const card = cardByRound.get(round);
      return card !== undefined && card.stepCount > 0 ? <RoundTaskCard card={card} /> : null;
    },
    jumpToRound: (roundId) => {
      document.getElementById(`round-task-${roundId}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    },
  };
}
