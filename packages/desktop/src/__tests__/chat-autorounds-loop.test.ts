/**
 * 自动续跑**循环**的行为（`chat-autorounds.ts`）。
 *
 * 与 `chat-autorun.test.ts` 的分工：那份文件锁的是纯策略函数「这一轮之后该不该续」，
 * 这份文件锁的是**循环真的按策略跑**——开几轮、何时补收束轮、轮次怎么写库。
 * 两者的区别是实测过的：策略函数全绿而循环把收束轮也写进 `round_seq` 时，
 * 10 轮封顶会被悄悄提前耗尽两轮，纯函数测试一点也看不出来。
 *
 * `runRound` 与判定者换成桩：前者要真调各家 CLI，后者要真花钱。
 * `@zh/db` 也整体替换成内存假实现 —— 本机 better-sqlite3 的原生模块在
 * 当前 Node 下加载即 SIGSEGV（exit 139），而这里要验证的是「轮次被写了几次、
 * 写成什么」，不是 SQL 本身，用一个记录调用的假库更贴题也更稳。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoundOpts, RoundSummary } from '../../electron/ipc/chat-round';
import type { ChatMessage } from '../agent-chat/chat-core';
import type { ChatEventPayload } from '../agent-chat/chat-contract';
import type { ChatBudgetLimits } from '../agent-chat/chat-budget';

const hoisted = vi.hoisted(() => ({
  /** 每次 runRound 收到的入参：顺序与次数就是「跑了几轮、第几轮」的证据 */
  calls: [] as never[],
  /** 每轮的产出，由各用例自己定义 */
  produce: (_opts: unknown): unknown => null,
  /** 判定者每轮的结论队列；队列空了返回 null（= 没有中立模型可用） */
  verdicts: [] as ({ hasNewEvidence: boolean; reason: string; costUsd?: number } | null)[],
  /** 每次 setChatSessionRound 写入的轮次；收束轮不该出现在这里 */
  roundWrites: [] as number[],
  /** 假库里的 round_seq */
  storedRound: 0,
}));

const emptySummary: RoundSummary = {
  costUsd: 0,
  tokens: 0,
  allFailed: false,
  messages: [],
  changedFiles: 0,
};

vi.mock('../../electron/ipc/chat-round', () => ({
  runRound: async (opts: RoundOpts) => {
    hoisted.calls.push(opts as never);
    return hoisted.produce(opts) as RoundSummary;
  },
}));

vi.mock('../../electron/ipc/chat-judge', () => ({
  runVerdict: async () => hoisted.verdicts.shift() ?? null,
}));

vi.mock('@zh/db', () => ({
  setChatSessionRound: (_db: unknown, _sessionId: string, round: number) => {
    hoisted.roundWrites.push(round);
    hoisted.storedRound = round;
  },
}));

import { runAutoDiscussion, type AutoDiscussionOpts } from '../../electron/ipc/chat-autorounds';

/** 一条正常的模型发言（失败占位另用 failed: true） */
function msg(content: string, failed = false): ChatMessage {
  return {
    id: `${Math.random()}`,
    kind: 'agent',
    agentKey: 'claude',
    name: 'Claude',
    content,
    failed,
    createdAt: Date.now(),
    attachments: [],
  };
}

/** 一轮的总结：默认只说了一句、没改文件 */
function summaryOf(messages: ChatMessage[], changedFiles = 0): RoundSummary {
  return { ...emptySummary, messages, changedFiles };
}

function makeOpts(
  mode: RoundOpts['mode'],
  over: {
    conclude?: () => boolean;
    limits?: ChatBudgetLimits;
    clock?: () => number;
    /** 覆盖参与者（交接用例需要多一个只读目标） */
    speakers?: AutoDiscussionOpts['speakers'];
    /** 本场已发生的交接边 */
    handoffChain?: AutoDiscussionOpts['handoffChain'];
    /** C4：启用重复度规则降级 */
    ruleConvergence?: boolean;
    /** 核实群：本场不自动升「反驳」档 */
    noEscalate?: boolean;
    /** 本轮写权限档（自动模式下交接应直接触发，不等确认） */
    permission?: AutoDiscussionOpts['permission'];
    /** 交接上下文（自动流水线接力时只给开轮） */
    handoff?: AutoDiscussionOpts['handoff'];
    /** 群里有流水线席位：讨论耗尽硬限时把结论转修复 */
    canRepair?: AutoDiscussionOpts['canRepair'];
  } = {},
): { arg: AutoDiscussionOpts; events: ChatEventPayload[]; controller: AbortController } {
  const events: ChatEventPayload[] = [];
  const controller = new AbortController();
  const arg: AutoDiscussionOpts = {
    win: {} as RoundOpts['win'],
    db: {} as RoundOpts['db'],
    sessionId: 's1',
    projectPath: null,
    speakers: over.speakers ?? [
      {
        key: 'claude',
        name: 'Claude',
        provider: 'claude',
        duty: '',
        systemPrompt: '',
        sessionId: null,
      },
    ],
    handoffChain: over.handoffChain,
    ruleConvergence: over.ruleConvergence,
    noEscalate: over.noEscalate,
    canRepair: over.canRepair,
    handoff: over.handoff,
    history: [],
    userInput: '开始',
    signal: controller.signal,
    mode,
    permission: over.permission,
    startingRound: 1,
    shouldConclude: over.conclude ?? (() => false),
    limits: over.limits,
    clock: over.clock,
    emit: (_w: unknown, e: ChatEventPayload) => events.push(e),
  };
  return { arg, events, controller };
}

beforeEach(() => {
  hoisted.calls = [];
  hoisted.roundWrites = [];
  hoisted.storedRound = 0;
  hoisted.verdicts = [];
  hoisted.produce = () => summaryOf([msg('结论一')]);
});

describe('自动续跑循环：交流档', () => {
  it('没有收敛信号时不自动停：取消轮数上限后，交流也会一直续到结论或用户停止', async () => {
    let t = 0;
    hoisted.verdicts = [{ hasNewEvidence: true, reason: '还有新问题' }];
    const { arg, events } = makeOpts('exchange', {
      limits: { maxCostUsd: 5, maxWallClockMs: 30 * 60_000 },
      clock: () => {
        t += 31 * 60_000;
        return t;
      },
    });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    // 第 1 轮判定「有新增」，随后墙钟硬限兜底 —— 轮数本身不再拦人
    expect(events.some((e) => e.type === 'round-phase' && e.note?.includes('分钟'))).toBe(true);
  });

  it('连续两轮无新增：补一轮收束并返回结论（供自动转流水线）', async () => {
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '只是附和' },
      { hasNewEvidence: false, reason: '仍然重复' },
    ];
    const { arg } = makeOpts('exchange');
    const outcome = await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(3);
    expect(calls[2].closing).toBe(true);
    expect(outcome.concluded).toBe(true);
    expect(outcome.plan).toContain('结论一');
    expect(hoisted.roundWrites).toEqual([1, 2]);
  });
});

describe('自动续跑循环：辩论档没有轮数硬顶', () => {
  it('跑到收敛才停，跑过旧 10 轮上限也照常续', async () => {
    hoisted.verdicts = [
      ...Array.from({ length: 14 }, () => ({ hasNewEvidence: true, reason: '新论据' })),
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg } = makeOpts('debate');
    const outcome = await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    // 14 轮有新增 + 第 15/16 轮无新增 → 第 17 次调用是收束轮
    expect(calls).toHaveLength(17);
    expect(calls[16].closing).toBe(true);
    expect(hoisted.storedRound).toBe(16);
    expect(outcome.concluded).toBe(true);
  });

  it('首轮不是自动轮，续轮标记 autoTurn 且不再带用户原话', async () => {
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '只是换措辞' },
      { hasNewEvidence: false, reason: '仍然重复' },
    ];
    const { arg } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls[0].autoTurn).toBe(false);
    expect(calls[0].userInput).toBe('开始');
    expect(calls[1].autoTurn).toBe(true);
    expect(calls[1].userInput).toBe('');
  });
});

describe('自动续跑循环：连续两轮无新增即提前收束', () => {
  it('连续两轮无新增后补一轮收束轮，且收束轮不占用户轮次', async () => {
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '只是换措辞' },
      { hasNewEvidence: false, reason: '仍然重复' },
    ];
    const { arg } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    // 第 1、2 轮判定无新增 → 第 3 次调用是收束轮
    expect(calls).toHaveLength(3);
    expect(calls[2].closing).toBe(true);
    expect(calls[2].autoTurn).toBe(true);
    // 只有前两轮算用户轮次：收束轮写进 round_seq 会提前耗尽 10 轮封顶
    expect(hoisted.roundWrites).toEqual([1, 2]);
  });

  it('单轮无新增不算收：第二轮又有新论据就继续', async () => {
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无' },
      { hasNewEvidence: true, reason: '有' },
      { hasNewEvidence: true, reason: '有' },
      { hasNewEvidence: false, reason: '无' },
      { hasNewEvidence: false, reason: '无' },
    ];
    const { arg } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    // 第 5 轮后连续两轮无新增 → 第 6 次调用是收束轮
    expect(calls).toHaveLength(6);
    expect(calls[5].closing).toBe(true);
  });

  it('判定者不可用（返回 null）时不提前停，由预算 / 墙钟兜底', async () => {
    hoisted.verdicts = [];
    let t = 0;
    const { arg, events } = makeOpts('debate', {
      limits: { maxCostUsd: 5, maxWallClockMs: 30 * 60_000 },
      clock: () => {
        t += 31 * 60_000;
        return t;
      },
    });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    // 「没做判定」要说给用户看，否则「为什么一直不停」无从解释
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.type === 'round-phase' && e.note?.includes('未做收敛判定'))).toBe(
      true,
    );
  });

  it('规则降级开启且连续两轮逐字重复：提前收束，而不是跑满硬顶', async () => {
    hoisted.verdicts = [];
    hoisted.produce = () =>
      summaryOf([
        msg('这个方案在断网重连时会把旧会话覆盖，导致第二次请求拿到过期状态，必须复现这段。'),
      ]);
    const { arg, events } = makeOpts('debate', { ruleConvergence: true });
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    // 首轮没有上一轮可比；第 2、3 轮判重复 → 第 4 次调用是收束轮
    expect(calls).toHaveLength(4);
    expect(calls[3].closing).toBe(true);
    expect(hoisted.roundWrites).toEqual([1, 2, 3]);
    expect(
      events.some((e) => e.type === 'round-phase' && e.note?.includes('重复度规则')),
    ).toBe(true);
  });
});

describe('自动续跑循环：用户收束', () => {
  it('用户点收束后补一轮只出三项的收束轮，不占轮次', async () => {
    let done = false;
    const { arg, events } = makeOpts('debate', { conclude: () => done });
    hoisted.produce = () => {
      done = true;
      return summaryOf([msg('论据')]);
    };
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(2);
    expect(calls[1].closing).toBe(true);
    expect(hoisted.roundWrites).toEqual([1]);
    const phases = events.filter((e) => e.type === 'round-phase');
    expect(phases.some((e) => e.type === 'round-phase' && e.phase === 'closing')).toBe(true);
  });
});

describe('自动续跑循环：流水线', () => {
  it('连续两步一个文件都没改就停（打转刹车）', async () => {
    hoisted.produce = () => summaryOf([msg('我打算这样改……\nTASK: CONTINUE 下一步')], 0);
    const { arg, events } = makeOpts('pipeline');
    await runAutoDiscussion(arg);
    // 第 1 步已无改动（计数 1），第 2 步仍无改动（计数 2）→ 停
    expect(hoisted.calls).toHaveLength(2);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.type === 'round-phase' && e.note?.includes('拆小'))).toBe(true);
  });

  it('有改动就一直跑，超过旧 40 步上限也不收束，直到验收通过', async () => {
    // 第 60 步才 PASS：旧实现会在第 40 步被「死循环保险」掐断
    hoisted.produce = (o) =>
      summaryOf(
        [
          msg(
            (o as RoundOpts).round < 60 ? '继续\nVERDICT: FAIL 还差一点' : '验过了\nVERDICT: PASS',
          ),
        ],
        1,
      );
    const { arg } = makeOpts('pipeline');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.length).toBe(60);
    expect(calls.every((c) => c.closing !== true)).toBe(true);
    expect(calls.length).toBeGreaterThan(10);
  });
});

describe('自动续跑循环：预算与墙钟硬限', () => {
  const limits: ChatBudgetLimits = { maxCostUsd: 5, maxWallClockMs: 30 * 60_000 };

  it('费用达到上限即停，不再开第二轮', async () => {
    hoisted.produce = () => ({ ...emptySummary, costUsd: 10, messages: [msg('结论一')] });
    const { arg, events } = makeOpts('debate', { limits });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.roundWrites).toEqual([1]);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.type === 'round-phase' && e.note?.includes('硬限'))).toBe(true);
  });

  it('判定者的花费也计入预算：判定昂贵时第二轮不再开', async () => {
    hoisted.verdicts = [{ hasNewEvidence: true, reason: '有', costUsd: 6 }];
    const { arg } = makeOpts('debate', { limits });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
  });

  it('墙钟达到上限即停，并说明原因', async () => {
    let t = 0;
    hoisted.produce = () => {
      t = 31 * 60_000;
      return summaryOf([msg('结论一')]);
    };
    const { arg, events } = makeOpts('debate', { clock: () => t, limits });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.type === 'round-phase' && e.note?.includes('分钟'))).toBe(true);
  });

  it('预算用尽时用户点收束也不补收束轮：硬限优先于收束', async () => {
    hoisted.produce = () => ({ ...emptySummary, costUsd: 10, messages: [msg('结论一')] });
    const { arg } = makeOpts('debate', { conclude: () => true, limits });
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(1);
    expect(calls[0].closing).toBeUndefined();
  });

  it('默认预算下不会误停：没有新增也要靠收敛而不是轮数收尾', async () => {
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无' },
      { hasNewEvidence: false, reason: '无' },
    ];
    const { arg } = makeOpts('debate');
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(3);
  });
});

describe('自动续跑循环：讨论耗尽硬限 → 自动转修复', () => {
  const limits: ChatBudgetLimits = { maxCostUsd: 5, maxWallClockMs: 30 * 60_000 };

  it('有流水线席位时，讨论耗尽预算把结论转交流水线（不再只 STOPPED）', async () => {
    // 2026-12-09 现场：核实群跑了 7 轮、改了 0 个业务文件，收手只返回 STOPPED，
    // 于是永远走不到修复。有席位时硬限应收手并转修复，而不是「讨论钱花完了就收工」。
    hoisted.produce = () => ({ ...emptySummary, costUsd: 10, messages: [msg('结论一：先把这组抽成公共函数')] });
    const { arg, events } = makeOpts('debate', { limits, canRepair: true });
    const outcome = await runAutoDiscussion(arg);
    expect(outcome.concluded).toBe(true);
    expect(outcome.plan).toContain('结论一');
    // 要给用户一句「为什么转去修复了」，而不是只看到硬限提示
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.type === 'round-phase' && e.note?.includes('转交流水线'))).toBe(
      true,
    );
  });

  it('没有流水线席位时维持旧行为：耗尽预算仍返回 STOPPED', async () => {
    hoisted.produce = () => ({ ...emptySummary, costUsd: 10, messages: [msg('结论一')] });
    // canRepair 缺省 = false（群里都是「仅讨论」，转过去也没人能修）
    const { arg } = makeOpts('debate', { limits });
    const outcome = await runAutoDiscussion(arg);
    expect(outcome.concluded).toBe(false);
    expect(outcome.plan).toBe('');
  });

  it('流水线档自身耗尽预算不自我接力（避免转成环）', async () => {
    // 每步花钱超过上限、且有改动（不被打转刹车误停），逼出「预算收手」这一条路径
    hoisted.produce = () => ({
      ...emptySummary,
      costUsd: 10,
      messages: [msg('继续\nVERDICT: FAIL 还差一点')],
      changedFiles: 1,
    });
    const { arg } = makeOpts('pipeline', { limits, canRepair: true });
    const outcome = await runAutoDiscussion(arg);
    // pipeline 本来就在修复，hard-limit 收手不能又「转流水线」
    expect(outcome.concluded).toBe(false);
  });
});

describe('自动续跑循环：交接提案', () => {
  const claude = {
    key: 'claude',
    name: 'Claude',
    provider: 'claude',
    duty: '',
    systemPrompt: '',
    sessionId: null,
    role: 'executor' as const,
  };
  const reviewer = {
    key: 'review',
    name: 'Reviewer',
    provider: 'claude',
    duty: '',
    systemPrompt: '',
    sessionId: null,
    role: 'reviewer' as const,
  };
  const codex = {
    key: 'codex',
    name: 'Codex',
    provider: 'codex',
    duty: '',
    systemPrompt: '',
    sessionId: null,
    role: 'executor' as const,
  };

  it('交接给审查者：停下并发提案，不再自动续跑', async () => {
    hoisted.produce = () => summaryOf([msg('实现完了。\nHANDOFF: Reviewer | 实现结束 | 请验收')]);
    const { arg, events } = makeOpts('debate', { speakers: [claude, reviewer] });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    const props = events.filter((e) => e.type === 'handoff-proposed');
    expect(props).toHaveLength(1);
    expect(props[0].proposal?.targetKey).toBe('review');
    expect(props[0].proposal?.requiresConfirm).toBe(false);
  });

  it('目标是执行者时标出「必须人确认」', async () => {
    hoisted.produce = () => summaryOf([msg('该 Codex 接手。\nHANDOFF: Codex')]);
    const { arg, events } = makeOpts('debate', { speakers: [claude, codex] });
    await runAutoDiscussion(arg);
    const props = events.filter((e) => e.type === 'handoff-proposed');
    expect(props).toHaveLength(1);
    expect(props[0].proposal?.requiresConfirm).toBe(true);
  });

  it('自动模式：合法交接直接触发 autoHandoff，不再发横幅提案', async () => {
    hoisted.produce = () => summaryOf([msg('实现完了。\nHANDOFF: Reviewer | 实现结束 | 请验收')]);
    const fired: string[] = [];
    const { arg, events } = makeOpts('debate', {
      speakers: [claude, reviewer],
      permission: 'auto',
    });
    arg.autoHandoff = (p) => fired.push(p.targetKey);
    await runAutoDiscussion(arg);
    // 无人值守主路径：Codex 开发完 → 直接触发 Claude 验收
    expect(fired).toEqual(['review']);
    expect(events.some((e) => e.type === 'handoff-proposed')).toBe(false);
  });

  it('手动档：同一条交接仍挂横幅等用户确认', async () => {
    hoisted.produce = () => summaryOf([msg('实现完了。\nHANDOFF: Reviewer | 实现结束 | 请验收')]);
    const fired: string[] = [];
    const { arg, events } = makeOpts('debate', {
      speakers: [claude, reviewer],
      permission: 'manual',
    });
    arg.autoHandoff = (p) => fired.push(p.targetKey);
    await runAutoDiscussion(arg);
    expect(fired).toEqual([]);
    expect(events.filter((e) => e.type === 'handoff-proposed')).toHaveLength(1);
  });

  it('目标不存在：拒绝并继续普通轮次，不发提案', async () => {
    hoisted.produce = () => summaryOf([msg('HANDOFF: 不存在的角色')]);
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无' },
      { hasNewEvidence: false, reason: '无' },
    ];
    const { arg, events } = makeOpts('exchange');
    await runAutoDiscussion(arg);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.note?.includes('交接被拒绝'))).toBe(true);
    expect(events.some((e) => e.type === 'handoff-proposed')).toBe(false);
  });

  it('执行步自报 DONE 同时提出交接：交接优先，不被 done 吞掉', async () => {
    hoisted.produce = () => summaryOf([msg('TASK: DONE\nHANDOFF: Reviewer | 完成 | 验收')]);
    const { arg, events } = makeOpts('pipeline', { speakers: [claude, reviewer] });
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    expect(events.some((e) => e.type === 'handoff-proposed')).toBe(true);
  });
});

/**
 * 流水线档在**循环层**的行为。
 *
 * 与 `chat-pipeline.test.ts` 的分工：那份锁的是 `pipelineStopAfter` 这个纯函数，
 * 这份锁的是「循环真的按它停」。这两者可以各走各的 —— 曾经交流/辩论的纯策略函数
 * 全绿而循环把收束轮写进了 `round_seq`，纯函数测试一点看不出来。流水线的风险
 * 形态不同但同样真实：`stopByPipeline` 若被挪到交接判断之后，审查者给出 PASS
 * 的那一轮会先被判成「有交接」而停下等确认，验收永远收不了工，而纯函数测试照样全绿。
 */
describe('自动续跑循环：流水线', () => {
  const executor = {
    key: 'codex',
    name: 'Codex',
    provider: 'codex',
    duty: '',
    systemPrompt: '',
    sessionId: null,
    role: 'executor' as const,
  };
  const reviewer = {
    key: 'claude',
    name: 'Claude',
    provider: 'claude',
    duty: '',
    systemPrompt: '',
    sessionId: null,
    role: 'reviewer' as const,
  };

  /** 本步是执行者在写、审查者在群里等着被交接 */
  function pipelineOpts() {
    return makeOpts('pipeline', { speakers: [executor], handoffChain: [] });
  }

  it('交接上下文只作用于开轮：后续自动续步不重复「上一轮 X 交给你」', async () => {
    // 自动流水线接力时，审查者 / 执行者的交接说明只该出现在接手的那一步。
    // 若每轮都带，模型会被反复拉回交接那一刻，重新决定「要不要开工」。
    hoisted.produce = (o) => {
      const round = (o as RoundOpts).round;
      if (round === 2) return summaryOf([msg('验收通过。\nVERDICT: PASS')], 1);
      return summaryOf([msg('继续。\nTASK: CONTINUE 下一步')], 1);
    };
    const { arg } = makeOpts('pipeline', {
      speakers: [executor],
      handoffChain: [],
      handoff: { fromName: 'Codex', reason: '实现结束', next: '请验收' },
    });
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(2);
    expect(calls[0].handoff?.fromName).toBe('Codex');
    expect(calls[1].handoff).toBeUndefined();
  });

  it('验收通过即停：给出 VERDICT: PASS 的那一轮之后不再开新步', async () => {
    hoisted.produce = () => summaryOf([msg('执行完毕。\nVERDICT: PASS')]);
    const { arg, events } = pipelineOpts();
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(1);
    expect(hoisted.roundWrites).toEqual([1]);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.note?.includes('验收通过'))).toBe(true);
  });

  it('连续两步没有改动任何文件就停（流水线的打转刹车）', async () => {
    // 2026-12-07 现场：核实群的只读公告与执行步的写文件指令冲突，
    // 执行者每步都复述同一个阻塞、一个文件都不改。流水线此前只认
    // VERDICT: PASS，这种执行步会无限续跑（跑到 50+ 步仍未停）
    hoisted.produce = () =>
      summaryOf([msg('仍被群公告的只读约束卡住。\nTASK: CONTINUE 等待授权实施')], 0);
    const { arg, events } = pipelineOpts();
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(2);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.note?.includes('拆小'))).toBe(true);
  });

  it('执行者确实在写文件时不会误停（有改动就重置无进展计数）', async () => {
    // 第 1 步只读代码（计数 1），第 2、3 步都有改动（清零），第 4 步 PASS
    hoisted.produce = (o) => {
      const round = (o as RoundOpts).round;
      if (round === 4) return summaryOf([msg('做完了。\nVERDICT: PASS')], 1);
      const changed = round === 1 ? 0 : 1;
      return summaryOf([msg('继续。\nTASK: CONTINUE 下一步')], changed);
    };
    const { arg } = pipelineOpts();
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(4);
  });

  it('没有验收结论不算通过：继续跑，而不是一轮就收工', async () => {
    // 前两步不给结论，第三步才 PASS —— 否则不设上限的循环永远不会停
    hoisted.produce = (o) =>
      summaryOf([msg((o as RoundOpts).round === 3 ? '验完了。\nVERDICT: PASS' : '我先看了看代码。')]);
    const { arg, events } = pipelineOpts();
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.length).toBeGreaterThan(1);
    // 每一续跑都说明「为什么还要再跑」：没有 VERDICT 标记按未通过处理
    const notes = events.filter((e) => e.type === 'round-phase' && e.note);
    expect(notes.some((e) => e.note?.includes('VERDICT'))).toBe(true);
    expect(hoisted.roundWrites[0]).toBe(1);
  });

  it('验收不通过：带理由继续，理由出现在轮次说明里', async () => {
    let n = 0;
    hoisted.produce = () => {
      n += 1;
      return summaryOf([msg(n === 1 ? '改了一半。\nVERDICT: FAIL 登录未接通' : '补完了。\nVERDICT: PASS')]);
    };
    const { arg, events } = pipelineOpts();
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls).toHaveLength(2);
    const notes = events.filter((e) => e.type === 'round-phase' && e.note).map((e) => e.note ?? '');
    expect(notes.some((t) => t.includes('登录未接通'))).toBe(true);
    expect(notes.some((t) => t.includes('验收通过'))).toBe(true);
  });

  it('流水线不设步数上限：跑过第 40 步仍然继续，只由验收通过收尾', async () => {
    // 第 60 步才 PASS：旧实现会在第 40 步被「死循环保险」掐断。
    // 每步都有实际改动 —— 不设上限的前提是任务在推进，打转另有刹车
    hoisted.produce = (o) =>
      summaryOf(
        [msg((o as RoundOpts).round < 60 ? '还在做。' : '做完了。\nVERDICT: PASS')],
        1,
      );
    const { arg } = pipelineOpts();
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.length).toBe(60);
    // 第 10 步之后的轮次序号照写，没有被 10 轮封顶或 40 步保险截断
    expect(hoisted.roundWrites[9]).toBe(10);
    expect(hoisted.roundWrites.at(-1)).toBe(60);
  });

  it('执行者交接后停下等确认：循环不会自己跨到验收步', async () => {
    // 发言归属必须是执行者：交接校验按消息的 agentKey 认发起人，
    // 桩里写成 claude 会被判「交给自己」
    hoisted.produce = () =>
      summaryOf([
        { ...msg('改完了。\nHANDOFF: Claude | 已完成登录改造 | 请验收'), agentKey: 'codex', name: 'Codex' },
      ]);
    const { arg, events } = makeOpts('pipeline', { speakers: [executor] });
    // 目标审查者必须在全员名单里才通得过校验（本轮 speakers 只有执行者）
    arg.groupAgents = [executor, reviewer];
    await runAutoDiscussion(arg);
    expect(hoisted.calls).toHaveLength(1);
    const props = events.filter((e) => e.type === 'handoff-proposed');
    expect(props).toHaveLength(1);
    expect(props[0].proposal?.targetKey).toBe('claude');
    expect(props[0].proposal?.requiresConfirm).toBe(false);
  });

  it('流水线不跑收敛判定模型（判定只服务辩论 / 反驳）', async () => {
    // 判定队列里放满「无新增」：若流水线误用了判定，会提前收束
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '没有新论据' },
      { hasNewEvidence: false, reason: '没有新论据' },
    ];
    // 每步都有实际改动：这里要验的是「判定者没被调用」，
    // 不能让打转刹车先停（那是另一条独立的终止线）
    hoisted.produce = (o) =>
      summaryOf(
        [msg((o as RoundOpts).round < 5 ? '继续。' : '继续。\nVERDICT: PASS')],
        1,
      );
    const { arg } = pipelineOpts();
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    // 判定者一次都没被消费
    expect(hoisted.verdicts).toHaveLength(2);
    expect(calls.length).toBe(5);
  });
});

describe('自动续跑循环：辩论档自动升档（M1 接入运行时）', () => {
  it('首轮出现定向攻击 → 第 2 轮起改用 rebut，并只发一次 mode-escalated', async () => {
    hoisted.produce = () => summaryOf([msg('[[ATTACK target=m0]] 这里有漏洞')]);
    // 两轮无新增 → 收束轮收尾：取消轮数上限后，用例必须自己给终点
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg, events } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    // 首轮仍用用户选的辩论；之后升到严格证伪(rebut)
    expect(calls[0].mode).toBe('debate');
    expect(calls[1].mode).toBe('rebut');
    expect(calls[calls.length - 1].mode).toBe('rebut');
    // 升级只发生一次
    expect(events.filter((e) => e.type === 'mode-escalated')).toHaveLength(1);
    // 轮次徽标（round-phase）在升级后显示 rebut
    const phaseModes = events.filter((e) => e.type === 'round-phase').map((e) => e.mode);
    expect(phaseModes).toContain('rebut');
  });

  it('没有定向攻击 → 不升级，全程保持辩论', async () => {
    hoisted.produce = () => summaryOf([msg('[[CLAIM]] 我觉得这个方案可行')]);
    // 两轮无新增 → 收束轮收尾：取消轮数上限后，用例必须自己给终点
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg, events } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.every((c) => c.mode === 'debate')).toBe(true);
    expect(events.some((e) => e.type === 'mode-escalated')).toBe(false);
  });

  it('核实群标记 noEscalate：有定向攻击也不升反驳（核实要求给出修复方案）', async () => {
    hoisted.produce = () => summaryOf([msg('[[ATTACK target=m0]] 这里有漏洞')]);
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg, events } = makeOpts('debate', { noEscalate: true });
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.every((c) => c.mode === 'debate')).toBe(true);
    expect(events.some((e) => e.type === 'mode-escalated')).toBe(false);
  });

  it('交流档即便有定向攻击也不升级（系统不自行升）', async () => {
    hoisted.produce = () => summaryOf([msg('[[ATTACK target=m0]] 有漏洞')]);
    // 两轮无新增 → 收束轮收尾：取消轮数上限后，用例必须自己给终点
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg, events } = makeOpts('exchange');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.every((c) => c.mode === 'exchange')).toBe(true);
    expect(events.some((e) => e.type === 'mode-escalated')).toBe(false);
  });

  it('高风险主张（无攻击）也触发升级', async () => {
    // 「删表再迁移」命中高风险，无需定向攻击
    hoisted.produce = () => summaryOf([msg('[[CLAIM]] 直接删表再迁移')]);
    // 两轮无新增 → 收束轮收尾：取消轮数上限后，用例必须自己给终点
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg, events } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls[0].mode).toBe('debate');
    expect(calls[1].mode).toBe('rebut');
    expect(events.some((e) => e.type === 'mode-escalated')).toBe(true);
  });

  it('缺 target 的空攻击不算真攻击 → 不升级', async () => {
    hoisted.produce = () => summaryOf([msg('[[ATTACK]] 我说不清针对谁')]);
    // 两轮无新增 → 收束轮收尾：取消轮数上限后，用例必须自己给终点
    hoisted.verdicts = [
      { hasNewEvidence: false, reason: '无新增' },
      { hasNewEvidence: false, reason: '无新增' },
    ];
    const { arg, events } = makeOpts('debate');
    await runAutoDiscussion(arg);
    const calls = hoisted.calls as unknown as RoundOpts[];
    expect(calls.every((c) => c.mode === 'debate')).toBe(true);
    expect(events.some((e) => e.type === 'mode-escalated')).toBe(false);
  });
});
