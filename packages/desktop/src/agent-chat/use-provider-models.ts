/**
 * 「本机模型清单」的取数与缓存（菜单打开时读一次）。
 *
 * ## 为什么放在 hook 里而不是塞进 model-catalog
 *
 * `model-catalog.ts` 是纯数据模块，被 SSR 测试直接渲染 —— 里面一旦有 IPC 调用，
 * 菜单就会在「主进程没起来」的场合下炸掉。这里刻意把副作用关在 hook 里，
 * 目录本身保持纯函数，两条路互不牵连。
 *
 * ## 缓存两层
 *
 * 渲染层这层只是「同一次会话里菜单开合多次不重复走 IPC」；
 * 主进程侧那层（`model-local-discovery.ts`）才是真正的 60 秒 TTL。
 * 两层都按同一个时长：短了等于没缓存，长了则用户装完新版本看不到新名字。
 *
 * ## 读不到时不阻塞菜单
 *
 * 初始值是空数组 ⇒ 菜单照旧渲染内置兜底清单；IPC 回来后再补上本机读到的那些。
 * 反过来（先等 IPC 再渲染）会让点开菜单先空半秒，那是最难受的形态。
 */
import { useEffect, useState } from 'react';
import { getBridge } from './chat-bridge-types';

/** 空数组常量：避免每次渲染都造一个新引用，让下游的 memo 彻底失效 */
const EMPTY: readonly string[] = [];

/** 进程内缓存（渲染层）：provider → 本机读到的模型名 */
let cache: { at: number; data: Record<string, string[]> } | null = null;

/** 与主进程侧同一口径的 TTL */
const TTL_MS = 60_000;

/** 单测用：清掉渲染层缓存（模块级状态，测试之间必须隔离） */
export function resetProviderModelsCacheForTest(): void {
  cache = null;
}

/**
 * 取某通道本机读到的模型名（新→旧由 `model-catalog` 排序，这里只给原始清单）。
 *
 * 永远返回数组（读不到就是空数组）：下游 `modelOptionsFor` 会回落到内置清单。
 */
export function useProviderModels(provider: string): readonly string[] {
  const [map, setMap] = useState<Record<string, string[]>>(() => cache?.data ?? {});
  const [tick, setTick] = useState(0);

  useEffect(() => {
    // SSR / 单测（node 环境）没有 window：直接停在「用内置清单」这个状态
    if (typeof window === 'undefined') return;
    const bridge = getBridge();
    if (!bridge) return;

    if (cache && Date.now() - cache.at < TTL_MS) {
      setMap(cache.data);
      return;
    }

    let cancelled = false;
    void bridge
      .listModels()
      .then((res) => {
        if (cancelled) return;
        const data = res?.providers ?? {};
        cache = { at: Date.now(), data };
        setMap(data);
      })
      // 读清单失败不是错误：菜单退回内置清单，用户照样能选
      .catch(() => setTick((n) => n + 1));
    return () => {
      cancelled = true;
    };
  }, [provider, tick]);

  return map[provider] ?? EMPTY;
}
