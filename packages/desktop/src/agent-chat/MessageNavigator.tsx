/**
 * 右侧「我发过的每一条」导航栏 —— 照 Cursor 的 conversation-minimap 实现。
 *
 * ## 规格来自逆向，不是猜的
 *
 * 用户两次说「风琴样式还是没有」，并明确要求先查 Cursor 怎么实现。于是从本机
 * `/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/` 的产物
 * （`workbench.glass.main.js` + `workbench.glass.main.css`）里逆出
 * `conversation-minimap`，拿到两条决定性的规则：
 *
 * ```css
 * /* 每条记录自己离「鼠标那条」有多远 *\/
 * .glass-1es2f65{--minimap-distance:abs(var(--minimap-index) - var(--minimap-hover-index,-1000))}
 *
 * /* 宽度按距离分段叠加 *\/
 * .glass-1vnnqqr{width:calc(6px
 *   + 6px*clamp(0, 1 - var(--minimap-distance), 1)
 *   + 4px*clamp(0, 2 - var(--minimap-distance), 1)
 *   + 2px*clamp(0, 3 - var(--minimap-distance), 1)
 *   + 2px*clamp(0, 4 - var(--minimap-distance), 1))}
 * ```
 *
 * 展开成阶梯：距离 0→20px、1→14px、2→10px、3→8px、≥4→6px。
 * 也就是**鼠标那条最长，上下邻居按距离递减** —— 从光标处向两侧张开的扇形。
 *
 * Cursor 的悬停索引存在**整列容器**的 CSS 变量 `--minimap-hover-index` 上
 * （`P$n(rail, index)`），每条自己用 `abs(index - hover)` 算宽度。这个「状态在
 * 列上、不在条上」的结构很关键，见下面第二条。
 *
 * ## 前两版错在哪
 *
 * - 第一版：一次只展开一条 → 仍要逐条去试，「不用一个个翻着找」没做到
 * - 第二版：整列摊成一叠 240px 卡片 → 遮住正文，且没有扇形
 *
 * ## 为什么悬停判定挂在整列，而不是每个点自己身上
 *
 * 这不只是「学 Cursor」。点的可点区 16px 高、间距只有 `navStep`（默认 12px），
 * 相邻可点区会**重叠 4px** —— 鼠标落进重叠带时，最终触发哪个由 DOM 顺序决定，
 * 于是出现「指着第 3 条却亮了第 4 条」。改成在整列上听 `pointermove`、用纵坐标
 * 反算索引，判定就永远唯一，而且顺带实现了用户要的「上下滑动」：
 * 鼠标在列里上下移动，扇形跟着走，不用精确对准某一条。
 *
 * ## 颜色
 *
 * 保持用户要求的「原来的绿色」：静止 `bg-brand/40`，悬停及近邻、以及最后一条
 * 用实心 `bg-brand`。深色主题下 brand 自动变亮青，对比度更高，故直接用单值。
 */
import { useRef, useState } from 'react';
import type { ChatMessage } from './chat-core';
import {
  BAR_H,
  NAV_MIN_DOTS,
  accordionWidth,
  indexAtY,
  jumpToMessage,
  navAnchors,
  topExpr,
  type NavAnchor,
} from './message-nav-logic';

/**
 * 一条：平时是 6px 圆点，鼠标停在附近时按距离阶梯展开成小长条。
 *
 * `shrink-0` 与 Cursor 一致 —— 少了它，flex 会把刚算好的宽度挤回去，阶梯就没了。
 * 悬停的那条额外在左侧浮出「时间 + 正文」小标签，对应 Cursor 截图里那排小药丸。
 * 只给悬停那条，否则 40 条发言会同时糊满屏幕。
 */
function NavBar({
  anchor,
  total,
  hoverIndex,
  onFocusIndex,
}: {
  anchor: NavAnchor;
  total: number;
  hoverIndex: number | undefined;
  onFocusIndex: (i: number) => void;
}) {
  const idx = anchor.ordinal - 1;
  const w = accordionWidth(idx, hoverIndex);
  const isHovered = hoverIndex === idx;
  const near = hoverIndex !== undefined && Math.abs(idx - hoverIndex) <= 2;
  const active = near || anchor.isLatest;
  return (
    <span
      className="absolute right-0 top-0 flex -translate-y-1/2 items-center justify-end"
      style={{ top: topExpr(anchor.offset) }}
    >
      {isHovered && (
        <span
          role="tooltip"
          className="pointer-events-none absolute right-full mr-2 flex max-w-[240px] items-baseline gap-1.5 whitespace-nowrap rounded-full border border-brand-200 bg-brand-50 px-2 py-0.5 text-brand-700 shadow-sm"
        >
          <span className="shrink-0 text-[10px] tabular-nums opacity-70">{anchor.stamp}</span>
          <span className="truncate text-[11px] font-medium">{anchor.preview}</span>
        </span>
      )}
      <button
        type="button"
        onClick={() => jumpToMessage(anchor.id)}
        /* 键盘 Tab 到这条时也要展开，否则风琴只能用鼠标触发 */
        onFocus={() => onFocusIndex(idx)}
        aria-label={`跳到第 ${anchor.ordinal}/${total} 条发言：${anchor.preview}`}
        aria-current={anchor.isLatest ? 'true' : undefined}
        data-nav-dot={anchor.ordinal}
        data-nav-w={w}
        className="pointer-events-auto flex h-4 cursor-pointer items-center justify-end border-none bg-transparent p-0"
      >
        <span
          aria-hidden="true"
          data-nav-shape={anchor.isLatest ? 'latest' : 'past'}
          style={{ width: w, height: BAR_H }}
          className={`block shrink-0 rounded-full transition-all duration-150 ease-out ${
            active ? 'bg-brand' : 'bg-brand/40'
          }`}
        />
      </button>
    </span>
  );
}

export function MessageNavigator({ messages }: { messages: readonly ChatMessage[] }) {
  const [hover, setHover] = useState<number | undefined>(undefined);
  const colRef = useRef<HTMLDivElement | null>(null);
  const anchors = navAnchors(messages);
  const count = anchors.length;
  // 一条用户发言时导航没有意义（「跳过去」和「本来就在那儿」是同一个结果）
  if (count < NAV_MIN_DOTS) return null;

  /**
   * 纵坐标 → 索引。换算本体在 `message-nav-logic.ts` 的 `indexAtY` 里（有单测
   * 锁奇偶条数）。这里只负责取整列的视口矩形 —— 千万别再在这内联一套换算：
   * 曾内联过一版，把 `Math.round(rel/step) + (count-1)/2` 写反（偶数条得到 4.5
   * + 整数 = 非整数索引），风琴在偶数条消息时完全失灵。
   */
  const onPointerMove = (clientY: number) => {
    const el = colRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setHover(indexAtY({ clientY, rectTop: rect.top, rectH: rect.height, count }));
  };

  return (
    <div
      role="navigation"
      aria-label="发言导航"
      ref={colRef}
      /* `pointer-events-auto`：这一列要能收到 pointermove 才能「上下滑动」。
         只有 16px 宽、贴在消息区右缘，不影响正文选择。 */
      onPointerMove={(e) => onPointerMove(e.clientY)}
      onPointerLeave={() => setHover(undefined)}
      onBlur={() => setHover(undefined)}
      className="relative h-full w-4 pointer-events-auto"
    >
      {anchors.map((a) => (
        <NavBar
          key={a.id}
          anchor={a}
          total={count}
          hoverIndex={hover}
          onFocusIndex={setHover}
        />
      ))}
    </div>
  );
}
