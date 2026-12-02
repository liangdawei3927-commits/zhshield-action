/**
 * 参谋标识与头像（常驻角色专用，不属于任何厂商）。
 *
 * 图形数据与语义见 `staff-mark.ts`。这里只负责尺寸、`currentColor` 与容器。
 *
 * ## 为什么 2026-12-02 从「裸线稿」改成「实心方块 + 白线」
 *
 * 第一版让它直接画在行背景上、用 `rgb(var(--zh-brand))` 着色，理由是「七家是
 * 实心色块、参谋是一根线，语法不同类，不必读色」。这个判断只对了一半：
 *
 * - 形状确实分得开，「语法不同类」是对的；
 * - 但**它依赖父级背景**，而侧栏选中态就是 `bg-brand-600`，浅色主题下与
 *   `--zh-brand` 同为 `14 140 127`。选中参谋那一行，标识直接消失。
 *
 * 七家厂商不会有这个问题 —— 它们自带底色，不依赖父级。这才是根因：参谋缺的是
 * 容器，不是缺一个更好看的颜色。所以补上容器，图形改白，与七家的语法统一
 * （实心底 + 负形），身份仍是「一根有缺口的线 + 一个点」。
 *
 * 底色取值与对比度实测见 `staff-mark.ts` 的 `STAFF_INK`。
 */
import { STAFF_INK, STAFF_MARK, STAFF_ON_INK } from './staff-mark';

/**
 * 图形占容器的比例。
 *
 * 厂商徽标内部图形是 0.66（`ProviderLogo.tsx` › `ProviderBadge`），参谋用 0.8
 * 是刻意放大：线稿比实心图形「轻」，同样包围盒下视觉重量只有一半左右。实测
 * 32px 的环外径约 25px，仍小于厂商 26px 的实心图形，所以并不会抢眼。
 */
const MARK_RATIO = 0.8;

/**
 * 纯图形：环 + 点（小尺寸自动去点）。
 *
 * 填色一律走 `currentColor`，由外层 `color` 决定，这样同一个组件在
 * 侧栏、成员条、气泡三处不必各备一份颜色。
 */
export function StaffMark({ size = 24 }: { size?: number }): JSX.Element {
  // 两个判定必须分开：加粗是抗锯齿需要，画点是语义需要。
  // 共用一个阈值时，「刚好画得出点」的 14.4px 档会拿到常规线宽（屏幕上 1.68px），
  // 点看得见、环却是虚的 —— 2026-12-02 首次容器化时踩过。
  const thick = size < STAFF_MARK.compactMaxSize;
  const withDot = size >= STAFF_MARK.dotMinSize;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      data-staff-mark=""
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={STAFF_MARK.ring}
        stroke="currentColor"
        strokeWidth={thick ? STAFF_MARK.strokeCompact : STAFF_MARK.stroke}
        strokeLinecap="round"
      />
      {withDot && (
        <circle
          cx={STAFF_MARK.dot.cx}
          cy={STAFF_MARK.dot.cy}
          r={STAFF_MARK.dot.r}
          fill="currentColor"
        />
      )}
    </svg>
  );
}

/**
 * 带容器的参谋头像：群行 40px、成员条 18px、气泡 16px 共用。
 *
 * 容器是「实心方块 + 圆角」，尺寸与 `ProviderBadge` 对齐（后者用 `rounded-md`，
 * 群行的单家厂商用 `rounded-lg`），所以参谋在任何一个位置都和身边的厂商头像
 * 同一种语法，只是图形是线稿。
 *
 * `title` 不是装饰：图形只能表达「一个开口的圆里有个点」，这层双关必须由
 * 文字交代，否则用户读不到「点 = 点子」。将来若有「逾期未回填」的状态提示，
 * 改这里的 `color`（换成琥珀），不要往图形里加元素 —— 那个位子属于身份。
 */
export function StaffAvatar({ size = 40 }: { size?: number }): JSX.Element {
  return (
    <span
      className={`shrink-0 inline-flex items-center justify-center ${
        size >= 32 ? 'rounded-lg' : 'rounded-md'
      }`}
      style={{ width: size, height: size, background: STAFF_INK, color: STAFF_ON_INK }}
      title="参谋：环是我的档案，点是我的点子"
      aria-label="参谋"
    >
      <StaffMark size={Math.round(size * MARK_RATIO)} />
    </span>
  );
}
