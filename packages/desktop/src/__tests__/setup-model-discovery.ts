/**
 * 全局测试 setup：把「本机模型发现」换成常量桩。
 *
 * ## 为什么必须全局做
 *
 * 「自动」档的模型名在**发言这一刻**解析（`chat-round-speak.ts` 的
 * `effectiveModel`），解析要 `await discoverLocalModelsCached()`。缓存未命中时
 * 它会真跑 `opencode models` —— 本机实测 15 秒，代码里封顶 8 秒。
 *
 * 12 个 `runRound` 相关用例都用「自动」档，且每个测试文件是独立进程（`pool:
 * 'forks'`），进程级缓存跨不过文件边界，于是每个文件都要白等一次。表现不是
 * 「断言错」，而是**每个用例 5 秒超时**，随后超时那次的提示词在测试结束后才
 * 到达，还会污染下一条用例的断言（`chat-announcement-round` 就是这么红的）。
 *
 * 返回空清单即可：`resolveAutoModel` 会回落到内置表，模型名与这些用例的
 * 判据无关。真正的发现逻辑由 `model-discovery.test.ts` 直接测纯函数，
 * 那条路径仍走 `importOriginal`，不受影响。
 */
import { vi } from 'vitest';

vi.mock('../../electron/model-local-discovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/model-local-discovery')>();
  return {
    ...actual,
    // 生产调用方用的带缓存版本，以及裸版本，一并换掉
    discoverLocalModelsCached: async () => ({}),
    discoverLocalModels: async () => ({}),
    resetModelDiscoveryCacheForTest: () => {},
  };
});
