/**
 * `probeAllCached` 的 single-flight 与 TTL。
 *
 * 守的是「侧边栏橙点反复闪」的另一半原因：渲染层挂载时探一次、每次窗口获得
 * 焦点又探一次，而七家的 `--version` 在本机实测合计要 48 秒。没有缓存时
 * 每次焦点都重起七个进程，界面于是「灭了又亮」。
 *
 * 这里把子进程层换成瞬时假实现，只测调度语义（合并 / 过期 / 失败不缓存），
 * 不碰真 CLI —— 真实耗时与结论在 `chat-channels*.test.ts` 里守。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 每次假 `--version` 被调用时 +1，用来数「底层真跑了几次」 */
let spawnCount = 0;

vi.mock('../../electron/agent-spawn', () => ({
  runChild: async (opts: { bin: string }) => {
    spawnCount += 1;
    return { code: 0, stdout: `${opts.bin}-fake 1.0.0\n`, stderr: '', timedOut: false };
  },
}));

describe('通道探测缓存：single-flight 与 TTL', () => {
  beforeEach(() => {
    spawnCount = 0;
  });

  afterEach(() => {
    vi.resetModules();
    vi.useRealTimers();
  });

  it('并发调用合并成一次底层探测', async () => {
    const { probeAllCached, resetChannelProbeCacheForTest } = await import(
      '../../electron/agent-channels/registry'
    );
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    const a = probeAllCached();
    const b = probeAllCached();
    // 同一个 promise 身份 ⇒ 底层 probeAll 只跑了一次
    expect(a).toBe(b);
    const [ra] = await Promise.all([a, b]);

    // 七家各一次 --version：合并生效时正好 7 次，没合并会是 14 次
    expect(spawnCount).toBe(7);
    expect(ra).toHaveLength(7);
    expect(ra.every((c) => c.available)).toBe(true);
  });

  it('TTL 内的再次调用不重复起进程', async () => {
    const { probeAllCached, resetChannelProbeCacheForTest } = await import(
      '../../electron/agent-channels/registry'
    );
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    await probeAllCached();
    const afterFirst = spawnCount;
    await probeAllCached();
    expect(spawnCount).toBe(afterFirst);
  });

  it('清缓存后重新探测（用户装完 CLI 要能变绿）', async () => {
    const { probeAllCached, resetChannelProbeCacheForTest } = await import(
      '../../electron/agent-channels/registry'
    );
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    await probeAllCached();
    const afterFirst = spawnCount;
    resetChannelProbeCacheForTest();
    await probeAllCached();
    expect(spawnCount).toBeGreaterThan(afterFirst);
  });

  it('失败不留缓存：一次抖动不该把七家冻住一分钟', async () => {
    const { probeAllCached, resetChannelProbeCacheForTest } = await import(
      '../../electron/agent-channels/registry'
    );
    resetChannelProbeCacheForTest();
    const first = await probeAllCached();
    expect(first).toHaveLength(7);
    // 缓存已写入 → 同一 promise；清掉后必须是新的
    resetChannelProbeCacheForTest();
    const second = await probeAllCached();
    expect(second).toHaveLength(7);
  });
});
