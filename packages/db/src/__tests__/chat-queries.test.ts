/**
 * 群聊数据层的守卫（真实 SQLite）。
 *
 * 这一层最值得测的三处：
 * 1. **迁移 015 能真的建出表**：迁移文件是纯 SQL，写错了类型检查发现不了
 * 2. **续聊钥匙持久化**：agent_session_id 丢了，重启后每个 Agent 都会失忆
 * 3. **发言顺序稳定**：同一秒内的多条消息若只按 created_at 排序会乱序，
 *    群聊会变成「回答出现在提问之前」
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  addChatSessionCost,
  addChatSessionRoundCapExtra,
  appendChatMessage,
  createChatSession,
  deleteChatMessageWithReplies,
  deleteChatSession,
  getChatMessage,
  getChatSession,
  getChatSessionRound,
  getChatSessionRoundCapExtra,
  listChatAgents,
  listChatMessages,
  listChatSessions,
  nextChatSeq,
  parseChatAttachments,
  renameChatSession,
  serializeChatAttachments,
  setChatAgentSessionId,
  setChatSessionRound,
  upsertChatAgent,
} from '../queries-chat';

let dir: string;
let db: Database.Database;

const MIGRATION = join(__dirname, '../../migrations/015_chat_sessions.sql');
const MIGRATION_016 = join(__dirname, '../../migrations/016_chat_groups.sql');
const MIGRATION_019 = join(__dirname, '../../migrations/019_chat_message_attachments.sql');
const MIGRATION_020 = join(__dirname, '../../migrations/020_chat_round_seq.sql');
const MIGRATION_022 = join(__dirname, '../../migrations/022_chat_agent_role.sql');

beforeEach(async () => {
  // mkdtemp 到子目录：AGENTS.md 记录过「往 tmpdir 根写夹具」导致用例恒红的坑
  dir = mkdtempSync(join(tmpdir(), 'zh-chat-'));
  db = new Database(join(dir, 'test.db'));
  const { readFileSync } = await import('node:fs');
  // 015 + 016 是当前真实库形态：createChatSession 会写 group_id 列，
  // 只跑 015 的夹具已不合法（会 no column named group_id）。
  // 019 加了 chat_message.attachments，appendChatMessage 会写这一列。
  db.exec(readFileSync(MIGRATION, 'utf-8'));
  db.exec(readFileSync(MIGRATION_016, 'utf-8'));
  db.exec(readFileSync(MIGRATION_019, 'utf-8'));
  // 020 加了 chat_session.round_seq，自动续跑靠它判上限
  db.exec(readFileSync(MIGRATION_020, 'utf-8'));
  // 022 给两张成员表加了 role：upsertChatAgent 会写这一列
  db.exec(readFileSync(MIGRATION_022, 'utf-8'));
  // 025 给 chat_group 加了 kind：`listChatSessions` 的 LEFT JOIN 要读它。
  // 少了它报的是 `no such column: g.kind`（位置在 SELECT，看不出是缺迁移）。
  db.exec(readFileSync(join(__dirname, '../../migrations/025_chat_group_kind.sql'), 'utf-8'));
  // 026 给 chat_session 加了 round_cap_extra，手动解除上限要靠它
  db.exec(readFileSync(join(__dirname, '../../migrations/026_chat_round_cap_extra.sql'), 'utf-8'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('迁移 015：表结构', () => {
  it('三张表都建出来了', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toContain('chat_session');
    expect(tables).toContain('chat_message');
    expect(tables).toContain('chat_agent');
  });

  it('索引就位（会话列表与消息顺序都靠它）', () => {
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index'")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(indexes).toContain('idx_chat_session_project');
    expect(indexes).toContain('idx_chat_message_session');
    expect(indexes).toContain('idx_chat_agent_key');
  });
});

describe('会话', () => {
  it('创建后能读回，初始花费为 0', () => {
    const row = createChatSession(db, { id: 's1', title: '测试会话', projectId: '/p' });
    expect(row.title).toBe('测试会话');
    expect(row.total_cost_usd).toBe(0);
    expect(getChatSession(db, 's1')?.id).toBe('s1');
  });

  it('按项目过滤列表', () => {
    createChatSession(db, { id: 's1', title: 'A', projectId: '/p1' });
    createChatSession(db, { id: 's2', title: 'B', projectId: '/p2' });
    expect(listChatSessions(db, '/p1').map((s) => s.id)).toEqual(['s1']);
    expect(
      listChatSessions(db)
        .map((s) => s.id)
        .sort(),
    ).toEqual(['s1', 's2']);
  });

  it('花费用 SQL 自增累加（读改写会丢更新）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    addChatSessionCost(db, 's1', 0.05);
    addChatSessionCost(db, 's1', 0.03);
    expect(getChatSession(db, 's1')?.total_cost_usd).toBeCloseTo(0.08);
  });

  it('改标题', () => {
    createChatSession(db, { id: 's1', title: '旧' });
    renameChatSession(db, 's1', '新标题');
    expect(getChatSession(db, 's1')?.title).toBe('新标题');
  });

  it('删除会话连带清掉消息与角色', () => {
    // better-sqlite3 默认不开 foreign_keys pragma，故实现里显式删
    createChatSession(db, { id: 's1', title: 'T' });
    appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: 'hi' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: 'A',
      duty: '',
      systemPrompt: 'x',
    });
    deleteChatSession(db, 's1');
    expect(listChatMessages(db, 's1')).toEqual([]);
    expect(listChatAgents(db, 's1')).toEqual([]);
    expect(getChatSession(db, 's1')).toBeUndefined();
  });
});

describe('消息', () => {
  it('seq 自增，顺序稳定（不依赖 created_at 的秒级精度）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const a = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: '第一句' });
    const b = appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'agent',
      authorKey: 'x',
      content: '第二句',
    });
    expect(b.seq).toBe(a.seq + 1);
    expect(listChatMessages(db, 's1').map((m) => m.content)).toEqual(['第一句', '第二句']);
  });

  it('nextChatSeq 在空会话上返回 0', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    expect(nextChatSeq(db, 's1')).toBe(0);
  });

  it('失败标记落成 1，普通消息为 0', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const ok = appendChatMessage(db, { sessionId: 's1', authorKind: 'agent', content: 'x' });
    const bad = appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'agent',
      content: '超时',
      failed: true,
    });
    expect(ok.failed).toBe(0);
    expect(bad.failed).toBe(1);
  });

  it('保留 agent 会话 id 与花费（续聊与计费依据）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const row = appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'agent',
      authorKey: 'architect',
      agentSessionId: 'claude-uuid-1',
      content: '回答',
      costUsd: 0.0412,
    });
    expect(row.agent_session_id).toBe('claude-uuid-1');
    expect(row.cost_usd).toBeCloseTo(0.0412);
  });

  it('用户消息的 author_key 为空', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const row = appendChatMessage(db, { sessionId: 's1', authorKind: 'user', content: 'hi' });
    expect(row.author_key).toBeNull();
  });
});

describe('角色', () => {
  it('写入后按 sort_order 返回', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'b',
      provider: 'codex',
      name: 'B',
      duty: '',
      systemPrompt: 'p',
      sortOrder: 1,
    });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: 'A',
      duty: '',
      systemPrompt: 'p',
      sortOrder: 0,
    });
    expect(listChatAgents(db, 's1').map((x) => x.agent_key)).toEqual(['a', 'b']);
  });

  it('同 key 重复写入是原地更新，不会变成两个角色', () => {
    // 插成两条会让群里出现两个同名 Agent 各自持有半份上下文
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: '旧名',
      duty: '',
      systemPrompt: 'p1',
    });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: '新名',
      duty: 'd2',
      systemPrompt: 'p2',
    });
    const rows = listChatAgents(db, 's1');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe('新名');
    expect(rows[0]?.system_prompt).toBe('p2');
  });

  it('更新角色不会覆盖已有的会话 id（续聊钥匙不能被改名冲掉）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: 'A',
      duty: '',
      systemPrompt: 'p',
    });
    setChatAgentSessionId(db, 's1', 'a', 'claude-uuid-9');
    // 用户此时改了角色名
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: 'A2',
      duty: '',
      systemPrompt: 'p',
    });
    const row = listChatAgents(db, 's1')[0];
    expect(row?.name).toBe('A2');
    expect(row?.agent_session_id).toBe('claude-uuid-9');
  });

  it('setChatAgentSessionId 落库后能读回（重启不失忆）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: 'A',
      duty: '',
      systemPrompt: 'p',
    });
    setChatAgentSessionId(db, 's1', 'a', 'uuid-persist');
    expect(listChatAgents(db, 's1')[0]?.agent_session_id).toBe('uuid-persist');
  });

  it('不同会话的同名角色互不影响', () => {
    createChatSession(db, { id: 's1', title: 'T1' });
    createChatSession(db, { id: 's2', title: 'T2' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: '会话1的A',
      duty: '',
      systemPrompt: 'p',
    });
    upsertChatAgent(db, {
      sessionId: 's2',
      agentKey: 'a',
      provider: 'codex',
      name: '会话2的A',
      duty: '',
      systemPrompt: 'p',
    });
    expect(listChatAgents(db, 's1')[0]?.name).toBe('会话1的A');
    expect(listChatAgents(db, 's2')[0]?.name).toBe('会话2的A');
  });
});

describe('参与者：跨厂商字段', () => {
  it('provider 与 model 落库后能读回（跨厂商群聊的核心）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'codex',
      provider: 'codex',
      model: 'gpt-6.1-sol',
      name: 'Codex',
      duty: '偏工程实现',
      systemPrompt: 'p',
    });
    const row = listChatAgents(db, 's1')[0];
    expect(row?.provider).toBe('codex');
    expect(row?.model).toBe('gpt-6.1-sol');
  });

  it('model 省略时存 NULL（交给 CLI 决定，不写死模型名）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: 'p',
    });
    expect(listChatAgents(db, 's1')[0]?.model).toBeNull();
  });

  /**
   * 2026-12-01 用户报「选择模型后，等一会就变回默认」。
   *
   * 根因就在这一格：ON CONFLICT 的 DO UPDATE 曾把 model 排除在外
   * （按「provider/model 只在新插入时生效」的旧口径），于是界面上选完、
   * 库里仍是旧值，任何一次重新读库都会把界面打回「跟随 CLI 默认」。
   * 这一组把「改模型必须落库」钉死，包括改回默认（写 NULL）。
   */
  it('改模型会更新已存在的那一行，且能改回 NULL（默认）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const base = {
      sessionId: 's1',
      agentKey: 'claude',
      provider: 'claude',
      name: 'Claude',
      duty: '',
      systemPrompt: 'p',
    };
    upsertChatAgent(db, base);
    expect(listChatAgents(db, 's1')[0]?.model).toBeNull();

    upsertChatAgent(db, { ...base, model: 'claude-opus-5-5-low' });
    expect(listChatAgents(db, 's1')[0]?.model).toBe('claude-opus-5-5-low');

    // 换一个档位也要覆盖，而不是留着第一次的值
    upsertChatAgent(db, { ...base, model: 'opus' });
    expect(listChatAgents(db, 's1')[0]?.model).toBe('opus');

    // 选回「跟随 CLI 默认」= 写 NULL，同样是一次有效的修改
    upsertChatAgent(db, base);
    expect(listChatAgents(db, 's1')[0]?.model).toBeNull();
  });

  it('provider 仍然只在新插入时生效（改它会让旧会话钥匙指错家）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'claude',
      name: 'A',
      duty: '',
      systemPrompt: 'p',
    });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'a',
      provider: 'codex',
      model: 'gpt-5.2',
      name: 'A',
      duty: '',
      systemPrompt: 'p',
    });
    const row = listChatAgents(db, 's1')[0];
    expect(row?.provider).toBe('claude');
    // model 是同一个 upsert 里的另一列，它该更新
    expect(row?.model).toBe('gpt-5.2');
  });

  it('同一会话里可以并存多家的参与者', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const providers = ['claude', 'codex', 'gemini'] as const;
    providers.forEach((p, i) => {
      upsertChatAgent(db, {
        sessionId: 's1',
        agentKey: p,
        provider: p,
        name: p,
        duty: '',
        systemPrompt: '',
        sortOrder: i,
      });
    });
    expect(listChatAgents(db, 's1').map((a) => a.provider)).toEqual(['claude', 'codex', 'gemini']);
  });

  it('更新已有参与者时不改动 provider（换了会让续聊钥匙指向别家）', () => {
    // 各家的 session id 不通用：把 claude 的 uuid 拿去 --resume 给 codex 必然失败
    createChatSession(db, { id: 's1', title: 'T' });
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'x',
      provider: 'claude',
      name: '原名',
      duty: '',
      systemPrompt: 'p1',
    });
    setChatAgentSessionId(db, 's1', 'x', 'claude-uuid-1');
    // 用户改名时传了不同的 provider
    upsertChatAgent(db, {
      sessionId: 's1',
      agentKey: 'x',
      provider: 'codex',
      name: '新名',
      duty: '',
      systemPrompt: 'p2',
    });
    const row = listChatAgents(db, 's1')[0];
    expect(row?.name).toBe('新名');
    // provider 保持原值：ON CONFLICT 只更新 name/duty/prompt/sort
    expect(row?.provider).toBe('claude');
    expect(row?.agent_session_id).toBe('claude-uuid-1');
  });
});

/**
 * 迁移 019：发言的附件列。
 *
 * 这一列最容易出的两种错都不会报错，只会静默丢材料：
 * - 空列表写成 `'[]'`，而读侧只判 `''` ⇒ 附件的「有/无」漏判一半
 * - 腐坏的 JSON 直接 `JSON.parse` 抛错 ⇒ 整个话题打不开（一条坏记录全盘白屏）
 */
describe('迁移 019：发言附件', () => {
  const REF = {
    name: '设计稿.png',
    path: '/data/chat-attachments/s1/abc.png',
    size: 2048,
    kind: 'image' as const,
  };

  it('没有附件时只有一种「空」：空串（与 DEFAULT 同口径）', () => {
    expect(serializeChatAttachments(undefined)).toBe('');
    expect(serializeChatAttachments([])).toBe('');
    expect(parseChatAttachments('')).toEqual([]);
  });

  it('落库后原样读回（名称 / 路径 / 尺寸 / 类型都不丢）', () => {
    createChatSession(db, { id: 's1', title: 'T' });
    const row = appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'user',
      content: '看这张图',
      attachments: [REF],
    });
    const read = getChatMessage(db, row.id)!;
    expect(parseChatAttachments(read.attachments)).toEqual([REF]);
  });

  it('没带附件的老消息读出来是空数组而不是 undefined', () => {
    createChatSession(db, { id: 's2', title: 'T' });
    const row = appendChatMessage(db, { sessionId: 's2', authorKind: 'user', content: '老消息' });
    expect(parseChatAttachments(getChatMessage(db, row.id)!.attachments)).toEqual([]);
  });

  it('腐坏的 JSON 退化成「没有附件」，不让会话打不开', () => {
    expect(parseChatAttachments('{不是 json')).toEqual([]);
    expect(parseChatAttachments('"字符串"')).toEqual([]);
    // 缺 path 的条目被过滤，合法条目照常留下
    expect(parseChatAttachments(JSON.stringify([{ name: 'a' }, REF]))).toEqual([REF]);
  });
});

describe('迁移 020：轮次计数', () => {
  it('新会话从 0 开始；写入后读回同一个值', () => {
    createChatSession(db, { id: 'round-1', title: '轮次' });
    expect(getChatSessionRound(db, 'round-1')).toBe(0);
    setChatSessionRound(db, 'round-1', 3);
    expect(getChatSessionRound(db, 'round-1')).toBe(3);
  });

  it('会话不存在时读 0 而不抛错：调用方据此决定能否再续一轮', () => {
    expect(getChatSessionRound(db, 'missing')).toBe(0);
  });

  it('绝对赋值是幂等的：同一轮重复写不会把 10 轮上限数穿', () => {
    createChatSession(db, { id: 'round-2', title: '幂等' });
    setChatSessionRound(db, 'round-2', 4);
    setChatSessionRound(db, 'round-2', 4);
    expect(getChatSessionRound(db, 'round-2')).toBe(4);
  });
});

describe('迁移 026：手动解除轮次上限', () => {
  it('新会话的额外额度从 0 开始', () => {
    createChatSession(db, { id: 'cap-1', title: '额度' });
    expect(getChatSessionRoundCapExtra(db, 'cap-1')).toBe(0);
  });

  it('累加后返回库里的总值（调用方据此算有效上限）', () => {
    createChatSession(db, { id: 'cap-2', title: '额度' });
    expect(addChatSessionRoundCapExtra(db, 'cap-2', 10)).toBe(10);
    // 返回值必须来自库，而不是「参数加一遍」：并发点击后自己加会与库里漂移
    expect(addChatSessionRoundCapExtra(db, 'cap-2', 10)).toBe(20);
    expect(getChatSessionRoundCapExtra(db, 'cap-2')).toBe(20);
  });

  it('会话不存在时读 0 而不抛错；对不存在的会话自增也不报错', () => {
    expect(getChatSessionRoundCapExtra(db, 'missing')).toBe(0);
    expect(addChatSessionRoundCapExtra(db, 'missing', 10)).toBe(0);
  });

  it('脏增量（负数 / NaN / 小数）不会把额度改小或改崩', () => {
    createChatSession(db, { id: 'cap-3', title: '脏值' });
    addChatSessionRoundCapExtra(db, 'cap-3', 10);
    expect(addChatSessionRoundCapExtra(db, 'cap-3', -5)).toBe(10);
    expect(addChatSessionRoundCapExtra(db, 'cap-3', Number.NaN)).toBe(10);
    expect(addChatSessionRoundCapExtra(db, 'cap-3', 3.9)).toBe(13);
  });

  it('解除额度与轮次计数互不影响：两个独立列', () => {
    createChatSession(db, { id: 'cap-4', title: '互不影响' });
    setChatSessionRound(db, 'cap-4', 10);
    addChatSessionRoundCapExtra(db, 'cap-4', 10);
    // 解除上限不该把「已经跑了几轮」重置 —— 那等于白送十轮额度
    expect(getChatSessionRound(db, 'cap-4')).toBe(10);
    expect(getChatSessionRoundCapExtra(db, 'cap-4')).toBe(10);
  });
});

/**
 * 撤回整轮（2026-12-02）。
 *
 * ## 为什么这一组必须用真实 SQL 测
 *
 * 边界是两条 `(seq, id)` 复合比较。用 mock 测只会把「我以为的 SQL」再断言
 * 一遍，而真正容易错的是 SQLite 的比较语义：同一秒里可能落多条、`seq` 可能
 * 相等，只比 `seq` 会把下一轮的用户发言一起吞掉。这正是用户会踩到的场景
 * （连着发两句，然后想撤回第一句）。
 */
describe('撤回整轮：只删本条用户发言与它对出的回复', () => {
  /** 造会话 + 一条发言（seq 自动递增，与真实写入路径一致） */
  function say(sessionId: string, kind: 'user' | 'agent', key: string | null, text: string): number {
    const row = appendChatMessage(db, {
      sessionId,
      authorKind: kind,
      authorKey: key,
      content: text,
    });
    return row.id;
  }

  it('删掉整轮，下一轮一个字都不动', () => {
    createChatSession(db, { id: 's1', title: 't', projectId: '/p' });
    const u1 = say('s1', 'user', null, '第一问');
    say('s1', 'agent', 'claude', '第一答');
    say('s1', 'agent', 'codex', '第二答');
    const u2 = say('s1', 'user', null, '第二问');
    say('s1', 'agent', 'claude', '第二答的回复');

    const deleted = deleteChatMessageWithReplies(db, u1);

    // 删了三行：u1 + 两条回复
    expect(deleted).toHaveLength(3);
    expect(deleted).toContain(u1);
    const left = listChatMessages(db, 's1').map((m) => m.content);
    // 第二轮原封不动
    expect(left).toEqual(['第二问', '第二答的回复']);
    expect(getChatMessage(db, u2)?.content).toBe('第二问');
  });

  it('最后一轮删到会话末尾（没有下一条用户发言）', () => {
    createChatSession(db, { id: 's1', title: 't', projectId: '/p' });
    say('s1', 'user', null, '第一问');
    const u2 = say('s1', 'user', null, '最后一问');
    say('s1', 'agent', 'claude', '最后一答');

    const deleted = deleteChatMessageWithReplies(db, u2);

    expect(deleted).toHaveLength(2);
    expect(listChatMessages(db, 's1').map((m) => m.content)).toEqual(['第一问']);
  });

  it('同一 seq 上的下一条用户发言不会被误删', () => {
    createChatSession(db, { id: 's1', title: 't', projectId: '/p' });
    // 手工塞两条 seq 相同的记录：真实库里同一批写入可能撞上同一秒，
    // 这条用例守的是「右边界不能只比 seq」
    const a = appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'user',
      content: 'A 问',
      seq: 10,
    });
    appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'agent',
      authorKey: 'claude',
      content: 'A 答',
      seq: 10,
    });
    appendChatMessage(db, {
      sessionId: 's1',
      authorKind: 'user',
      content: 'B 问',
      seq: 10,
    });

    const deleted = deleteChatMessageWithReplies(db, a.id);

    // 只删 A 那两句；B 问虽然 seq 相同，但 id 更大，属于下一轮
    expect(deleted).toHaveLength(2);
    expect(listChatMessages(db, 's1').map((m) => m.content)).toEqual(['B 问']);
  });

  it('传 Agent 回复进来会被拒绝（否则只剩半轮）', () => {
    createChatSession(db, { id: 's1', title: 't', projectId: '/p' });
    say('s1', 'user', null, '问');
    const agentId = say('s1', 'agent', 'claude', '答');

    expect(deleteChatMessageWithReplies(db, agentId)).toEqual([]);
    // 原样保留，没删出残片
    expect(listChatMessages(db, 's1')).toHaveLength(2);
  });

  it('不存在的消息返回空，不误删整个会话', () => {
    createChatSession(db, { id: 's1', title: 't', projectId: '/p' });
    say('s1', 'user', null, '问');

    expect(deleteChatMessageWithReplies(db, 999999)).toEqual([]);
    expect(listChatMessages(db, 's1')).toHaveLength(1);
  });

  it('只删本会话：别的会话里同 seq 的消息不受影响', () => {
    createChatSession(db, { id: 's1', title: 't1', projectId: '/p' });
    createChatSession(db, { id: 's2', title: 't2', projectId: '/p' });
    const u1 = say('s1', 'user', null, '会话一的问');
    say('s1', 'agent', 'claude', '会话一的答');
    say('s2', 'user', null, '会话二的问');
    say('s2', 'agent', 'claude', '会话二的答');

    deleteChatMessageWithReplies(db, u1);

    expect(listChatMessages(db, 's1')).toHaveLength(0);
    // 另一个会话必须完好
    expect(listChatMessages(db, 's2')).toHaveLength(2);
  });
});
