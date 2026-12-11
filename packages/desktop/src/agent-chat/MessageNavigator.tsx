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
 *
 * ## 悬停浮出的内容卡片（2026-12-07 用户要求放大、可点）
 *
 * 悬停的那条在左侧浮出「时间 + 正文」卡片。初版是 11px 字号的单行小药丸，
 * 用户反馈「卡片有点小、文字太小」，且「只能点圆点才能跳转，点卡片没反应」
 * —— 卡片当时是 `pointer-events-none`，纯粹是装饰。现在三件事一起改：
 *
 * - **放大**：正文升到 13px、最多三行（`line-clamp-3`），卡片加内边距与圆角；
 * - **整卡可点**：卡片改为内层按钮的子元素 —— 点卡片与点圆点走同一个
 *   `jumpToMessage`，不需要用户先去对准 6px 的点；
 * - **不设间隙**：卡片 `right-full` 紧贴长条，不再留 `mr-2` 的空档。那 8px
 *   空档会让鼠标在「条 → 卡」的半路上离开整列的命中区，hover 当场丢失，
 *   卡片还没碰到就消失了 —— 可点的卡必须和条连成一片。
 *
 * 卡片上还要 `stopPropagation` 掉 `pointermove`：卡片比 12px 的点间距高得多，
 * 指针在卡片里上下挪时，若让事件冒泡到整列，纵坐标会被反算成相邻的第 ±3 条，
 * 卡片当场换人闪走。冻结索引后，卡片在自己身上怎么挪都稳。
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
      {/* 卡片放进按钮里（2026-12-07）：点卡片与点长条是同一次点击 —— 用户
          不需要先对准 6px 的圆点。`relative` 供卡片的 `right-full` 定位到
          按钮左缘（即长条左缘），两者间不留空档，hover 不会在途中丢失。 */}
      <button
        type="button"
        onClick={() => jumpToMessage(anchor.id)}
        /* 键盘 Tab 到这条时也要展开，否则风琴只能用鼠标触发 */
        onFocus={() => onFocusIndex(idx)}
        aria-label={`跳到第 ${anchor.ordinal}/${total} 条发言：${anchor.preview}`}
        aria-current={anchor.isLatest ? 'true' : undefined}
        data-nav-dot={anchor.ordinal}
        data-nav-w={w}
        className="relative pointer-events-auto flex h-4 cursor-pointer items-center justify-end border-none bg-transparent p-0"
      >
        {isHovered && (
          <span
            role="tooltip"
            /* 冻结整列的纵坐标反算：卡片比点间距高得多，不拦冒泡会被算成
               相邻条，卡片在指针停留期间闪换内容（见文件头注释）。 */
            onPointerMove={(e) => e.stopPropagation()}
            className="absolute right-full top-1/2 flex w-max max-w-[340px] -translate-y-1/2 flex-col items-start gap-0.5 rounded-lg border border-brand-200 bg-brand-50 px-3 py-1.5 text-left text-brand-700 shadow-md"
          >
            <span className="text-[11px] tabular-nums opacity-70">{anchor.stamp}</span>
            <span className="line-clamp-3 break-words text-[13px] font-medium leading-relaxed">
              {anchor.preview}
            </span>
          </span>
        )}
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
