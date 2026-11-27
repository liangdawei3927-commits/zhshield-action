/**
 * 共享「侧边栏厂商顺序」的 Context。
 *
 * ## 为什么是 Context 而不是层层传 props
 *
 * 顺序有两个相距很远的消费者：一级侧边栏（`ProviderRail`）与页面级弹窗
 * （`GroupEditorDialog`，挂在 `ChatPageDialogs`）。要走 props 就得穿过
 * `chat-page-core` 的 vm —— 那是「当前群聊会话」的状态，把 UI 偏好塞进去会
 * 让 vm 同时承担两种生命周期（会话切换 vs 应用级偏好）。Context 挂在 ChatPage
 * 根节点，两者各取所需，谁都不用知道对方存在。
 *
 * ## 为什么没有 Provider 时仍能渲染
 *
 * 大量既有测试直接 SSR 单个 `ProviderRail` / `GroupEditorDialog`，不包 Provider。
 * hook 回落到目录默认序 + 空操作，这些测试无需改动；生产里 ChatPage 恒包 Provider。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_PROVIDER_ORDER,
  loadProviderOrder,
  normalizeProviderOrder,
  orderedProviders,
  reorderProvider,
  sameProviderOrder,
  saveProviderOrder,
} from './provider-order';
import { PROVIDER_CATALOG, type ProviderCatalogEntry } from './provider-catalog';

export interface ProviderOrderValue {
  /** 当前 id 顺序 */
  order: string[];
  /** 按当前顺序排好的目录条目（侧边栏与建群列表共用） */
  providers: ProviderCatalogEntry[];
  /** 拖拽换序：把 fromId 移到 toId 的位置；同序 / 无效 id 不写盘 */
  reorder: (fromId: string, toId: string) => void;
}

const FALLBACK: ProviderOrderValue = {
  order: [...DEFAULT_PROVIDER_ORDER],
  providers: [...PROVIDER_CATALOG],
  reorder: () => {},
};

const ProviderOrderContext = createContext<ProviderOrderValue | null>(null);

export function ProviderOrderProvider({
  children,
  initialOrder,
}: {
  children: ReactNode;
  /** 仅供测试注入顺序；生产不传，从 localStorage 读 */
  initialOrder?: readonly string[];
}) {
  const [order, setOrder] = useState<string[]>(() =>
    initialOrder === undefined ? loadProviderOrder() : normalizeProviderOrder(initialOrder),
  );

  // 顺序是应用级偏好，不是会话状态：每次变化都写盘，重启后仍在。
  // 首次挂载会把读到的顺序原样写回（幂等），省掉「什么时候该写」的分支判断。
  useEffect(() => {
    saveProviderOrder(order);
  }, [order]);

  const reorder = useCallback((fromId: string, toId: string) => {
    setOrder((prev) => {
      const next = reorderProvider(prev, fromId, toId);
      return sameProviderOrder(prev, next) ? prev : next;
    });
  }, []);

  const value = useMemo<ProviderOrderValue>(
    () => ({ order, providers: orderedProviders(order), reorder }),
    [order, reorder],
  );

  return <ProviderOrderContext.Provider value={value}>{children}</ProviderOrderContext.Provider>;
}

export function useProviderOrder(): ProviderOrderValue {
  return useContext(ProviderOrderContext) ?? FALLBACK;
}
