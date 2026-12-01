/**
 * 「TTL + 进程级 single-flight」缓存原语。
 *
 * ## 为什么抽到一处之后还要单独测
 *
 * 这段逻辑原先在通道探测与模型发现里各有一份，覆盖它的是那两个模块的
 * 测试 —— 也就是说，任何一处把「失败不留缓存」写错，只要另一处的用例
 * 碰巧没覆盖到，就没人发现。抽成共用原语后，语义在一个地方钉死。
 *
 * ## 这里要守的四条
 *
 * 1. **并发合并**：TTL 内多个调用拿到同一个 Promise 身份，底层只跑一次。
 * 2. **过期重跑**：过了 TTL 真的再跑一次。
 * 3. **失败不留缓存**：reject 之后下一次必须真重试，否则一次抖动会冻住整块结论。
 * 4. **槽位隔离**：不同 Symbol 的两份缓存互不影响（两个模块各管各的 TTL）。
 *
 * 用假时钟而不是真等待：真等 60 秒会让这套测试慢到没人愿意跑。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCachedPromise } from '../../electron/cached-promise';

/** 每个测试用独立 Symbol，避免互相看见对方的进程级槽位 */
let seq = 0;
const freshKey = (): symbol => Symbol.for(`test.cached-promise.${(seq += 1)}`);

describe('进程级缓存原语', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('TTL 内并发调用合并成一次，且拿到同一个 Promise 身份', async () => {
    let runs = 0;
    const cache = createCachedPromise(freshKey(), 60_000, async () => {
      runs += 1;
      return 'v';
    });

    const a = cache.get();
    const b = cache.get();
    expect(a).toBe(b);
    expect(await Promise.all([a, b])).toEqual(['v', 'v']);
    expect(runs).toBe(1);
  });

  it('过了 TTL 真的重跑（用户装完 CLI 要能见到新结论）', async () => {
    let runs = 0;
    const cache = createCachedPromise(freshKey(), 1_000, async () => {
      runs += 1;
      return runs;
    });

    expect(await cache.get()).toBe(1);
    vi.advanceTimersByTime(999);
    // 用 Date.now() 判定，假时钟推进 999ms 仍在有效期内
    expect(await cache.get()).toBe(1);
    expect(runs).toBe(1);

    vi.advanceTimersByTime(2);
    expect(await cache.get()).toBe(2);
    expect(runs).toBe(2);
  });

  it('失败不留缓存：一次抖动不该把整块结论冻住整个 TTL', async () => {
    let runs = 0;
    const cache = createCachedPromise(freshKey(), 60_000, async () => {
      runs += 1;
      if (runs === 1) throw new Error('抖一下');
      return 'ok';
    });

    await expect(cache.get()).rejects.toThrow('抖一下');
    // 仍在 TTL 内，但因为失败过，必须真的再跑一次
    expect(await cache.get()).toBe('ok');
    expect(runs).toBe(2);
  });

  it('失败之后第三次调用用回第二次的结果（失败不缓存，成功照常缓存）', async () => {
    let runs = 0;
    const cache = createCachedPromise(freshKey(), 60_000, async () => {
      runs += 1;
      if (runs === 1) throw new Error('抖一下');
      return runs;
    });

    await expect(cache.get()).rejects.toThrow();
    expect(await cache.get()).toBe(2);
    expect(await cache.get()).toBe(2);
    expect(runs).toBe(2);
  });

  it('reset 之后立刻重跑，不等 TTL', async () => {
    let runs = 0;
    const cache = createCachedPromise(freshKey(), 60_000, async () => {
      runs += 1;
      return runs;
    });

    expect(await cache.get()).toBe(1);
    cache.reset();
    expect(await cache.get()).toBe(2);
  });

  it('不同 Symbol 的两份缓存互不影响：一份 reset 不波及另一份', async () => {
    let fastRuns = 0;
    let slowRuns = 0;
    const fast = createCachedPromise(freshKey(), 60_000, async () => {
      fastRuns += 1;
      return 'fast';
    });
    const slow = createCachedPromise(freshKey(), 60_000, async () => {
      slowRuns += 1;
      return 'slow';
    });

    expect(await fast.get()).toBe('fast');
    expect(await slow.get()).toBe('slow');

    fast.reset();
    expect(await fast.get()).toBe('fast'); // 重跑
    expect(await slow.get()).toBe('slow'); // 仍是缓存

    expect(fastRuns).toBe(2);
    expect(slowRuns).toBe(1);
  });

  it('同一个 Symbol 的两次 createCachedPromise 共享槽位（模块副本各建一份也只有一个状态）', async () => {
    const key = freshKey();
    let runsA = 0;
    let runsB = 0;
    const a = createCachedPromise(key, 60_000, async () => {
      runsA += 1;
      return 'a';
    });
    const b = createCachedPromise(key, 60_000, async () => {
      runsB += 1;
      return 'b';
    });

    expect(await a.get()).toBe('a');
    // b 拿到的是 a 留下的缓存 —— 这正是「多份模块副本共用一份状态」的效果
    expect(await b.get()).toBe('a');
    expect(runsA).toBe(1);
    expect(runsB).toBe(0);
  });
});
