import type { ReactNode } from 'react';

/**
 * 盾牌墨迹在 24×24 视框里**本身就不垂直居中**：顶边起笔 y=2、尖底 y=23.5，
 * 墨迹包围盒中心 12.75 ≠ 盒中心 12。所以 `align-items: center` 只对齐了盒子，
 * 墨迹相对同排文字是偏的。
 *
 * ⚠️ 这里的方向**必须靠真实应用的实拍来定**，不能靠几何推算：
 * 第一版按「墨迹偏下」推算成上移，结果在真机上是反的 —— 肉眼更歪。
 * 原因是文字那一侧的墨迹中心由字体决定（Tailwind 的 `font-sans` 落到
 * `ui-sans-serif`/SF，不是 Hand 写死的中文字体），字体墨迹在行盒里并不居中，
 * 两者叠加后净偏差是「LOGO 偏上」。
 *
 * 实测方法：启动打包后的真实 Electron 应用，`Emulation.setDeviceMetricsOverride`
 * 设 dpr=4 让文字按 4× 重新栅格化，然后逐值扫描 LOGO 位移、按覆盖度加权算重心。
 * 文字重心恒定 20.82，LOGO 未位移时 20.41（偏高 0.41px）：
 *
 *   dy = -0.50 → 19.91（偏高 0.90，第一版就是这个错误方向）
 *   dy = +0.35 → 20.72（偏高 0.09）
 *   dy = +0.45 → 20.80（偏高 0.02）  ← 采用
 *   dy = +0.50 → 20.91（偏低 0.10）
 *
 * 0.45/18 按尺寸等比缩放：侧边栏 18px 与品牌栏同为 18px 处处对齐，大尺寸也不会过冲。
 */
const INK_DROP_PER_PX = 0.45 / 18;

// 盾牌Logo：白色线条盾牌 + 代码箭头 <-（品牌唯一 LOGO）
export function ShieldLogo({
  size = 24,
  textAligned = false,
}: {
  size?: number;
  /**
   * 与文字并排成「LOGO + 名称」时的光学对齐补偿（见 `INK_DROP_PER_PX`）。
   * 独立/大尺寸展示（欢迎页、屏保）不需要，保持几何居中。
   */
  textAligned?: boolean;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      style={textAligned ? { transform: `translateY(${(size * INK_DROP_PER_PX).toFixed(2)}px)` } : undefined}
    >
      {/* 盾牌外框 */}
      <path
        d="M12 2L3 6.5V12C3 17.25 6.84 22.09 12 23.5C17.16 22.09 21 17.25 21 12V6.5L12 2Z"
        stroke="white"
        strokeWidth="1.5"
        strokeLinejoin="round"
        fill="none"
      />
      {/* <_ 终端提示符符号（`<` + 底部横线，与<底边齐平） */}
      {/* < 符号 */}
      <path
        d="M8 10L5.5 12.5L8 15"
        stroke="white"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* - 符号（与<底边齐平，增加间距） */}
      <line
        x1="12"
        y1="15"
        x2="17"
        y2="15"
        stroke="white"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 分类图标内容（24×24，极简 stroke 风格，功能语义清晰） */
const NAV_ICON_CONTENT: Record<string, ReactNode> = {
  // 项目体检：扫描文档
  inspect: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M3 12h18" />
      <path d="M6 16h5" />
      <circle cx="17" cy="16" r="1.5" />
    </>
  ),
  // 门禁检查：挂锁
  guard: (
    <>
      <rect x="6" y="11" width="12" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 018 0v3" />
      <circle cx="12" cy="16" r="1.5" />
    </>
  ),
  // 哨兵监控：雷达
  sentinel: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <path d="M12 4v3" />
      <path d="M12 17v3" />
      <path d="M4 12h3" />
      <path d="M17 12h3" />
    </>
  ),
  // 安全扫描：盾牌
  security: (
    <>
      <path d="M12 2L4 6v5.5c0 4.5 3.5 8.5 8 10.5 4.5-2 8-6 8-10.5V6l-8-4z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  // 依赖管家：依赖图谱（节点 + 边）
  deps: (
    <>
      <circle cx="12" cy="5" r="2" />
      <circle cx="5" cy="18" r="2" />
      <circle cx="19" cy="18" r="2" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 7v3M10 12H7M14 12h3M7 16.5l1.5-1.5M17 16.5l-1.5-1.5" />
    </>
  ),
  // 垃圾清理：垃圾桶
  garbage: (
    <>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2" />
      <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
  // 性能优化：闪电
  performance: (
    <>
      <path d="M13 2L4 14h8l-1 8 9-12h-8l1-8z" />
    </>
  ),
  // 技术债仪表盘：债务仪表
  techdebt: (
    <>
      <path d="M4 19A8 8 0 0 1 20 19" />
      <path d="M12 13V8" />
      <circle cx="12" cy="6" r="1.5" />
      <path d="M4 19h16" />
    </>
  ),
  // 密钥全生命周期：钥匙
  secrets: (
    <>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M11 12L21 2" />
      <path d="M15.5 7.5l3 3L22 7l-3-3" />
    </>
  ),
  // 代码重构：与底部功能地图同款
  refactor: (
    <>
      <path d="M4 12l4-4-4-4" />
      <path d="M20 12l-4 4 4 4" />
      <path d="M14 4h-2a5 5 0 00-5 5v2" />
      <path d="M10 20h2a5 5 0 005-5v-2" />
    </>
  ),
  // 备份中心：历史快照（时钟 + 回滚箭头，对应本地快照与恢复能力）
  backup: (
    <>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 00-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 4" />
    </>
  ),
  // 打开备份文件夹：文件夹
  folder: (
    <>
      <path d="M3 6a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V6z" />
    </>
  ),
  // 报告中心：文档
  reports: (
    <>
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8M8 17h5" />
    </>
  ),
  // 规则进化：上升箭头/进化
  evolve: (
    <>
      <path d="M12 20V4" />
      <path d="M5 11l7-7 7 7" />
      <path d="M6 16h12" />
    </>
  ),
  // 项目画像：指纹/识别
  profile: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
    </>
  ),
};

/**
 * 分类图标（24×24，极简 stroke 风格）—— 顶部导航栏与分类页标题的**唯一图标来源**。
 *
 * 2026-10-25：此前分类详情页各自内联一份 path（体检页是放大镜、门禁页是盾牌+闪电、
 * 重构页是扳手、备份页是软盘），与导航栏同一分类的图形对不上 —— 名字一致、图标两套。
 * 现规定：任何展示「某分类」的地方一律 `<NavIcon id={navId}>`，禁止再写第二份图形。
 */
export function NavIcon({
  id,
  size = 24,
  strokeWidth = 1.7,
}: {
  id: string;
  size?: number;
  /** 大尺寸场景（分类页标题 32px）用 2 才与 PageGlyph 原观感一致 */
  strokeWidth?: number;
}) {
  const content = NAV_ICON_CONTENT[id];
  if (!content) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-nav-icon={id}
    >
      {content}
    </svg>
  );
}

/** 该分类是否有图标（供 parity 测试锁「导航项 ↔ 图标」一一对应，避免漏画成空白块） */
export function hasNavIcon(id: string): boolean {
  return Boolean(NAV_ICON_CONTENT[id]);
}

/** 功能卡图标外壳：18×18、currentColor、1.8 描边；仅收敛外壳，图形路径由 children 传入 */
export function FeatureIcon({ children }: { children: ReactNode }) {
  return <FrameSvg size={18} strokeWidth={1.8}>{children}</FrameSvg>;
}

/**
 * 手绘图标的通用外壳（`viewBox 24`、currentColor、圆角线帽）。
 *
 * 项目里 13px / 18px 两档图标原本各写一份 `<svg>` 属性块 —— 属性逐字相同，
 * 只是尺寸与描边宽度不同。收成一处后，改圆角或线帽不会再漏改其中一档。
 */
export function FrameSvg({
  size,
  strokeWidth,
  children,
}: {
  size: number;
  strokeWidth: number;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** 密钥/安全空态的锁孔图标：FeatureIcon 外壳 + 共用锁孔路径（secrets 与 security 空态曾各写一份） */
export function LockKeyIcon() {
  return (
    <FeatureIcon>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M11 12L21 2" />
      <path d="M15.5 7.5l3 3L22 7l-3-3" />
    </FeatureIcon>
  );
}

/** 结果卡分区标题图标外壳：14×14、currentColor、2 描边（与功能卡 1.8 描边规格不同，故独立导出） */
export function SectionIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** 侧栏设置分区标题图标外壳：12×12、currentColor、2 描边（尺寸小于 SectionIcon 14×14，故独立导出） */
export function MiniSectionIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** 分类插图内的小图标外壳：24×24、zh-brand 描边 1.8 */
export function BrandMarkIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="rgb(var(--zh-brand))"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** 分层图形标（备份配置 / 重构异味 / 演进图谱 / 哨兵范围 共用同一组路径） */
export function LayersGlyph() {
  return (
    <>
      <path d="M12 2L2 7l10 5 10-5-10-5z" />
      <path d="M2 17l10 5 10-5" />
      <path d="M2 12l10 5 10-5" />
    </>
  );
}

/** 宫格图形标（备份规则 / 重构分组 / 演进目录 共用同一组路径） */
export function GridGlyph() {
  return (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  );
}

/** 时钟图形标（重构日报 / 性能计时 共用同一组路径） */
export function ClockGlyph() {
  return (
    <>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </>
  );
}

/** 报错横幅内的警示图标：18×18、zh-danger 描边 2（描边规格与功能卡不同，故独立导出） */
export function AlertCircleIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="rgb(var(--zh-danger))"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  );
}
