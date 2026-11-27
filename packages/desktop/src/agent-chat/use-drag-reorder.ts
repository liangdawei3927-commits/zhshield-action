/**
 * ProviderRail 的拖拽换序。
 *
 * 语义：落点是「某一家」，被拖的那家插到它前面 —— 与 `reorderProvider`
 * 的实现同源，这里只负责把 DOM 拖放事件翻译成 id。
 *
 * 抽成 hook 的原因：组件里已经有 Dock 放大的 5 个 DOM 事件处理器，
 * 再叠 4 个拖拽处理器会让组件体越过行数门禁，且两类逻辑互不相干。
 */
import { useRef, useState } from 'react';
import type { DragEvent } from 'react';

export interface DragReorderOptions {
  /** 真正执行换序：把 from 插到 to 之前 */
  reorder: (from: string, to: string) => void;
  /** 拖拽开始/结束时收起 Dock 放大（拖动中图标在移位，叠加缩放会看成「拖不动」） */
  onDragStart?: () => void;
}

export function useDragReorder({ reorder, onDragStart }: DragReorderOptions) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const draggingRef = useRef(false);

  const setDragging = (v: boolean): void => {
    draggingRef.current = v;
    if (v) onDragStart?.();
  };

  const clearDrag = (): void => {
    setDragging(false);
    setDragId(null);
    setOverId(null);
  };

  const onCellDragStart = (e: DragEvent<HTMLButtonElement>, id: string): void => {
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'move';
    setDragging(true);
    setDragId(id);
  };

  const onCellDragOver = (e: DragEvent<HTMLButtonElement>, id: string): void => {
    // 不 preventDefault 的话 Chromium 不会派发 drop，拖过去松手没反应
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragId !== null && dragId !== id) setOverId(id);
  };

  const onCellDragLeave = (id: string): void => {
    if (overId === id) setOverId(null);
  };

  const onCellDrop = (e: DragEvent<HTMLButtonElement>, id: string): void => {
    e.preventDefault();
    const from = dragId ?? e.dataTransfer.getData('text/plain');
    if (from && from !== id) reorder(from, id);
    clearDrag();
  };

  return {
    dragId,
    overId,
    draggingRef,
    clearDrag,
    onCellDragStart,
    onCellDragOver,
    onCellDragLeave,
    onCellDrop,
  };
}
