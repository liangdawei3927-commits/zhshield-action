/**
 * ProviderRail 的 Dock 放大效果（macOS Dock 同款：越靠近指针放得越大）。
 *
 * ## 为什么直接写 CSS 变量而不是 React state
 *
 * `pointermove` 每帧都会来。走 state 意味着每帧重渲染五个带 SVG 的格子，
 * 且渲染批处理会把「跟手」变成一帧延迟。这里只在元素上设 `--dock-scale`，
 * 由 CSS 完成缩放，React 完全不参与。
 *
 * ## 为什么缓存中心点
 *
 * 每次 move 都读 `offsetTop` 会触发强制重排。`offsetTop` 不受 transform
 * 影响，所以一次测量可以在整段放大过程中复用；只有排序后 DOM 位置变了才需要失效。
 */
import { useCallback, useEffect, useRef } from 'react';
import type { FocusEvent, PointerEvent } from 'react';
import { dockScaleAt } from './dock-magnify';

const DOCK_SELECTOR = '[data-dock-item]';

export function useDockMagnify(itemCount: number) {
  const listRef = useRef<HTMLDivElement>(null);
  const centersRef = useRef<number[]>([]);

  // 排序后 DOM 位置变了，之前测的 dock 中心点已失效；清空让下一次 pointermove 重测。
  // 不清的话鼠标停在原处会对着旧位置放大，看起来像"图放大到别人头上了"。
  useEffect(() => {
    centersRef.current = [];
  }, [itemCount]);

  const items = (list: HTMLElement): HTMLElement[] =>
    Array.from(list.querySelectorAll<HTMLElement>(DOCK_SELECTOR));

  // 只在进入列表 / 换焦点时测一次。offsetTop 不受 transform 影响，
  // 放大过程中缓存不会漂移；列表是 relative，offsetTop 就是内容坐标。
  const measure = useCallback((): number[] => {
    const list = listRef.current;
    if (!list) return [];
    centersRef.current = items(list).map((el) => el.offsetTop + el.offsetHeight / 2);
    return centersRef.current;
  }, []);

  const applyDock = useCallback(
    (y: number, list: HTMLElement | null = listRef.current): void => {
      if (!list) return;
      const centers = centersRef.current.length > 0 ? centersRef.current : measure();
      list.dataset.dockTracking = '1';
      items(list).forEach((el, i) => {
        const distance = Math.abs((centers[i] ?? Number.POSITIVE_INFINITY) - y);
        const scale = dockScaleAt(distance);
        el.style.setProperty('--dock-scale', scale.toFixed(3));
        // 放大的那个盖在邻居之上，别被相邻图标压住
        el.style.zIndex = String(Math.round((scale - 1) * 100));
      });
    },
    [measure],
  );

  const resetDock = useCallback((): void => {
    const list = listRef.current;
    if (!list) return;
    delete list.dataset.dockTracking;
    for (const el of items(list)) {
      el.style.setProperty('--dock-scale', '1');
      el.style.removeProperty('z-index');
    }
  }, []);

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const list = e.currentTarget;
    // 列表自身没有 transform，rect.top 稳定；滚动过就补回 scrollTop
    applyDock(e.clientY - list.getBoundingClientRect().top + list.scrollTop, list);
  };

  // 进入时立刻按当前位置算一次：窗口恢复 / 触屏点入可能只有 enter 没有 move，
  // 只 measure 不 apply 会停在「鼠标压着图标却不放大」的状态。
  const onPointerIn = (e: PointerEvent<HTMLDivElement>): void => {
    measure();
    onPointerMove(e);
  };

  // 键盘 Tab 到某个格子时，用它的中心当「指针位置」，复现同一套放大
  const onFocusIn = (e: FocusEvent<HTMLDivElement>): void => {
    const list = listRef.current;
    const item = (e.target as HTMLElement).closest?.(DOCK_SELECTOR) as HTMLElement | null;
    if (!list || !item || !list.contains(item)) return;
    const centers = measure();
    applyDock(centers[items(list).indexOf(item)] ?? -1, list);
  };

  const onFocusOut = (e: FocusEvent<HTMLDivElement>): void => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) resetDock();
  };

  return { listRef, onPointerMove, onPointerIn, onFocusIn, onFocusOut, resetDock };
}
