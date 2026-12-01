/**
 * 进程级「TTL + single-flight」缓存（通道探测与本地模型发现共用）。
 *
 * ## 两处为什么必须共用一份
 *
 * 通道探测（`agent-channels/registry.ts`）与模型发现（`model-local-discovery.ts`）
 * 的缓存语义**逐字相同**：TTL 内直接复用同一个 Promise（并发调用者拿到同一身份，
 * 底层只跑一次）；失败不留缓存（一次抖动不该把整块结论冻住一分钟）；
 * 状态挂在 `globalThis` 的 Symbol 槽上（同一个进程里可能有多份模块副本）。
 *
 * 各写一遍时，最容易分叉的地方是**失败清理**与**重置**：某天只给其中一处补了
 * `try/finally`，另一处就会在失败后留下半截状态，而这种缺陷只在真失败时才显形。
 *
 * ## 语义上的两个约定
 *
 * - **reject 不缓存**：`load` 失败时清空槽位再原样抛出，下一次调用会真重跑。
 * - **缓存的是 Promise 而不是结果**：并发调用者在结果出来之前就已经共享了同一个
 *   Promise，这才是 single-flight；如果等结果出来再写，并发窗口里的每个调用都会起一遍。
 */
import { processGlobalSlot } from './process-global-slot';

/** 一个 Promise 缓存的形状：创建时刻 + 在途/已完成的结果 */
export interface PromiseCacheEntry<T> {
  at: number;
  promise: Promise<T>;
}

/**
 * @param key 进程级槽位的 Symbol（`Symbol.for(...)`，同一进程副本间共享）
 * @param ttlMs 缓存有效期；从 `load` **开始**起的毫秒数
 * @param load 真正的取数函数（会起子进程 / 读盘，必须真的慢）
 */
export function createCachedPromise<T>(key: symbol, ttlMs: number, load: () => Promise<T>) {
  const slot = (): { cache: PromiseCacheEntry<T> | null } =>
    processGlobalSlot(key, () => ({ cache: null as PromiseCacheEntry<T> | null }));

  return {
    /** 取结果：TTL 内复用，过期或失败后重跑 */
    get(): Promise<T> {
      const state = slot();
      const cached = state.cache;
      if (cached && Date.now() - cached.at < ttlMs) return cached.promise;

      const promise = load().catch((err: unknown) => {
        // 失败不留缓存：下一次要真重试，否则一次抖动会把整块结论冻住整个 TTL
        state.cache = null;
        throw err;
      });
      state.cache = { at: Date.now(), promise };
      return promise;
    },

    /** 单测用：清掉缓存（进程级状态，测试之间必须隔离） */
    reset(): void {
      slot().cache = null;
    },
  };
}
