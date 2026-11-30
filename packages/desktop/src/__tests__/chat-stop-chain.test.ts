/**
 * 用户中止 → 交接链作废（需求稿六第 128 行 / 验收用例 9）。
 *
 * ## 为什么这条要单独测
 *
 * 链上同时挂着防环、深度、次数三条上限。中止后若不清，用户「重来一次」会被
 * 上一场的残留直接判成「交接深度已到上限」—— 而这一次其实什么都还没发生，
 * 用户看到的是一个无法解释的拒绝。
 *
 * ## 三个边界同样重要
 *
 * 1. **没有任务在跑时点停止，不得清链**：那会把上一场已发生的交接记录抹掉，
 *    而用户只是点了一下没反应的按钮；
 * 2. **只清真的在跑的那个会话**：清错会把另一个话题的防环记录一起抹掉；
 * 3. **会话 id 必须在 stop 之前取**：`stop()` 会摘掉登记，之后再问就是 undefined。
 *
 * 用例走**真实注册的处理器**（而不是在测试里重抄一遍顺序）：顺序错了正是这条
 * 缺陷的成因，重抄一遍等于把被测逻辑换成测试自己的实现。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown) => Promise<{ ok: boolean; error?: string }>;

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  /** 当前被当作「发事件的窗口」的那个 id */
  winId: 1,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => hoisted.handlers.set(channel, fn),
  },
  BrowserWindow: {
    fromWebContents: () => ({ id: hoisted.winId }),
  },
}));

import { RunningRegistry, registerStopHandler } from '../../electron/ipc/running-registry';

function setup() {
  hoisted.handlers.clear();
  const cleared: string[] = [];
  const registry = new RunningRegistry();
  registerStopHandler('chat:stop', registry, '当前没有进行中的讨论', (sessionId) => {
    cleared.push(sessionId);
  });
  const handler = hoisted.handlers.get('chat:stop')!;
  return { registry, cleared, handler };
}

beforeEach(() => {
  hoisted.winId = 1;
});

describe('中止与交接链', () => {
  it('中止在跑的会话：把它的 sessionId 交给清理钩子', async () => {
    const { registry, cleared, handler } = setup();
    registry.start(1, 's-alpha');

    const res = await handler({});

    expect(res.ok).toBe(true);
    expect(cleared).toEqual(['s-alpha']);
  });

  it('没有任务在跑时点停止：拒绝，且不产生任何清理', async () => {
    const { cleared, handler } = setup();

    const res = await handler({});

    expect(res.ok).toBe(false);
    expect(cleared).toEqual([]);
  });

  it('只清在跑的那个窗口对应的会话，不误伤另一个话题', async () => {
    const { registry, cleared, handler } = setup();
    registry.start(1, 's-alpha');
    registry.start(2, 's-beta');

    await handler({});

    expect(cleared).toEqual(['s-alpha']);
    // 另一个窗口的登记不受影响
    expect(registry.runningSessionOf(2)).toBe('s-beta');
  });

  it('会话 id 在 stop 之前取：window 2 停的是它自己的会话', async () => {
    const { registry, cleared } = setup();
    registry.start(1, 's-alpha');
    registry.start(2, 's-beta');
    hoisted.winId = 2;

    await hoisted.handlers.get('chat:stop')!({});

    expect(cleared).toEqual(['s-beta']);
  });

  it('未登记会话 id 的旧调用方：拿不到就不清（宁可不清楚，也不清错）', async () => {
    const { registry, cleared, handler } = setup();
    registry.start(1);

    await handler({});

    expect(cleared).toEqual([]);
  });

  it('正常结束后登记被摘掉：下一轮不会误清上一场的链', () => {
    const { registry } = setup();
    registry.start(1, 's-alpha');
    registry.done(1);
    expect(registry.runningSessionOf(1)).toBeUndefined();
  });
});
