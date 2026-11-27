/**
 * Agent 竖栏的 macOS Dock 式放大：一条纯几何曲线 + 三个可调常量。
 *
 * ## 为什么不是 `:hover { transform: scale(1.4) }`
 *
 * Dock 的识别点不是「悬停的那个变大」，而是**尺寸按到指针的距离连续衰减**：
 * 指针在两格之间移动时，两边一起渐变，没有台阶。所以这里算的是距离而非
 * 「是不是 hover」，调用方每个 pointermove 重算一次，不依赖 hover 状态机。
 *
 * ## 峰值为什么是 1.42
 *
 * 图标 34px、格子 64px 且列表是 `overflow-y-auto`（横向会被一起裁）。
 * 34 × 1.42 = 48.3px 居中放大后左右各溢出 7.1px，仍在格子内 —— 不会切边、不挤压
 * 下方 12px 文字标签。macOS 默认 magnification 接近 2x，在 72px 竖栏里做不到，
 * 硬套会把文字和角标裁掉。这个上限由 `agent-dock-magnify.test.tsx` 锁住。
 *
 * ## 衰减半径为什么是 128px
 *
 * 格子高 62px + gap 2px = 中心间距 64px。半径取两个中心距，正中心 scale 最大、
 * 相邻那格正好在中点（约 1.21x）、隔一格回到 1 —— 就是 Dock 那种「一带一」的范围。
 */
export const DOCK_ICON_PX = 34;
export const DOCK_CELL_PX = 64;
export const DOCK_MAX_SCALE = 1.42;
export const DOCK_FALLOFF_PX = 128;

/**
 * distance = 指针 Y 与图标中心的绝对距离（px）。
 * smoothstep 让中心平缓、边缘一阶导为 0 地收回 1，不会出现断点或突变。
 * 非有限值（NaN / Infinity）、负距离一律按「最保守」处理，绝不放大。
 */
export function dockScaleAt(distance: number): number {
  if (!Number.isFinite(distance) || distance >= DOCK_FALLOFF_PX) return 1;
  const t = 1 - Math.max(0, Math.abs(distance)) / DOCK_FALLOFF_PX;
  const smooth = t * t * (3 - 2 * t);
  return 1 + (DOCK_MAX_SCALE - 1) * smooth;
}
