/**
 * `chat:upsertAgent` 不许往参谋会话里塞第二个参与者（2026-12-02）。
 *
 * ## 为什么组表的锁还不够
 *
 * 会话内的参与者是**另一张表**（`chat_agent`），而 `chat:upsertAgent` 只认
 * `sessionId` —— 它压根不知道组配置那回事，所以 `chatGroups:upsertMember`
 * 的拒绝拦不到它。现场实测：参谋会话里被写进了 8 个参与者，全程没有一条
 * 请求经过 `chatGroups:*`。
 *
 * 这条链的终点是提示词：进了会话表的人，下一轮就会带着自己的身份说话。
 * 所以判据要落在「这个会话属于哪个组」这个既成事实上，而不是调用方传的参数。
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

vi.mock('../../electron/ipc/chat-round', () => ({ runRound: async () => {} }));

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
import { ensureStaffGroup } from '../../electron/ipc/staff-group';
import {
  createChatGroup,
  createChatSession,
  initDatabase,
  listChatAgents,
  upsertChatGroupMember,
} from '@zh/db';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-session-guard-'));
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

function call(payload: unknown): Promise<Record<string, unknown>> {
  const fn = hoisted.handlers.get('chat:upsertAgent');
  if (!fn) throw new Error('chat:upsertAgent 未注册');
  return fn({}, payload);
}

const agentPayload = (sessionId: string, agentKey: string) => ({
  sessionId,
  agentKey,
  name: agentKey,
  provider: agentKey,
  model: null,
  duty: '',
  role: 'executor',
  systemPrompt: '',
});

describe('合作者不能进参谋会话', () => {
  it('往参谋会话加别的 Agent → 拒绝，会话表不变', async () => {
    const group = ensureStaffGroup(hoisted.db!);
    createChatSession(hoisted.db!, { id: 's-staff', groupId: group.id, title: '参谋' });

    const res = await call(agentPayload('s-staff', 'claude'));

    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('一对一');
    expect(listChatAgents(hoisted.db!, 's-staff')).toHaveLength(0);
  });

  it('参谋本人可以写（正常路径不误伤）', async () => {
    const group = ensureStaffGroup(hoisted.db!);
    createChatSession(hoisted.db!, { id: 's-staff2', groupId: group.id, title: '参谋' });

    const res = await call(agentPayload('s-staff2', 'chief'));

    expect(res.ok).toBe(true);
  });

  /** 项目群照旧：这条规则只认组类型，不认「名字像参谋」 */
  it('项目群加人不受影响', async () => {
    const g = createChatGroup(hoisted.db!, { id: 'g-proj', projectId: '/tmp/p', name: '正常群' });
    upsertChatGroupMember(hoisted.db!, {
      groupId: g.id,
      agentKey: 'claude',
      provider: 'claude',
      model: null,
      name: 'Claude',
      duty: '',
      role: 'executor',
      systemPrompt: '',
      sortOrder: 0,
    });
    createChatSession(hoisted.db!, { id: 's-proj', groupId: g.id, title: '正常话题' });

    const res = await call(agentPayload('s-proj', 'codex'));

    expect(res.ok).toBe(true);
    expect(listChatAgents(hoisted.db!, 's-proj').map((a) => a.agent_key)).toEqual(['codex']);
  });
});
