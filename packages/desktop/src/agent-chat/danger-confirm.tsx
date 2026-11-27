/**
 * 危险操作的内联二次确认条。
 *
 * 群聊里有两类不可逆 / 高风险动作需要「先说清后果再让你点」：
 * 移除某个 Agent（会丢掉续聊钥匙）与升档写权限（Agent 能改项目文件）。
 * 两者的版式完全一致 —— 左侧一段说明、右侧「取消 + 确认」两个按钮，
 * 只是文案与按钮宽度不同，故收成一处，避免改版式时漏改其中一条。
 *
 * ## 为什么确认按钮用 brightness 而不是更深的底色
 *
 * 深色主题里 `danger-700` 是浅色档，白字压上去对比度掉到 2:1 以下。
 * 提亮 / 压暗交给 `hover:brightness-*`，两个主题方向都对。
 */
import type { ReactNode } from 'react';

export interface DangerConfirmProps {
  /** 说明文字：讲清楚点了会发生什么 */
  message: ReactNode;
  /** 确认按钮文案（进行中时显示 `pending.label`） */
  confirmLabel: string;
  /** 两个回调收成一个对象：避免每个调用点都写两行同形的 onConfirm/onCancel */
  handlers: { onConfirm: () => void; onCancel: () => void };
  /** 进行中：两个按钮都禁用，确认按钮改显示 `label` */
  pending?: { busy: boolean; label: string };
  /** 顶部外边距：贴在行下方时用 `mt-1`，独立一条时用 `mt-2` */
  className?: string;
}

export function DangerConfirm({
  message,
  confirmLabel,
  handlers,
  pending,
  className = 'mt-2',
}: DangerConfirmProps) {
  const { onConfirm, onCancel } = handlers;
  const busy = pending?.busy ?? false;
  const shownLabel = busy ? (pending?.label ?? confirmLabel) : confirmLabel;
  return (
    <div
      role="alert"
      className={`${className} flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-danger-200 bg-danger-50 px-3 py-2 text-[11px] leading-relaxed text-danger-700`}
    >
      <span className="min-w-[200px] flex-1">{message}</span>
      <span className="inline-flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded border border-danger-300 bg-zh-card px-2 py-0.5 text-[11px] text-danger-700 cursor-pointer hover:bg-danger-100 disabled:opacity-50"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="rounded border border-danger-600 bg-danger-600 px-2 py-0.5 text-[11px] font-medium text-white cursor-pointer hover:brightness-110 disabled:opacity-50"
        >
          {shownLabel}
        </button>
      </span>
    </div>
  );
}
