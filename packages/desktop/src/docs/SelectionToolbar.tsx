/**
 * 「选中文档正文后浮出的小工具条」——把选中的那几行**位置**复制到剪贴板。
 *
 * ## 为什么是绝对定位、挂在自己的滚动容器里
 *
 * 本仓已经踩过一次：`position: fixed` 的后代若祖先带 `transform`，遮罩只会盖住
 * 那块容器（见 `AttachmentPreview` 与 `ChatPageDialogs` 的注释）。文档正文本身就在
 * `overflow: auto` 的容器里，工具条要贴着选区走，所以定位基准只能是这个容器：
 * 挂 `absolute`，坐标由容器内的 `getBoundingClientRect` 差值算出。
 *
 * ## 为什么监听 `selectionchange` 而不是 `mouseup`
 *
 * 双击选词、三击选段、键盘 Shift+方向键都不会触发 `mouseup`。只挂 `mouseup`
 * 会让键盘用户完全用不上这个功能。`selectionchange` 在文档上触发，覆盖所有
 * 产生选区的路径。
 *
 * ## 拖动过程中的抖动
 *
 * 拖选时 `selectionchange` 会连续触发几十次，每次都 setState 会让工具条在
 * 鼠标旁边闪。所以：
 * 1. 起点与终点都落在同一块内、且还没松手时，不重算（等 `mouseup` 定稿）；
 * 2. 位置只在「区间变了」时才更新 —— 同一区间内移动鼠标不挪动工具条。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { isUsefulSelection, selectionLineSpan, type LineSpan } from './selection-to-range';
import { createRestoreTimer, type RestoreTimer } from '../components/ui/restore-timer';

/** 工具条相对选区的位置（容器坐标系，已做边界夹取） */
interface ToolbarPos {
  top: number;
  left: number;
}

/** 工具条尺寸（用于夹取，避免贴边被裁掉） */
const BAR_HEIGHT = 32;
const BAR_MAX_WIDTH = 220;
/** 选区上方留出的距离：正好压在文字上会遮住刚选的内容 */
const GAP = 8;

/**
 * 计算工具条位置：优先放在选区**上方**，上方不够就放到下方。
 *
 * 放上方而不是下方：用户是从上往下读的，选区下方通常才是他接下来要读的内容；
 * 而且向下拖动选中时鼠标停在选区末端（下方），工具条放下面会正好挡在手边。
 */
function place(rect: DOMRect, host: DOMRect): ToolbarPos {
  const above = rect.top - host.top - BAR_HEIGHT - GAP;
  const below = rect.bottom - host.top + GAP;
  // 上方放得下就放上方；放不下且下方还有空间则放下方
  const top = above >= 4 ? above : Math.min(below, host.height - BAR_HEIGHT - 4);
  const centered = rect.left - host.left + rect.width / 2 - BAR_MAX_WIDTH / 2;
  const left = Math.max(8, Math.min(centered, host.width - BAR_MAX_WIDTH - 8));
  return { top: Math.max(4, top), left };
}

export interface SelectionToolbarProps {
  /** 滚动容器：定位基准，也是 `selectionchange` 的收窄范围 */
  hostRef: React.RefObject<HTMLElement>;
  /** 把「第几行到第几行」交给上层（由它拼成定位串并复制） */
  onCopyLines: (span: LineSpan) => void;
}

/**
 * 这次 `mousedown` 是否落在工具条自己身上。
 *
 * ## 为什么必须排除掉
 *
 * 工具条挂在正文滚动容器**内部**（它要跟着选区走，只能绝对定位在那里），而那个
 * 容器上的 `mousedown` 监听会清空选区状态 —— 那是「开始拖一个新选区」的正确反应。
 * 按钮也在容器里，于是按下去的瞬间就 `setSpan(null)` → 组件返回 null → 按钮在
 * `click` 之前被卸载，表现为**点了完全没反应**（用户 2026-06-16 报的现象）。
 *
 * 顶部「复制路径」在栏头里、不经过这个容器，所以它一直是好的 —— 这个不对称
 * 正是排查线索：能复制说明行号与剪贴板都对，坏的只是「点」这一下。
 *
 * ## 为什么用 ref 判断而不是 `stopPropagation`
 *
 * React 的事件挂在根节点、原生监听挂在容器上。事件冒泡到容器时容器那个监听
 * **已经跑完了**，React 处理器里再 `stopPropagation` 来不及。只能在原生监听
 * 里先看一眼 target 是谁。
 *
 * 收成独立函数而不是内联：参数按「有 `contains` 即可」取，测试里能用普通对象
 * 直接验，不必为了这一行去搭 DOM 环境。
 */
export function isToolbarEvent(
  target: unknown,
  bar: { contains(node: never): boolean } | null,
): boolean {
  if (!bar || !target) return false;
  return bar.contains(target as never);
}

/**
 * 跟踪「当前选区落在正文哪几行」，并算出工具条位置。
 *
 * 从组件里拆出的原因有两个：一是主体已经压到 80 行阈值边缘，二是这段逻辑是
 * 纯粹的事件订阅与坐标计算，与「按钮长什么样」无关 —— 分开放之后，改样式不必
 * 再读一遍拖选防抖的那三个分支。
 */
function useSelectionAnchor(hostRef: React.RefObject<HTMLElement>): {
  span: LineSpan | null;
  pos: ToolbarPos | null;
  barRef: React.RefObject<HTMLDivElement>;
} {
  const [span, setSpan] = useState<LineSpan | null>(null);
  const [pos, setPos] = useState<ToolbarPos | null>(null);
  /** 工具条自身：用来把「点工具条」从「开始拖选」里排除掉 */
  const barRef = useRef<HTMLDivElement>(null);

  const update = useCallback(() => {
    const host = hostRef.current;
    const selection = typeof window === 'undefined' ? null : window.getSelection();
    // 选区必须落在本容器内：别的区域的选中（例如侧栏）不该弹出「复制这几行」
    const range = selection && isUsefulSelection(selection) ? selection.getRangeAt(0) : null;
    if (!host || !selection || !range || !host.contains(range.commonAncestorContainer)) {
      setSpan(null);
      setPos(null);
      return;
    }
    const next = selectionLineSpan(selection);
    if (!next) {
      setSpan(null);
      setPos(null);
      return;
    }
    setSpan(next);
    setPos(place(range.getBoundingClientRect(), host.getBoundingClientRect()));
  }, [hostRef]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    /**
     * 拖动中先不更新位置：`selectionchange` 会在拖选过程中连发，
     * 每次都重算会让工具条在鼠标旁抖动。松手（`mouseup`）时再定稿。
     */
    let dragging = false;
    const onDown = (e: MouseEvent): void => {
      /*
        按在工具条自己身上时不算「开始拖选」。
        工具条是 host 的子节点，不拦的话这次 `mousedown` 会冒泡上来把 span 清成
        null → 组件返回 null → 按钮在 `click` 之前就被卸载，表现为「点了没反应」。
        顶部的「复制路径」在栏头里、不经过 host，所以它一直能用，只有这里坏。
      */
      if (isToolbarEvent(e.target, barRef.current)) return;
      dragging = true;
      setSpan(null);
      setPos(null);
    };
    const onUp = (): void => {
      dragging = false;
      update();
    };
    const onSelectionChange = (): void => {
      if (!dragging) update();
    };

    document.addEventListener('selectionchange', onSelectionChange);
    host.addEventListener('mousedown', onDown);
    // 松手可能发生在容器外（拖到页面其他位置再松开），所以挂 document
    document.addEventListener('mouseup', onUp);
    // 键盘选择路径（Shift + 方向键）没有 mouseup，靠 keyup 定稿
    document.addEventListener('keyup', update);
    // 滚动后选区的位置变了：不重算的话工具条会停在旧坐标上，指着一片空白
    host.addEventListener('scroll', update, { passive: true });

    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      host.removeEventListener('mousedown', onDown);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('keyup', update);
      host.removeEventListener('scroll', update);
    };
  }, [hostRef, update]);

  return { span, pos, barRef };
}

/**
 * 选区工具条。
 *
 * 只在「选区落在正文块内」时出现 —— 判据是最近的带行号祖先（`selectionLineSpan`）。
 * 选到栏头按钮文字、标签名之类的地方不弹，那些不是文档内容。
 */
export function SelectionToolbar({ hostRef, onCopyLines }: SelectionToolbarProps): React.ReactNode {
  const t = useT();
  const { span, pos, barRef } = useSelectionAnchor(hostRef);
  /**
   * 刚复制过的区间：用来把按钮临时切成「已复制」。
   *
   * 点完按钮后剪贴板变了，但界面上没有任何变化 —— 不给回执的话用户会怀疑
   * 到底有没有复制成功，然后反复点。
   */
  const [copied, setCopied] = useState<string | null>(null);
  /**
   * 「已复制」1.5 秒后自己消失。
   *
   * 连点要去重（否则第一个定时器会提前抹掉第二次提示）、卸载要清
   * （否则关掉面板后还会对已卸载组件写 state），两条都在
   * `createRestoreTimer` 里，见那里的注释。
   */
  const restoreRef = useRef<RestoreTimer | null>(null);
  if (restoreRef.current === null) {
    restoreRef.current = createRestoreTimer(() => setCopied(null), 1500);
  }
  useEffect(() => () => restoreRef.current?.dispose(), []);

  if (!span || !pos) return null;

  const key = `${span.start}-${span.end}`;
  return (
    <div
      ref={barRef}
      className="absolute z-20 flex items-center gap-1.5 px-2 h-8 rounded-md border border-zh-line bg-zh-card shadow-lg"
      style={{ top: pos.top, left: pos.left, maxWidth: BAR_MAX_WIDTH }}
      // 工具条自己不该参与选区：点它的时候浏览器会先清掉选区，
      // 于是「点了但没反应」（onMouseDown 阻止默认，保住选区）
      onMouseDown={(e) => e.preventDefault()}
    >
      <span className="text-[12px] text-zh-ink-2 whitespace-nowrap">
        {span.start === span.end ? `第 ${span.start} 行` : `第 ${span.start}–${span.end} 行`}
      </span>
      <button
        onClick={() => {
          onCopyLines(span);
          setCopied(key);
          restoreRef.current?.schedule();
        }}
        className="text-[12px] px-2 h-6 rounded border border-zh-line bg-zh-bg text-zh-ink cursor-pointer hover:bg-zh-card transition-colors whitespace-nowrap"
        title={t('docs.copySelectionHint')}
      >
        {copied === key ? t('docs.copied') : t('docs.copySelection')}
      </button>
    </div>
  );
}
