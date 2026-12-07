/**
 * 输入区三个单选下拉（让谁回答 / 选模型 / 写权限）的公共骨架。
 *
 * 这三个选择器交互形态一致：一枚 24px 触发器 + 点开后浮出的单选菜单，
 * 关闭时机都是「选中一项 / 点面板外 / 按 Esc」。原先各自复制了一份
 * `useEffect` 监听、菜单容器样式、菜单行与勾号，三处一改就得改三遍，
 * 也会被重构巡检判成多处重复区，故收进本模块。
 *
 * 差异只留在各选择器自己的触发器外观与行内容（图标、标题、副标题）。
 */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ComposerGlyph } from './composer-glyphs';

/** 浮层容器的公共外观：面板底色 + 细边 + 阴影，向上或向下展开由调用方定 */
const MENU_BASE =
  'absolute z-30 flex flex-col gap-0.5 rounded-lg border border-zh-line bg-zh-card p-1 shadow-lg';

/** 菜单行：整行可点，选中项文字变品牌色并打勾 */
const ROW =
  'flex w-full items-start gap-1.5 rounded-md border-none bg-transparent px-2 py-1.5 text-left cursor-pointer transition-colors hover:bg-zh-panel';

export interface PickerMenuProps {
  /** 无障碍名称，如「让谁回答」「选择模型」「写权限档位」 */
  label: string;
  /** 展开方向与宽度：输入区上方的选择器用 `up`，表单内嵌的用 `down` */
  placement?: 'up' | 'down';
  /**
   * 水平锚定：默认左缘贴触发器（`left-0`）。
   *
   * 触发器贴着窗口右缘时（如输入行最右的「会话模式」），左对齐会让菜单朝右
   * 溢出、被窗口裁掉文字 —— 这种情况传 `right`，右缘贴触发器、向左展开。
   */
  align?: 'left' | 'right';
  /** 覆盖默认宽度，各选择器文案长度不同 */
  widthClass?: string;
  /** 额外的容器样式（如限高滚动、右对齐） */
  extraClass?: string;
  children: ReactNode;
}

/** 单选菜单容器。单独导出以便 SSR 直接断言「菜单里到底有哪几项」。 */
export function PickerMenu({
  label,
  placement = 'up',
  align = 'left',
  widthClass = 'min-w-[180px]',
  extraClass = '',
  children,
}: PickerMenuProps) {
  const vertical = placement === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1';
  const horizontal = align === 'right' ? 'right-0' : 'left-0';
  return (
    <span
      role="menu"
      aria-label={label}
      className={`${MENU_BASE} ${vertical} ${horizontal} ${widthClass} ${extraClass}`.trim()}
    >
      {children}
    </span>
  );
}

export interface PickerRowProps {
  checked: boolean;
  onPick: () => void;
  /** 行首图标；没有就不占位 */
  icon?: ReactNode;
  label: string;
  /** 第二行说明，可选 */
  hint?: string;
  /**
   * 标题行尾的角标（如「免费」「Gemini」）。
   *
   * 模型菜单用它区分「免费档 / 跨家档位」—— 只写在 hint 里会被第二行挤掉，
   * 用户扫一眼看不出来源。不传则不占位，其余三个选择器的行结构不受影响。
   */
  badge?: string;
  /** 透传给按钮的额外属性（如 `data-model-value`） */
  dataAttr?: Record<string, string>;
  /** 整行的 aria-label，默认由 label/hint 拼出 */
  ariaLabel?: string;
}

/** 单选行（`menuitemradio`）。标题必填，副标题与图标可选。 */
export function PickerRow({
  checked,
  onPick,
  icon,
  label,
  hint,
  badge,
  dataAttr,
  ariaLabel,
}: PickerRowProps) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      aria-label={ariaLabel ?? (hint ? `${label}：${hint}` : label)}
      onClick={onPick}
      {...dataAttr}
      className={`${ROW} ${checked ? 'text-brand-700' : 'text-zh-ink'}`}
    >
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="text-[12px] font-medium">{label}</span>
          {badge && (
            <span className="shrink-0 rounded-full bg-brand-50 px-1.5 text-[10px] leading-4 text-brand-700">
              {badge}
            </span>
          )}
        </span>
        {hint && <span className="text-[11px] leading-snug text-zh-ink-2">{hint}</span>}
      </span>
      {checked && (
        <span className="mt-0.5 shrink-0 text-brand-600">
          <ComposerGlyph kind="check" />
        </span>
      )}
    </button>
  );
}

/** 菜单底部的说明行：分隔线 + 小字，用于讲清能力边界 */
export function PickerNote({ children }: { children: ReactNode }) {
  return (
    <span className="mt-0.5 border-t border-zh-line px-2 pt-1.5 pb-0.5 text-[11px] leading-snug text-zh-ink-2">
      {children}
    </span>
  );
}

/**
 * 触发器末尾的展开指示箭头，展开时翻转 180°。
 *
 * 三个选择器都把它放在按钮内容最后一位，形状一致才有「同一类控件」的手感。
 */
export function PickerChevron({
  open,
  openClassName = 'rotate-180',
  closedClassName = '',
  className = '',
}: {
  open: boolean;
  /** 展开时的旋转类；选择器默认翻 180°，步骤行要 -90° */
  openClassName?: string;
  closedClassName?: string;
  className?: string;
}) {
  return (
    <span className={`${className} transition-transform ${open ? openClassName : closedClassName}`}>
      <ComposerGlyph kind="chevron" />
    </span>
  );
}

/**
 * 下拉的开关状态与「点面板外 / 按 Esc 关闭」。
 *
 * 三个选择器原先各写一份同样的 `useEffect` + `document.addEventListener`，
 * 少一处就会出现「菜单飘在输入框上方挡住消息」的尴尬状态，故只留一份。
 */
export function usePickerDismiss<T extends HTMLElement = HTMLSpanElement>() {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<T>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  return {
    open,
    setOpen,
    boxRef,
    /** 挂在外层 `span` 上：Esc 关闭 */
    escapeProps: {
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') setOpen(false);
      },
    },
    /** 触发器点击：开↔关 */
    toggle: () => setOpen((v) => !v),
    /** 选中一项后收起 */
    close: () => setOpen(false),
  };
}

export interface PickerSelectProps {
  /** 触发器无障碍名称 */
  ariaLabel: string;
  /** 触发器悬停提示 */
  title: string;
  /** 触发器样式类 */
  className: string;
  /** 额外属性，如写权限选择器的 `aria-pressed` */
  extraProps?: Record<string, unknown>;
  /** 触发器内容（箭头会自动追加在末尾） */
  triggerContent: (open: boolean) => ReactNode;
  /** 外层容器定位样式 */
  containerClass?: string;
  /** 菜单内容，`close` 供选中一项后收起 */
  menu: (close: () => void) => ReactNode;
}

/**
 * 输入区单选下拉的完整骨架：外层定位 + 触发器（含展开箭头）+ 条件渲染的浮层。
 *
 * 三个选择器（让谁回答 / 选模型 / 写权限）的这部分逐字相同 —— 连
 * `aria-haspopup`、`aria-expanded`、`onClick`、末尾箭头的位置都一样，
 * 收敛到一处后各自只剩「触发器长什么样」与「菜单里放什么」。
 */
export function PickerSelect({
  ariaLabel,
  title,
  className,
  extraProps,
  triggerContent,
  containerClass = 'relative inline-flex',
  menu,
}: PickerSelectProps) {
  const { open, boxRef, escapeProps, toggle, close } = usePickerDismiss();
  return (
    <span ref={boxRef} className={containerClass} {...escapeProps}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        onClick={toggle}
        className={className}
        {...extraProps}
      >
        {triggerContent(open)}
        <PickerChevron open={open} />
      </button>
      {open && menu(close)}
    </span>
  );
}
