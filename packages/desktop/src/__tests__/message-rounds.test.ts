import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../agent-chat/chat-core';
import type { RoundCardView } from '../agent-chat/chat-contract';
import { splitMessagesByRound } from '../agent-chat/message-rounds';

const at = (hhmm: string): number => Date.parse(`2026-12-07T${hhmm}:00.000Z`);
const iso = (hhmm: string): string => `2026-12-07T${hhmm}:00.000Z`;

function message(id: string, hhmm: string): ChatMessage {
  return {
    id,
    kind: 'agent',
    agentKey: 'claude',
    name: 'Claude',
    content: '发言',
    failed: false,
    createdAt: at(hhmm),
    attachments: [],
  };
}

function card(round: number, start: string, end: string | undefined, userMessageId?: number): RoundCardView {
  return {
    roundId: `r${round}`,
    round,
    mode: 'debate',
    status: 'done',
    signal: null,
    todos: [],
    changedFiles: 0,
    costUsd: 0,
    tokens: 0,
    createdAt: iso(start),
    endedAt: end === undefined ? undefined : iso(end),
    userMessageId,
    files: [],
    stepCount: 1,
    commandCount: 0,
    undoable: false,
  };
}

describe('splitMessagesByRound', () => {
  it('用户消息早于开轮时间，也能按 id 落回它发起的那一轮', () => {
    const cards = [card(2, '08:20', '08:30', 5), card(1, '08:00', '08:10', 1)];
    const segments = splitMessagesByRound(
      [message('1', '07:59'), message('m1', '08:05'), message('5', '08:19'), message('m2', '08:25')],
      cards,
    );

    expect(segments.map((s) => s.round)).toEqual([1, 2]);
    expect(segments[0]?.messages.map((m) => m.id)).toEqual(['1', 'm1']);
    expect(segments[1]?.messages.map((m) => m.id)).toEqual(['5', 'm2']);
  });

  it('没有用户消息的续跑轮按起止时间落段', () => {
    const cards = [card(2, '08:10', '08:20'), card(1, '08:00', '08:10')];
    const segments = splitMessagesByRound(
      [message('a', '08:05'), message('b', '08:15')],
      cards,
    );

    expect(segments.map((s) => s.round)).toEqual([1, 2]);
    expect(segments[1]?.messages.map((m) => m.id)).toEqual(['b']);
  });

  it('比最后一张卡还新的消息落到当前轮，且没有卡可挂', () => {
    const segments = splitMessagesByRound(
      [message('a', '08:05'), message('b', '08:20')],
      [card(1, '08:00', '08:10')],
      2,
    );

    expect(segments.map((s) => s.round)).toEqual([1, 2]);
    expect(segments[1]?.card).toBeNull();
  });

  it('早于第一张卡的历史消息不硬塞进第一轮', () => {
    const segments = splitMessagesByRound(
      [message('old', '07:50'), message('a', '08:05')],
      [card(1, '08:00', '08:10')],
      1,
    );

    expect(segments.map((s) => s.round)).toEqual([null, 1]);
    expect(segments[0]?.card).toBeNull();
  });

  it('没有任何卡时，消息整体落到当前轮', () => {
    const segments = splitMessagesByRound(
      [message('a', '08:00'), message('b', '08:01')],
      [],
      1,
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]?.round).toBe(1);
    expect(segments[0]?.card).toBeNull();
  });

  it('老库没有 ended_at 时，用下一轮开轮时间封口，不把后续消息吞进上一轮', () => {
    const segments = splitMessagesByRound(
      [message('a', '08:05'), message('b', '08:15')],
      [card(2, '08:10', undefined), card(1, '08:00', undefined)],
      2,
    );

    expect(segments.map((s) => s.round)).toEqual([1, 2]);
    expect(segments[1]?.card?.round).toBe(2);
  });

  it('有更新的轮次在跑时，最后一张老卡不能截走新轮消息', () => {
    const segments = splitMessagesByRound(
      [message('late', '08:15')],
      [card(2, '08:10', undefined)],
      3,
    );

    expect(segments[0]?.round).toBe(3);
    expect(segments[0]?.card).toBeNull();
  });

  it('数据库 UTC 时间不带时区时按 UTC 解析，轮次窗口不偏移', () => {
    const utcCard: RoundCardView = {
      ...card(1, '08:00', '08:10'),
      createdAt: '2026-12-07 08:00:00',
      endedAt: '2026-12-07 08:10:00',
    };
    const segments = splitMessagesByRound([message('a', '08:05')], [utcCard]);

    expect(segments[0]?.round).toBe(1);
    expect(segments[0]?.card?.round).toBe(1);
  });

  it('时钟回拨不会把消息拉回上一轮（否则同一轮会出现两张卡）', () => {
    const cards = [card(2, '08:10', '08:20'), card(1, '08:00', '08:10')];
    const segments = splitMessagesByRound(
      [message('newer', '08:15'), message('older', '08:05')],
      cards,
    );

    expect(segments).toHaveLength(1);
    expect(segments[0]?.round).toBe(2);
    expect(segments[0]?.messages.map((m) => m.id)).toEqual(['newer', 'older']);
  });
});
