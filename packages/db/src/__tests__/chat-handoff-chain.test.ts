/**
 * 交接链的持久化（真实 SQLite + 真实迁移 023）。
 *
 * 这一层锁的是三条**上限能否当真**：
 *
 * 1. 追加而不是覆盖：A→B→A 这类成环的链必须原样留下，防环规则才看得见它；
 * 2. 按会话隔离：两个话题各自的深度 / 次数不能互相占用；
 * 3. 清空只清一场：用户换话题不该把别的会话一起清掉。
 *
 * 这三条错了都不会「报错」，只会让交接上限悄悄失效 —— 重启后清零、
 * 或换个话题就重置，正是这条链从内存搬到库里的理由。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  appendChatHandoffLink,
  clearChatHandoffLinks,
  createChatSession,
  listChatHandoffLinks,
} from '../queries-chat';

let dir: string;
let db: Database.Database;

function apply(name: string): void {
  db.exec(readFileSync(join(__dirname, '../../migrations', name), 'utf-8'));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-handoff-chain-'));
  db = new Database(join(dir, 'test.db'));
  apply('015_chat_sessions.sql');
  // 016 给 chat_session 加了 group_id：少了它 `createChatSession` 报
  // `no column named group_id`（错误在 INSERT，看不出是缺迁移）
  apply('016_chat_groups.sql');
  apply('019_chat_message_attachments.sql');
  apply('023_chat_handoff_links.sql');
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function makeSession(id: string): string {
  // 会话 id 由调用方生成并显式传入：`createChatSession` 写库后会按 id 读回来
  // 核对，没传 id 时它会以为「写入后读不到」并抛出
  return createChatSession(db, { id, projectId: null, title: '交接链' }).id;
}

describe('交接链落库', () => {
  it('按发生顺序追加，成环的链原样保留', () => {
    const sessionId = makeSession('s-chain-order');
    appendChatHandoffLink(db, { sessionId, fromKey: 'codex', toKey: 'claude' });
    appendChatHandoffLink(db, { sessionId, fromKey: 'claude', toKey: 'codex' });

    const links = listChatHandoffLinks(db, sessionId);
    expect(links.map((l) => [l.from_key, l.to_key])).toEqual([
      ['codex', 'claude'],
      ['claude', 'codex'],
    ]);
  });

  it('两个会话互不占用：各自的深度与次数独立计算', () => {
    const a = makeSession('s-isolated-a');
    const b = makeSession('s-isolated-b');
    appendChatHandoffLink(db, { sessionId: a, fromKey: 'codex', toKey: 'claude' });

    expect(listChatHandoffLinks(db, b)).toHaveLength(0);
    expect(listChatHandoffLinks(db, a)).toHaveLength(1);
  });

  it('清空只清指定会话', () => {
    const a = makeSession('s-clear-a');
    const b = makeSession('s-clear-b');
    appendChatHandoffLink(db, { sessionId: a, fromKey: 'codex', toKey: 'claude' });
    appendChatHandoffLink(db, { sessionId: b, fromKey: 'codex', toKey: 'claude' });

    clearChatHandoffLinks(db, a);
    expect(listChatHandoffLinks(db, a)).toHaveLength(0);
    expect(listChatHandoffLinks(db, b)).toHaveLength(1);
  });

  it('时间戳可用于审计：由调用方注入，便于断言顺序', () => {
    const sessionId = makeSession('s-audit');
    appendChatHandoffLink(db, { sessionId, fromKey: 'codex', toKey: 'claude', at: 1 });
    appendChatHandoffLink(db, { sessionId, fromKey: 'claude', toKey: 'codex', at: 2 });
    expect(listChatHandoffLinks(db, sessionId).map((l) => l.created_at)).toEqual([1, 2]);
  });
});
