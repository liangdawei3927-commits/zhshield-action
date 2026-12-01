/**
 * 行内小胶囊按钮（「一键补齐」「重新检测」这一类）。
 *
 * ## 为什么单独成一个原语
 *
 * 应用里已经有三种尺寸的按钮：主操作（`BaseButton`，一个大胶囊）、
 * 栏头工具（`TOOL_BTN`，28px 胶囊）、以及这里的**行内小胶囊**。
 * 前两种各自有一处定义；第三种原先是在每个用到它的地方抄一遍同样的
 * `className` 串 —— 于是「重新检测」「一键补齐」两颗按钮的圆角、边框、
 * hover 反馈逐字相同却分处两个文件，改配色时必漏一处。
 *
 * 与 `BaseButton` 不合并：那个是为落地页的主 CTA 设计的（220×56、渐变底、
 * Bounce 动画），塞进一个 22px 高的表格行会把行撑高。
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ChipButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  children: ReactNode;
  /** 额外类名：只用于个别位置的外边距，不承载配色 */
  className?: string;
}

/**
 * 视觉规格：11px 字、1.5px 内边距、细边框、卡片底。
 *
 * hover 统一转品牌色而不转危险色 —— 危险动作（移除成员）另用图标按钮，
 * 这一颗只承担「补一个 / 重探一次」这类中性操作。
 */
const CHIP_BASE =
  'inline-flex items-center rounded border border-zh-line bg-zh-card px-1.5 py-0.5 text-[11px] text-zh-ink-2 cursor-pointer transition-colors hover:text-brand-600 hover:border-brand-300 disabled:opacity-50 disabled:cursor-default';

export function ChipButton({ children, className, type = 'button', ...rest }: ChipButtonProps) {
  return (
    <button type={type} className={`${CHIP_BASE} ${className ?? ''}`} {...rest}>
      {children}
    </button>
  );
}
