/**
 * 进程级状态槽（挂在 `globalThis` 的 Symbol 上）。
 *
 * ## 为什么状态不能住在模块级变量里
 *
 * 同一个进程里可能有多份同一个模块：`@zh/*` 按消费者注入副本，
 * 开发态还可能同时存在 tsx 直跑的一份与 dist 里的一份。模块级 `Map`
 * 会让每份副本各存一份状态 —— 「进程内 single-flight」于是等于没做
 * （`tool-probe.ts` 的注释里记着实测：一轮扫描里同一工具被探了 3 次）。
 *
 * `Symbol.for` 是全局注册表，取到的永远是同一个 Symbol，副本再多也共用一个槽。
 *
 * ## 为什么要有这个文件
 *
 * 通道探测缓存与本地模型发现缓存原先各自抄了一遍「没有就建一个」的
 * 双重断言（`globalThis as unknown as Record<...>`）；改写成 Reflect 之后
 * 两处逐字相同，被 jscpd 判成重复代码。这类「一份状态 + 一次取」的样板
 * 写两遍，最容易的分叉是某天只给其中一处加了重置逻辑。
 *
 * 注意：只收「取/建」这一件事。状态**内部**的结构（cache / ttl / enabled）
 * 由调用方定义 —— 各模块的缓存语义不同，强行统一会做出一个谁都不好用的
 * 泛型容器。
 */

/**
 * 取一个进程级状态槽；不存在时用 `create()` 建好并挂上去。
 *
 * `create` 只在首次调用时执行一次，之后的调用方拿到的是同一个对象。
 * 并发调用不会各建一个：JS 是单线程，`Reflect.get` 与 `Reflect.set`
 * 之间没有 await，不存在交错。
 */
export function processGlobalSlot<T extends object>(key: symbol, create: () => T): T {
  const existing = Reflect.get(globalThis, key) as T | undefined;
  if (existing) return existing;
  const created = create();
  Reflect.set(globalThis, key, created);
  return created;
}
