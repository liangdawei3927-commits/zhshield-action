/**
 * 可折叠面板的外壳（工作台 / 轮次过程共用，27 号稿 M1/M3）。
 *
 * ## 为什么抽出来
 *
 * 两处面板的「section + 整条可点的栏头 + 开合箭头 + 右侧状态」逐字相同。
 * 各写一遍时 zhcheck 判了跨文件重复，而更要紧的是行为一致性：栏头整条
 * 可点（比 12px 小箭头好按）、箭头随开合旋转、收起后右侧状态仍可见 ——
 * 任一处改歪，用户就会觉得「这个面板点不动」。
 *
 * 正文由调用方给：工作台要放待办与按轮步骤，轮次过程要放轮次列表。
 */
import type { ReactNode } from 'react';
import { OpenChevron } from './StepRow';

export function CollapsiblePanel({
  testId,
  open,
  onToggle,
  title,
  meta,
  right,
  children,
  className = 'mt-3.5',
}: {
  testId: string;
  open: boolean;
  onToggle: () => void;
  /** 栏头标题（「执行工作台」/「任务过程」） */
  title: string;
  /** 标题旁的简短计数（「12 步 · 3 命令」「4 轮」） */
  meta?: string;
  /** 右侧状态区（轮次标签 / 进行中 / 本轮进行中） */
  right?: ReactNode;
  children: ReactNode;
  /** 外边距：工作台外面已有 mt 包裹，轮次过程自己带 mt */
  className?: string;
}) {
  return (
    <section
      className={`${className} rounded-xl border border-zh-line bg-zh-panel`}
      data-testid={testId}
      data-open={open ? 'true' : 'false'}
    >
      {/* 栏头本身是折叠开关：整条都能点，比只点一个 12px 的小箭头好按得多 */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between border-b border-zh-line px-3 py-2 bg-transparent text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
      >
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-zh-ink">
          <OpenChevron open={open} />
          {title}
          {meta ? (
            <span className="text-[11px] font-normal text-zh-ink-2">{meta}</span>
          ) : null}
        </span>
        {right}
      </button>
      {open ? children : null}
    </section>
  );
}
