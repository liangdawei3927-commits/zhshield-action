/**
 * 项目态势卡（26 号稿 S1）。
 *
 * ## 为什么三条都要锁
 *
 * 1. **空数据也要有行**：省略缺失行会让模型把「没读到」当成「没问题」——
 *    这正是 21 号稿缺口 2a 的同型失效（档案缺失时参谋显得正常，只是变笨）。
 * 2. **空串不变量**：`situationBlock` 与 `memoryBlock` 同一条硬约束，空串时
 *    提示词逐字不变，否则存量的七家人格会集体漂移。
 * 3. **按发言人隔离**：态势卡与档案一样只给参谋本人；客座 Agent 拿到项目
 *    诊断 = 第三方模型意外收到项目数据，且全程无声。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({
  prompts: [] as string[],
  cwds: [] as (string | undefined)[],
}));

vi.mock('../../electron/agent-channels/registry', () => ({
  getChannel: () => ({
    run: async (opts: { prompt: string; cwd?: string }) => {
      hoisted.prompts.push(opts.prompt);
      hoisted.cwds.push(opts.cwd);
      return { ok: true, text: '收到', sessionId: 'sid-1', costUsd: 0 };
    },
  }),
  providerLabel: (p: string) => p,
}));

import { initDatabase, saveScore, saveScanResult, saveDebtSnapshot, saveDebtAction } from '@zh/db';
import {
  insertChatRoundSummary,
  updateChatRoundOutcome,
  createChatSession,
} from '@zh/db';
import { buildChatPrompt } from '../agent-chat/chat-core';
import type { ChatAgent, ChatMessage } from '../agent-chat/chat-core';
import {
  buildSituationBlock,
  collectSituation,
  formatSituationCard,
} from '../../electron/ipc/staff-situation';

const PROJECT_PATH = '/tmp/situation-project';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-situation-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 登记一个项目；title 用于区分同名 id 与显示名 */
function seedProject(): void {
  db.prepare('INSERT INTO projects (id, name, path) VALUES (?, ?, ?)').run(
    PROJECT_PATH,
    '智汇码盾',
    PROJECT_PATH,
  );
}

function seedProjectAt(path: string, name: string): void {
  db.prepare('INSERT INTO projects (id, name, path) VALUES (?, ?, ?)').run(path, name, path);
}

describe('formatSituationCard（S1-2）', () => {
  it('缺数据时每一行都写「无数据」，不省略', () => {
    const card = formatSituationCard({ projectName: '智汇码盾' });
    expect(card).toContain('- 项目：智汇码盾');
    // 四行缺一不可：省略 = 模型会当成「没问题」
    expect(card).toContain('评分：无数据');
    expect(card).toContain('扫描：无数据');
    expect(card).toContain('技术债：无数据');
    expect(card).toContain('上轮讨论：无数据');
  });

  it('有数据时按白名单字段输出（无完整路径、无源码）', () => {
    const card = formatSituationCard({
      projectName: '智汇码盾',
      score: { overall: 78, grade: 'B', trend: 'declining', at: '2026-12-03' },
      scan: { source: 'eslint', passed: false, summary: '12 处阻断', at: '2026-12-03' },
      debt: { index: 42, active: 2, latest: 'shared·依赖（in-progress）' },
      lastRound: { mode: 'pipeline', note: '验收通过', at: '2026-12-05' },
    });
    expect(card).toContain('78（B，趋势 declining，2026-12-03）');
    expect(card).toContain('未通过（eslint，2026-12-03）12 处阻断');
    expect(card).toContain('指数 42，在办 2 项');
    expect(card).toContain('上轮讨论：2026-12-05（pipeline）验收通过');
    // 隐私白名单：路径绝不进卡
    expect(card).not.toContain(PROJECT_PATH);
  });
});

describe('collectSituation / buildSituationBlock（S1-1）', () => {
  it('没有任何登记项目时返回 undefined / 空串，不抛错', () => {
    expect(collectSituation(db)).toBeUndefined();
    expect(buildSituationBlock(db)).toBe('');
  });

  it('真迁移库：评分、扫描、债务、上轮结论都能取出', () => {
    seedProject();
    saveScore(db, {
      projectId: PROJECT_PATH,
      overall: 78,
      grade: 'B',
      dimensions: '{}',
      trend: 'declining',
    });
    saveScanResult(db, {
      projectId: PROJECT_PATH,
      source: 'eslint',
      passed: false,
      summary: '12 处阻断',
    });
    saveDebtSnapshot(db, { projectId: PROJECT_PATH, debtIndex: 42 });
    saveDebtAction(db, {
      projectId: PROJECT_PATH,
      actionId: 'a1',
      status: 'in-progress',
      module: 'shared',
      category: '依赖',
      issueIds: [],
      interestScore: 1,
      principalEstimate: 1,
      roi: 1,
    });

    // 项目群一轮讨论：摘要行 + 收尾结论
    const session = createChatSession(db, {
      id: 'S-proj-1',
      projectId: PROJECT_PATH,
      title: '依赖清理',
    });
    expect(session.project_id).toBe(PROJECT_PATH);
    insertChatRoundSummary(db, {
      roundId: 'r-1',
      sessionId: 'S-proj-1',
      roundSeq: 1,
      mode: 'pipeline',
      status: 'done',
    });
    updateChatRoundOutcome(db, 'r-1', { signal: 'task_done' });

    const situation = collectSituation(db);
    expect(situation?.projectName).toBe('智汇码盾');
    expect(situation?.score?.overall).toBe(78);
    expect(situation?.scan?.passed).toBe(false);
    expect(situation?.debt?.index).toBe(42);
    expect(situation?.debt?.active).toBe(1);
    expect(situation?.lastRound?.note).toBe('上一轮任务已收尾');

    const block = buildSituationBlock(db);
    expect(block).toContain('智汇码盾');
    expect(block).toContain('78');
    expect(block).toContain('上一轮任务已收尾');
  });

  it('记忆线（S2）：跨会话结论与未决项进卡，未收尾的轮不算', () => {
    seedProject();
    // 第一个会话：任务完成 + 留 2 项未决待办
    createChatSession(db, { id: 'S-a', projectId: PROJECT_PATH, title: '清理依赖' });
    insertChatRoundSummary(db, {
      roundId: 'r-a',
      sessionId: 'S-a',
      roundSeq: 1,
      mode: 'pipeline',
      status: 'done',
    });
    updateChatRoundOutcome(db, 'r-a', {
      signal: 'task_done',
      signalNote: '旧导入统一完成',
      todos: [
        { content: '跑全量回归', status: 'pending' },
        { content: '更新文档', status: 'pending' },
        { content: '提交评审', status: 'completed' },
      ],
    });
    // 第二个会话：验收未通过（信号被记下）
    createChatSession(db, { id: 'S-b', projectId: PROJECT_PATH, title: '评分页' });
    insertChatRoundSummary(db, {
      roundId: 'r-b',
      sessionId: 'S-b',
      roundSeq: 1,
      mode: 'pipeline',
      status: 'done',
    });
    updateChatRoundOutcome(db, 'r-b', { signal: 'verdict_fail', signalNote: '边界用例缺失' });
    // 第三个会话：崩在半路的轮次（没有 ended_at），不该被当成结论
    createChatSession(db, { id: 'S-c', projectId: PROJECT_PATH, title: '崩溃会话' });
    insertChatRoundSummary(db, {
      roundId: 'r-c',
      sessionId: 'S-c',
      roundSeq: 1,
      mode: 'pipeline',
      status: 'done',
    });
    updateChatRoundOutcome(db, 'r-c', { signal: null, signalNote: null });

    const situation = collectSituation(db);
    const recall = situation?.recall ?? [];
    expect(recall.length).toBeGreaterThanOrEqual(2);
    // 结论备注与未决项都要带上
    expect(recall.some((r) => r.note === '旧导入统一完成' && r.pending === 2)).toBe(true);
    expect(recall.some((r) => r.note === '边界用例缺失')).toBe(true);
    // 崩溃轮（无信号无待办）不进记忆线
    expect(recall.some((r) => r.note === '上一轮没有留下结论')).toBe(false);

    // 卡片里能看到「最近结论（跨会话）」
    const card = formatSituationCard(situation!);
    expect(card).toContain('最近结论（跨会话）');
  });

  it('参谋群自己的会话不会串进「上轮讨论」', () => {
    seedProject();
    // 参谋群会话 project_id 恒为 null，listChatSessions(projectPath) 天然取不到
    createChatSession(db, { id: 'S-staff-1', projectId: null, title: '参谋闲聊' });
    const situation = collectSituation(db);
    expect(situation?.lastRound).toBeUndefined();
  });

  it('S1 第 1 条：本轮提到项目名时优先匹配，没提用时取最近活跃', () => {
    seedProjectAt('/tmp/proj-a', '网关');
    seedProjectAt('/tmp/proj-b', '指标服务');
    seedProjectAt('/tmp/proj-c', 'OpsKit');
    // 显式错开 updated_at：默认 CURRENT_TIMESTAMP 同秒无法比较，测试也不该依赖真实时钟
    db.prepare("UPDATE projects SET updated_at = '2026-12-01 00:00:00' WHERE name = '网关'").run();
    db.prepare("UPDATE projects SET updated_at = '2026-12-06 00:00:00' WHERE name = '指标服务'").run();
    db.prepare("UPDATE projects SET updated_at = '2026-11-01 00:00:00' WHERE name = 'OpsKit'").run();

    // 没提项目名：取最近活跃
    expect(collectSituation(db)?.projectName).toBe('指标服务');
    // 提到「网关」：即便它不是最近活跃，也优先匹配它
    expect(collectSituation(db, '帮我看下网关那边的情况')?.projectName).toBe('网关');
    // 大小写不敏感 + 完整包含
    expect(collectSituation(db, 'opskit 最近怎么样')?.projectName).toBe('OpsKit');
    // 都不匹配：回落最近活跃，不编造
    expect(collectSituation(db, '随便聊聊')?.projectName).toBe('指标服务');
  });

  it('隐私：摘要里的绝对路径被压成文件名，不进卡', () => {
    seedProject();
    saveScanResult(db, {
      projectId: PROJECT_PATH,
      source: 'eslint',
      passed: false,
      summary: 'src/pages/home.tsx 报错 3 处，见 /Users/alice/secret-project/src/app/main.tsx',
    });
    const card = buildSituationBlock(db);
    expect(card).toContain('main.tsx');
    expect(card).not.toContain('/Users/alice');
    expect(card).not.toContain('secret-project');
  });
});

describe('situationBlock 进提示词（S1-4）', () => {
  const agent: ChatAgent = {
    key: 'chief',
    name: '参谋',
    provider: 'deepseek',
    model: null,
    duty: '常驻参谋',
    systemPrompt: '你是参谋。',
    role: 'advisor',
    sessionId: null,
  };
  const base = {
    agent,
    history: [] as readonly ChatMessage[],
    roundSoFar: [] as readonly ChatMessage[],
    userInput: '加个功能',
    firstTime: true,
    mode: 'chat' as const,
  };

  it('缺省 / 空串时提示词逐字不变', () => {
    const without = buildChatPrompt(base);
    expect(buildChatPrompt({ ...base, situationBlock: '' })).toBe(without);
    expect(buildChatPrompt({ ...base, situationBlock: '  \n ' })).toBe(without);
    expect(without).not.toContain('态势开始');
  });

  it('有内容时带成对标记，且插在档案段之前', () => {
    const p = buildChatPrompt({
      ...base,
      situationBlock: '- 项目：智汇码盾',
      memoryBlock: '- 11-09 一条判断',
    });
    expect(p).toContain('<<<态势开始>>>');
    expect(p).toContain('- 项目：智汇码盾');
    expect(p).toContain('<<<态势结束>>>');
    // 先给战场、再给档案：态势必须在档案之前
    expect(p.indexOf('态势开始')).toBeLessThan(p.indexOf('档案开始'));
    // 且都在人格之前
    expect(p.indexOf('态势开始')).toBeLessThan(p.indexOf('你是参谋。'));
  });

  it('首次与非首次发言两条分支都注入', () => {
    expect(buildChatPrompt({ ...base, situationBlock: '- 甲' })).toContain('- 甲');
    expect(
      buildChatPrompt({ ...base, firstTime: false, situationBlock: '- 甲' }),
    ).toContain('- 甲');
  });
});

describe('态势卡按发言人隔离（S1-5）', () => {
  /** `runRound` 只用到 append / 读 agent 会话 id 这几条（与 chief-memory-block 同一桩） */
  function makeDb() {
    const row = {
      id: 1,
      session_id: 's1',
      author_kind: 'agent',
      author_key: 'chief',
      agent_session_id: 'sid-1',
      content: '收到',
      cost_usd: 0,
      failed: 0,
      seq: 1,
      attachments: '[]',
      created_at: '2026-12-06T00:00:00Z',
    };
    return {
      prepare: () => ({
        run: () => ({ lastInsertRowid: 1, changes: 1 }),
        get: () => row,
        all: () => [row],
      }),
    } as never;
  }

  it('参谋拿到态势段，客座 Agent 拿不到', async () => {
    hoisted.cwds.length = 0;
    hoisted.prompts.length = 0;
    const { runRound } = await import('../../electron/ipc/chat-round');
    const chief: ChatAgent = {
      key: 'chief',
      name: '参谋',
      provider: 'deepseek',
      model: null,
      duty: '常驻参谋',
      systemPrompt: '你是参谋。',
      role: 'advisor',
      sessionId: null,
    };
    const guest: ChatAgent = {
      ...chief,
      key: 'claude',
      name: 'Claude',
      provider: 'claude',
    };
    await runRound({
      win: { id: 1, webContents: { send: () => {} } } as never,
      db: makeDb(),
      sessionId: 's1',
      projectPath: '/tmp/project',
      workDir: '/tmp/chief-of-staff',
      situationBlock: '- 项目：机密态势',
      staffAgentKey: 'chief',
      speakers: [chief, guest],
      history: [],
      userInput: '你好',
      signal: new AbortController().signal,
      emit: () => {},
      mode: 'chat',
    } as never);

    expect(hoisted.prompts[0]).toContain('机密态势');
    expect(hoisted.prompts[1]).not.toContain('机密态势');
    expect(hoisted.prompts[1]).not.toContain('态势开始');
  });
});
