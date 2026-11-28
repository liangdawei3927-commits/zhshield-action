/**
 * `chat:removeAgent` 处理器的真实落库行为（2026-11-26 新增）。
 *
 * 这是「管理Agent → 移除」链路的最后一环：渲染层把 sessionId + agentKey 传进来，
 * 主进程必须真的删掉 `chat_agent` 里那一行。只测 UI 结构调整证明不了数据库被改，
 * 所以这里起一个真实迁移过的内存库，调用处理器后用 `listChatAgents` 回读。
 *
 * 参数校验也在这里锁住：sessionId / agentKey 任一为空都不能删（否则可能误删整表）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';

type Handler = (event: unknown, payload: unknown) => Promise<Record<string, unknown>>;

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  db: null as Database.Database | null,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => hoisted.handlers.set(channel, fn),
  },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/ipc-context', () => ({
  getDb: () => hoisted.db,
  whenDbReady: async () => {},
  requireDbReady: async () => hoisted.db,
}));

vi.mock('../../electron/agent-channels/registry', () => ({
  probeAll: async () => [],
  getChannel: () => undefined,
  providerLabel: (p: string) => p,
}));

vi.mock('../../electron/ipc/chat-round', () => ({
  runRound: async () => {},
}));

vi.mock('../../electron/ipc/running-registry', () => ({
  RunningRegistry: class {
    has() {
      return false;
    }
    add() {}
    remove() {}
    stop() {
      return false;
    }
  },
  registerStopHandler: () => {},
  registerConcludeHandler: () => {},
}));

import { registerChatIpc } from '../../electron/ipc/chat';
import { createChatSession, initDatabase, listChatAgents, upsertChatAgent } from '@zh/db';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-remove-agent-'));
  hoisted.db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
  hoisted.handlers.clear();
  registerChatIpc();
});

afterEach(() => {
  hoisted.db?.close();
  hoisted.db = null;
  rmSync(dir, { recursive: true, force: true });
});

function seed(sessionId: string): void {
  const db = hoisted.db!;
  createChatSession(db, { id: sessionId, title: '测试会话' });
  for (const provider of ['claude', 'gemini']) {
    upsertChatAgent(db, {
      sessionId,
      agentKey: provider,
      name: provider,
      provider,
      model: null,
      duty: '',
      systemPrompt: '',
    });
  }
}

describe('chat:removeAgent：真删会话表', () => {
  it('删掉指定参与者，另一位保留', async () => {
    seed('s1');
    expect(listChatAgents(hoisted.db!, 's1')).toHaveLength(2);

    const handler = hoisted.handlers.get('chat:removeAgent')!;
    const res = await handler({}, { sessionId: 's1', agentKey: 'claude' });

    expect(res.ok).toBe(true);
    const left = listChatAgents(hoisted.db!, 's1').map((a) => a.agent_key);
    expect(left).toEqual(['gemini']);
  });

  it('缺 sessionId 或 agentKey 时拒绝，且不动库', async () => {
    seed('s2');
    const handler = hoisted.handlers.get('chat:removeAgent')!;
    expect((await handler({}, { agentKey: 'claude' })).ok).toBe(false);
    expect((await handler({}, { sessionId: 's2' })).ok).toBe(false);
    expect((await handler({}, { sessionId: ' ', agentKey: 'claude' })).ok).toBe(false);
    expect(listChatAgents(hoisted.db!, 's2')).toHaveLength(2);
  });

  it('删不存在的 key 不报错（幂等）', async () => {
    seed('s3');
    const handler = hoisted.handlers.get('chat:removeAgent')!;
    expect((await handler({}, { sessionId: 's3', agentKey: 'nobody' })).ok).toBe(true);
    expect(listChatAgents(hoisted.db!, 's3')).toHaveLength(2);
  });
});
