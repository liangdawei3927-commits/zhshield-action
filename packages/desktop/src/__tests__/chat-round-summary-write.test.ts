/**
 * 轮次摘要的写入侧（25 号稿 §六 A2 / A3 / A4 / A9）。
 *
 * ## 为什么要用真库跑 `runRound`
 *
 * 这三条断言的是「这一轮到底往库里写了什么」：只读档有没有摘要、中止的那一轮
 * 是不是记成 `aborted`、全员失败是不是 `all_failed`、待办有没有留下最后一版。
 * 用桩测只能验证「我调了某个函数」，而这类缺陷恰恰是「函数调了，但状态写错」。
 *
 * 数据库换成真的（真迁移），只把 `@zh/db` 里真正碰磁盘/会话状态的那几个函数
 * 透传回真实现 —— 其余通道（CLI 子进程、git）全部打桩，本机不会有真实副作用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 每个用例自己造一家「会说话 / 会报待办 / 会失败」的假通道 */
const hoisted = vi.hoisted(() => ({
  behavior: {
    text: '做完了。\nTASK: DONE',
    ok: true,
    todos: [] as Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>,
  },
  db: null as unknown,
}));

vi.mock('../../electron/agent-channels/registry', () => ({
  getChannel: () => ({
    run: async (opts: { onTodo?: (t: unknown) => void }) => {
      // 待办必须走真实的回调链路（`makeTodoEmitter` → 采集器），
      // 直接写库验不出「采集器接错了」这类缺陷
      if (hoisted.behavior.todos.length > 0) opts.onTodo?.(hoisted.behavior.todos);
      return {
        ok: hoisted.behavior.ok,
        text: hoisted.behavior.text,
        sessionId: 'sid',
        costUsd: 0.5,
        tokens: 100,
        error: hoisted.behavior.ok ? undefined : '未登录',
      };
    },
  }),
  providerLabel: (p: string) => p,
  verifyCommand: () => null,
  probeAllCached: async () => [],
  probeChannels: async () => [],
  probeChannel: async (provider: string) => ({ provider, label: provider, available: false }),
}));

vi.mock('../../electron/ipc-context', () => ({
  getDb: () => hoisted.db,
  whenDbReady: async () => {},
  requireDbReady: async () => hoisted.db,
}));

import {
  createChatSession,
  getChatRoundSummary,
  initDatabase,
  listChatRoundSummaries,
  parseRoundTodos,
} from '@zh/db';
import { runRound, type RoundOpts } from '../../electron/ipc/chat-round';
import type { ChatAgent } from '../agent-chat/chat-core';
import type { ChatEvent } from '../../electron/ipc/chat-events-type';

const agent: ChatAgent = {
  key: 'exec',
  name: '执行者',
  provider: 'claude',
  model: null,
  duty: '',
  systemPrompt: '你是执行者',
  sessionId: null,
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-round-summary-write-'));
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  const db = hoisted.db as ReturnType<typeof initDatabase>;
  createChatSession(db, { id: 'chat_1', title: '干活' });
  hoisted.behavior.text = '做完了。\nTASK: DONE';
  hoisted.behavior.ok = true;
  hoisted.behavior.todos = [];
});

afterEach(() => {
  (hoisted.db as ReturnType<typeof initDatabase> | null)?.close();
  hoisted.db = null;
  rmSync(dir, { recursive: true, force: true });
});

function optsOf(over: Partial<RoundOpts> = {}): RoundOpts {
  return {
    win: { isDestroyed: () => false, webContents: { send: () => {} } } as never,
    db: hoisted.db as never,
    sessionId: 'chat_1',
    // 不绑项目目录 = 只读路径：不碰 git，本机没有真实副作用
    projectPath: null,
    speakers: [agent],
    groupAgents: [agent],
    history: [],
    userInput: '把这个做完',
    // plan 档：`canWriteFiles` 为 false，`openRound` 直接走只读分支
    permission: 'plan',
    mode: 'pipeline',
    round: 1,
    signal: new AbortController().signal,
    emit: (_w: unknown, _e: ChatEvent) => {},
    ...over,
  };
}

/** 库里唯一的那一行摘要 */
function onlySummary(): NonNullable<ReturnType<typeof getChatRoundSummary>> {
  const rows = listChatRoundSummaries(hoisted.db as never, 'chat_1');
  expect(rows).toHaveLength(1);
  return getChatRoundSummary(hoisted.db as never, rows[0]!.round_id)!;
}

describe('只读轮次也要有摘要（A2）', () => {
  it('规划档跑完写一行 done，改动数为 0', async () => {
    const summary = await runRound(optsOf());

    const row = onlySummary();
    expect(row.round_id).toBe(summary.roundId);
    expect(row.status).toBe('done');
    expect(row.changed_files).toBe(0);
    // 收尾要封口：没封口的那一行代表「这一轮没走完」
    expect(row.ended_at).not.toBeNull();
  });

  it('trace 里的轮次号与模式落进摘要', async () => {
    await runRound(optsOf({ round: 3 }));

    const row = onlySummary();
    expect(row.round_seq).toBe(3);
    expect(row.mode).toBe('pipeline');
  });

  it('花费与 token 照实记账', async () => {
    await runRound(optsOf());

    const row = onlySummary();
    expect(row.cost_usd).toBeCloseTo(0.5, 6);
    expect(row.tokens).toBe(100);
  });
});

describe('中止的一轮（A3）', () => {
  it('记成 aborted，且不推 round-done', async () => {
    const events: string[] = [];
    const controller = new AbortController();
    controller.abort();

    await runRound(
      optsOf({
        signal: controller.signal,
        emit: (_w, e) => events.push(e.type),
      }),
    );

    expect(onlySummary().status).toBe('aborted');
    // 半截轮次不该对外宣告「跑完了」
    expect(events).not.toContain('round-done');
  });
});

describe('全员失败（A4）', () => {
  it('记成 all_failed，费用照实', async () => {
    hoisted.behavior.ok = false;

    await runRound(optsOf());

    const row = onlySummary();
    expect(row.status).toBe('all_failed');
    expect(row.cost_usd).toBeCloseTo(0.5, 6);
  });
});

describe('待办采集（A6 的写入侧）', () => {
  it('留下最后一份快照，且重启后能读出来', async () => {
    hoisted.behavior.todos = [
      { content: '读代码', status: 'completed' },
      { content: '改代码', status: 'in_progress' },
    ];

    await runRound(optsOf());

    expect(parseRoundTodos(onlySummary().todos)).toEqual(hoisted.behavior.todos);
  });

  it('没报过待办时存空串，不是 "[]"', async () => {
    await runRound(optsOf());
    expect(onlySummary().todos).toBe('');
  });
});

describe('摘要写不进去时不拖垮这一轮（A9）', () => {
  it('库里没有摘要表时，runRound 仍正常返回并推 round-done', async () => {
    // 把表拆掉，模拟「迁移没跟上 / 表被锁」这类真实故障
    (hoisted.db as ReturnType<typeof initDatabase>)
      .prepare('DROP TABLE chat_round_summary')
      .run();

    const events: string[] = [];
    const summary = await runRound(
      optsOf({ emit: (_w, e) => events.push(e.type) }),
    );

    // 这一轮的结论仍然是「正常跑完」：少一张卡不该改变讨论的结果
    expect(summary.allFailed).toBe(false);
    expect(events).toContain('round-done');
  });
});
