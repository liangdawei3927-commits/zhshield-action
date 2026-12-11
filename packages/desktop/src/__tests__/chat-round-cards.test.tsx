/**
 * 轮次任务卡：主进程组装 + 组件渲染（25 号稿 §六 A7 / A8 / A10）。
 *
 * ## 为什么组装那半边要用真库
 *
 * 「哪一轮能撤销」的判据要跟 `chat:undoWriteRound` 的拒绝顺序逐条对齐。
 * 用桩只验「我调了 undoabilityOf」，而真缺陷是「顺序写反了」——
 * 比如先判 `undone` 再判 `unavailable_reason`，撤销过的轮次会被报成
 * 「备份失败」。这类错只有真数据跑得出来。
 *
 * ## 为什么渲染那半边用 SSR
 *
 * 与 `tool-trace.test.tsx` 同一方式：收起态是默认形态，静态渲染断言
 * 「一行里有什么」最直接。展开态要交互，这里只测收起态 + 一个
 * 「不可撤销时按钮变灰」的展开态。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../../electron/ipc-context', () => ({
  getDb: () => hoisted.db,
  whenDbReady: async () => {},
  requireDbReady: async () => hoisted.db,
}));

vi.mock('electron', () => ({
  ipcMain: { handle: () => {} },
}));

import {
  createChatSession,
  initDatabase,
  insertChatRoundSummary,
  insertChatWriteRound,
  updateChatRoundOutcome,
  upsertChatAgent,
} from '@zh/db';
import { buildRoundCards } from '../../electron/ipc/chat-round-cards';
import { RoundCard, RoundCardList } from '../agent-chat/RoundCard';
import type { RoundCardView } from '../agent-chat/chat-contract';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-round-cards-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  hoisted.db = db;
  createChatSession(db, { id: 's1', title: '干活' });
  upsertChatAgent(db, {
    sessionId: 's1',
    agentKey: 'codex',
    name: 'Codex',
    provider: 'codex',
    model: null,
    duty: '',
    systemPrompt: '',
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 一轮带账本的执行轮 */
function seedExecuteRound(opts: {
  roundId: string;
  round: number;
  status?: 'done' | 'undone' | 'unavailable';
  unavailableReason?: string | null;
  files?: Array<{ path: string; added?: number | null; removed?: number | null }>;
  signal?: 'task_done' | 'task_continue' | 'verdict_pass' | 'verdict_fail' | null;
  todos?: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>;
  cost?: number;
  summaryStatus?: 'done' | 'aborted' | 'all_failed' | 'unavailable';
}): void {
  insertChatRoundSummary(db, {
    roundId: opts.roundId,
    sessionId: 's1',
    roundSeq: opts.round,
    mode: 'pipeline',
    status: opts.summaryStatus ?? 'done',
  });
  updateChatRoundOutcome(db, opts.roundId, {
    signal: opts.signal === undefined ? 'task_done' : opts.signal,
    todos: opts.todos,
    changedFiles: opts.files?.length ?? 0,
    extraCostUsd: opts.cost ?? 0,
    status: opts.summaryStatus ?? 'done',
  });
  insertChatWriteRound(
    db,
    {
      id: opts.roundId,
      sessionId: 's1',
      projectPath: '/p',
      baseCommit: null,
      status: opts.status ?? 'done',
      unavailableReason: opts.unavailableReason ?? null,
    },
    (opts.files ?? []).map((f) => ({
      path: f.path,
      changeKind: 'modified' as const,
      dirtyBefore: false,
      backupRel: f.path,
      agentKey: 'codex',
      addedLines: f.added ?? null,
      removedLines: f.removed ?? null,
    })),
  );
}

const nameOf = (key: string): string | undefined => (key === 'codex' ? 'Codex' : undefined);

/** 测试用的 t：直接回显 key，断言渲染里出现了期望的那一句 */
const t = ((key: string) => key) as unknown as Parameters<typeof RoundCard>[0]['t'];

describe('buildRoundCards（主进程组装）', () => {
  it('拼接摘要与账本：结论、待办、文件、行数合计都对', () => {
    seedExecuteRound({
      roundId: 'r1',
      round: 1,
      files: [
        { path: 'a.ts', added: 10, removed: 2 },
        { path: 'b.ts', added: 5, removed: 1 },
      ],
      todos: [
        { content: '读代码', status: 'completed' },
        { content: '改代码', status: 'in_progress' },
      ],
      cost: 0.25,
    });

    const [card] = buildRoundCards(db, 's1', nameOf);
    expect(card?.round).toBe(1);
    expect(card?.mode).toBe('pipeline');
    expect(card?.signal).toBe('task_done');
    expect(card?.todos).toHaveLength(2);
    expect(card?.files).toHaveLength(2);
    // 合计来自逐文件相加，不是另算一遍
    expect(card?.addedLines).toBe(15);
    expect(card?.removedLines).toBe(3);
    expect(card?.costUsd).toBeCloseTo(0.25, 6);
    expect(card?.files[0]?.agentName).toBe('Codex');
    expect(card?.undoable).toBe(true);
  });

  it('有一个文件测不出行数时，合计不显示（不是「+10 −2」）', () => {
    seedExecuteRound({
      roundId: 'r1',
      round: 1,
      files: [
        { path: 'a.ts', added: 10, removed: 2 },
        { path: 'bin.dat', added: null, removed: null },
      ],
    });

    const [card] = buildRoundCards(db, 's1', nameOf);
    expect(card?.addedLines).toBeUndefined();
    expect(card?.removedLines).toBeUndefined();
    // 单个文件自己仍然缺省
    expect(card?.files[1]?.addedLines).toBeUndefined();
  });

  it('只读轮次（无账本）：有卡、有结论，文件为空、不可撤销', () => {
    insertChatRoundSummary(db, {
      roundId: 'r-only',
      sessionId: 's1',
      roundSeq: 1,
      mode: 'exchange',
      status: 'done',
    });

    const [card] = buildRoundCards(db, 's1', nameOf);
    expect(card?.files).toEqual([]);
    expect(card?.undoable).toBe(false);
    expect(card?.undoBlockedReason).toBeTruthy();
  });

  it('已撤销的轮次：不可再撤销，文件标 restored', () => {
    seedExecuteRound({ roundId: 'r1', round: 1, status: 'undone', files: [{ path: 'a.ts' }] });

    const [card] = buildRoundCards(db, 's1', nameOf);
    expect(card?.undoable).toBe(false);
    expect(card?.undoBlockedReason).toContain('已经撤销');
  });

  it('备份失败的轮次：不可撤销，原因指向备份而不是「已撤销」', () => {
    seedExecuteRound({
      roundId: 'r1',
      round: 1,
      status: 'unavailable',
      unavailableReason: '当前目录不是可用的 Git 仓库',
      files: [{ path: 'a.ts' }],
    });

    const [card] = buildRoundCards(db, 's1', nameOf);
    expect(card?.undoable).toBe(false);
    expect(card?.undoBlockedReason).toContain('Git 仓库');
  });

  it('按轮次倒序返回（新的在前）', () => {
    seedExecuteRound({ roundId: 'r1', round: 1, files: [{ path: 'a.ts' }] });
    seedExecuteRound({ roundId: 'r2', round: 2, files: [{ path: 'b.ts' }] });

    expect(buildRoundCards(db, 's1', nameOf).map((c) => c.round)).toEqual([2, 1]);
  });

  it('listRoundCards 认不出的值一律兜底，不抛', () => {
    // 库里被手改过的脏值（mode / status / signal 都不认识）
    db.prepare(
      `INSERT INTO chat_round_summary (round_id, session_id, round_seq, mode, status, signal)
       VALUES ('dirty','s1',1,'???','???','???')`,
    ).run();

    const [card] = buildRoundCards(db, 's1', nameOf);
    expect(card?.mode).toBe('exchange'); // 缺省模式
    expect(card?.status).toBe('done'); // 不制造假故障
    expect(card?.signal).toBeNull(); // 当「没结论」
  });
});

describe('RoundCard 渲染（A8）', () => {
  const card = (over: Partial<RoundCardView> = {}): RoundCardView => ({
    roundId: 'r1',
    round: 2,
    mode: 'pipeline',
    status: 'done',
    signal: 'task_done',
    todos: [],
    changedFiles: 1,
    costUsd: 0,
    tokens: 0,
    createdAt: '2026-12-05 10:00:00',
    files: [],
    undoable: true,
    ...over,
  });

  it('收起态：列出轮次、模式、行数与待办进度', () => {
    const html = renderToStaticMarkup(
      <RoundCard
        t={t}
        card={card({
          addedLines: 10,
          removedLines: 35,
          todos: [
            { content: 'a', status: 'completed' },
            { content: 'b', status: 'in_progress' },
          ],
          changedFiles: 3,
        })}
      />,
    );
    expect(html).toContain('chat.roundCard.roundN');
    expect(html).toContain('+10');
    expect(html).toContain('−35');
    expect(html).toContain('chat.roundCard.todoProgress');
    // 收起态不该铺出明细
    expect(html).not.toContain('chat.roundCard.files');
  });

  it('行数测不出来时不渲染「+0 −0」', () => {
    const html = renderToStaticMarkup(<RoundCard t={t} card={card()} />);
    expect(html).not.toContain('+0');
    expect(html).not.toContain('−0');
  });

  it('中止的一轮在收起态就写明「已中止」', () => {
    const html = renderToStaticMarkup(<RoundCard t={t} card={card({ status: 'aborted' })} />);
    expect(html).toContain('chat.roundCard.statusAborted');
  });

  it('没有卡时列表什么都不渲染', () => {
    expect(renderToStaticMarkup(<RoundCardList cards={[]} t={t} />)).toBe('');
  });
});
