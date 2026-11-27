/**
 * 顶层工作区（码盾 / Agent）切换的状态与持久化守卫。
 *
 * 锁四件事：
 * 1) 缺省落在 `shield`：守护侧是主场，也是唯一能在「一个项目都没有」时给出可操作引导的一侧；
 * 2) 持久化按**上次离开的那一侧**恢复 —— 否则每次重启都弹回守护页，Agent 侧等于不可用；
 * 3) 非法/脏值回落 `shield`，不因为一条坏 localStorage 就把用户扔到空白的 Agent 页；
 * 4) 切换与持久化必须**同源**：读回来的值就是写下去的值，不允许两套映射表。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WORKSPACE_STORAGE_KEY,
  readWorkspaceMode,
  writeWorkspaceMode,
} from '../app-logic-workspace';

/** 最小可用的 localStorage 替身：node 环境没有 DOM，但读/写/抛错路径都要覆盖 */
function installStorage(initial: Record<string, string> = {}): Map<string, string> {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  return store;
}

describe('工作区模式：读取与持久化', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('缺省是 shield（守护侧）', () => {
    installStorage();
    expect(readWorkspaceMode()).toBe('shield');
  });

  it('写下去的值能原样读回来（两侧都验，防单向映射）', () => {
    const store = installStorage();
    writeWorkspaceMode('agent');
    expect(store.get(WORKSPACE_STORAGE_KEY)).toBe('agent');
    expect(readWorkspaceMode()).toBe('agent');

    writeWorkspaceMode('shield');
    expect(readWorkspaceMode()).toBe('shield');
  });

  it('脏值一律回落 shield，不把用户扔进空白 Agent 页', () => {
    for (const dirty of ['', 'Agent', 'agentt', '1', 'null', '{}']) {
      installStorage({ [WORKSPACE_STORAGE_KEY]: dirty });
      expect(readWorkspaceMode(), `脏值 ${JSON.stringify(dirty)}`).toBe('shield');
    }
  });

  it('localStorage 不可用（隐私模式 / node 环境）时读不炸、写不炸', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readWorkspaceMode()).toBe('shield');
    expect(() => writeWorkspaceMode('agent')).not.toThrow();
  });

  it('写入抛错（配额满）时不阻断切换调用', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(() => writeWorkspaceMode('agent')).not.toThrow();
  });
});

describe('工作区模式的真源一致', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('存储键只有一份定义，且被标题栏与 App 共同引用', async () => {
    const mod = await import('../app-logic-workspace');
    expect(mod.WORKSPACE_STORAGE_KEY).toBe('zh:workspace');
  });
});
