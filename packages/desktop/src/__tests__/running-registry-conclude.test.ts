/**
 * `RunningRegistry` 的「收束」与「中止」两条路。
 *
 * 这两个操作的承诺完全不同，混成一个 abort 会让用户点「给我结论」时
 * 把已经等到的一整轮发言一起丢掉。用例直接驱动这个类，
 * 不必起 Electron（它的 `stop` / `done` 是纯 Map 操作）。
 */
import { describe, expect, it, vi } from 'vitest';

/**
 * 惰性加载：`running-registry.ts` 顶层 import 了 electron，测试环境需要替身。
 * 只替身这两个 API —— 多替一分都会让「真的注册了 handler」这件事失去证据。
 */
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
}));

const { RunningRegistry } = await import('../../electron/ipc/running-registry');

describe('RunningRegistry：收束', () => {
  it('收束不 abort 当前轮 —— 已等到的发言不该被丢掉', () => {
    const reg = new RunningRegistry();
    const c = reg.start(1);
    expect(c).not.toBeNull();

    expect(reg.requestConclude(1)).toBe(true);
    expect(reg.isConcludeRequested(1)).toBe(true);
    expect(c?.signal.aborted).toBe(false);
  });

  it('中止会 abort 并清掉收束标记：两条路不能串味', () => {
    const reg = new RunningRegistry();
    const c = reg.start(1);
    reg.requestConclude(1);
    expect(reg.stop(1)).toBe(true);
    expect(c?.signal.aborted).toBe(true);
    expect(reg.isConcludeRequested(1)).toBe(false);
  });

  it('新的一轮不继承上一轮的收束请求：否则刚发一句就直接出结论', () => {
    const reg = new RunningRegistry();
    reg.start(1);
    reg.requestConclude(1);
    reg.done(1);
    reg.start(1);
    expect(reg.isConcludeRequested(1)).toBe(false);
  });

  it('没有在跑的任务时收束返回 false（界面不该等一个不会来的结论）', () => {
    const reg = new RunningRegistry();
    expect(reg.requestConclude(9)).toBe(false);
  });
});
