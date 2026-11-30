/**
 * 模态对话框的两层外壳：全屏遮罩 + 居中面板。
 *
 * `ConfirmDialog` 与 `GroupEditorDialog` 原本各写一份逐字相同的
 * 「fixed inset-0 + 半透明遮罩 + 居中卡片」，改版式时要改两处，
 * 且会被重复代码巡检判成重复区。只收敛这层壳，标题与按钮由调用方给。
 */
import type { ReactNode } from 'react';

export interface ModalShellProps {
  /** 无障碍名称（对话框标题） */
  ariaLabel: string;
  /** 点遮罩 / 按 Esc 时调用 */
  onDismiss: () => void;
  /** 面板宽度等差异项 */
  panelClass?: string;
  /**
   * 垂直位置。
   *
   * `center`（默认）：确认框 / 表单这类「等你回答」的弹窗居中，视线自然落上去。
   * `top`：看图浮层贴上方 —— 大图居中时会盖住输入框与消息，而看图的用途
   * 恰恰是「对着上面的图核对刚选的东西」，贴顶才留得住下方上下文。
   */
  align?: 'center' | 'top';
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

export function ModalShell({
  ariaLabel,
  onDismiss,
  panelClass = 'w-full max-w-md mx-4',
  align = 'center',
  onKeyDown,
  children,
}: ModalShellProps) {
  const placement = align === 'top' ? 'items-start pt-8' : 'items-center';
  return (
    <div className={`fixed inset-0 z-50 flex justify-center ${placement}`}>
      {/* backdrop */}
      <div className="absolute inset-0 bg-black/30" onClick={onDismiss} />
      <div
        className={`relative bg-zh-card rounded-2xl shadow-2xl p-5 ${panelClass} max-h-[86vh] overflow-auto`}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </div>
  );
}
