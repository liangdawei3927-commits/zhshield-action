/**
 * 右侧「我发过的每一条」导航栏（2026-11-25 晚）。
 *
 * 用户看着 WorkBuddy 的聊天页说：「在页面的最右侧有一竖排横杠，鼠标悬浮到上面
 * 是我每次发送的聊天信息内容，总共发了多少次，那一次说了什么都有记录，
 * 想查直接点击……给智汇码盾也加一个，但是要圆点不要横杠」。
 *
 * ## 为什么是「圆点 + 百分比布点」
 *
 * 横杠在视觉上像「滚动条刻度」，圆点更像「站点/书签」—— 这里要的是后者：
 * 每一个点是一次可以跳回去的提问。竖杠在 3 条消息时几乎看不见，
 * 圆点在任何条数下都是一个明确的靶点。
 *
 * ## 为什么浮在滚动区外面
 *
 * 导航栏是滚动区（`overflow-auto`）的**兄弟节点**，不是它的子节点。放进滚动区里
 * 会跟着内容一起滚，还会被 `overflow` 裁掉一半的 tooltip。现在它固定在消息区右侧，
 * tooltip 往左铺开时也不受裁剪。
 *
 * ## tooltip 为什么用 CSS hover 而不是 state
 *
 * 只有一个悬停项、内容随点而变，用 `group-hover` 就够了。引入 state 反而要处理
 * 「移出后延迟消失」这类抖动，而纯 CSS 是浏览器原生判定，没有延迟也没有闪烁。
 */
import type { ChatMessage } from './chat-core';
import { NAV_MIN_DOTS, jumpToMessage, navAnchors, topExpr, type NavAnchor } from './message-nav-logic';

/** 悬浮卡的垂直对齐类（见 `tooltipAlign` 的注释） */
const TOOLTIP_POS = {
  top: 'top-0',
  center: 'top-1/2 -translate-y-1/2',
  bottom: 'bottom-0',
} as const;

/** 悬浮卡：往左铺开，显示第几条 + 时间 + 正文前 90 字 */
function NavTooltip({
  anchor,
  total,
}: {
  anchor: NavAnchor;
  total: number;
}) {
  return (
    <span
      className={`pointer-events-none absolute right-full z-20 mr-1 hidden w-[260px] rounded-lg border border-zh-line bg-zh-card p-2.5 shadow-lg group-hover:block ${TOOLTIP_POS[anchor.align]}`}
      role="tooltip"
    >
      <span className="flex items-center gap-1.5 text-[11px]">
        <span className="font-semibold text-brand-700">
          第 {anchor.ordinal}/{total} 条
        </span>
        <span className="text-zh-muted">{anchor.stamp}</span>
      </span>
      <span className="mt-1 block break-words text-[12px] leading-snug text-zh-ink line-clamp-3">
        {anchor.preview}
      </span>
    </span>
  );
}

/** 靶点：16px 的可点区，里面 6px 圆点（6px 直接当按钮太小，点不中） */
function NavDot({ anchor, total }: { anchor: NavAnchor; total: number }) {
  return (
    <button
      type="button"
      onClick={() => jumpToMessage(anchor.id)}
      aria-label={`跳到第 ${anchor.ordinal}/${total} 条发言：${anchor.preview}`}
      data-nav-dot={anchor.ordinal}
      className="pointer-events-auto flex h-4 w-4 cursor-pointer items-center justify-center border-none bg-transparent p-0"
    >
      {/* 用 brand 这个单值而不是 600 档：深色主题里 600 是深青（10 118 106），
          40% 叠在深底上几乎看不出有圆点；单值在两侧分别是中青与亮青 */}
      <span className="block h-1.5 w-1.5 rounded-full bg-brand/40 transition-all duration-150 group-hover:h-2 group-hover:w-2 group-hover:bg-brand" />
    </button>
  );
}

/** 单条导航项：竖直位置上按中线偏移，内部含悬浮卡与靶点 */
function NavItem({ anchor, total }: { anchor: NavAnchor; total: number }) {
  return (
    /* 竖直中线为轴：`calc(50% + Npx)` 是「距中线的像素偏移」，
       所以条数少时是一小簇、条数多时往外摊但仍有 480px 上限 ——
       不会再像百分比方案那样 3 条就撒到整栏上下两端 */
    <span
      className="group absolute right-0 top-0 flex -translate-y-1/2 justify-end"
      style={{ top: topExpr(anchor.offset) }}
    >
      <NavTooltip anchor={anchor} total={total} />
      <NavDot anchor={anchor} total={total} />
    </span>
  );
}

export function MessageNavigator({ messages }: { messages: readonly ChatMessage[] }) {
  const anchors = navAnchors(messages);
  // 一条用户发言时导航没有意义（「跳过去」和「本来就在那儿」是同一个结果）
  if (anchors.length < NAV_MIN_DOTS) return null;

  return (
    <div
      role="navigation"
      aria-label="发言导航"
      /* 2026-11-25 晚：与滚动条换了位置 —— 滚动条独占最右缘，导航退到它左边。
         所以这里不再自己占 flex 位（`shrink-0 mr-0.5`），改由父级绝对定位到
         右侧内侧；`pointer-events-none` 让这 16px 宽的透明列不挡住消息区的
         文字选择，可点区交给下面每个按钮自己开。 */
      className="relative h-full w-4 pointer-events-none"
    >
      <div className="relative h-full">
        {anchors.map((a) => (
          <NavItem key={a.id} anchor={a} total={anchors.length} />
        ))}
      </div>
    </div>
  );
}
