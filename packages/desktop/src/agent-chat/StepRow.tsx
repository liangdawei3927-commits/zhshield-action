/**
 * 工作台里的一步：一行摘要 + 可展开细节（27 号稿 §6 M1）。
 *
 * ## 为什么单独一个文件
 *
 * `ExecWorkbench.tsx` 已经接近 400 行门禁；「一步怎么画」与「工作台怎么
 * 组织轮次」是两件事。拆开后工作台只负责分组与栏头，这里只吃一条只读数据。
 *
 * ## 为什么默认收起
 *
 * 一轮动几十步是常态，全部展开会把工作台撑成一屏日志。收起态保留
 * 状态点 / 时刻 / 类别 / 目标 / 耗时 —— 扫一眼就能知道在干什么；
 * diff 与输出只在用户点开时渲染（懒渲染，不在列表里铺大段文本）。
 */
import { useState } from 'react';
import { TOOL_DIFF_SEPARATOR, type ToolProgressItem } from './chat-contract';
import { ComposerGlyph } from './composer-glyphs';
import { formatClock } from './message-nav-logic';
import { PickerChevron } from './picker-shell';

/** 五类工具动作的中文标签：用户看到的是「读 / 改 / 跑 / 查 / 调」 */
export const TOOL_LABEL: Record<ToolProgressItem['kind'], string> = {
  read: '读',
  edit: '改',
  run: '跑',
  search: '查',
  other: '调',
};

/** 结果状态点：unknown 画中性灰，不把「通道没报」冒充成成功 */
const STATUS_DOT: Record<NonNullable<ToolProgressItem['status']>, string> = {
  ok: 'bg-success-600',
  fail: 'bg-danger-600',
  unknown: 'bg-zh-ink-3',
};

/** 耗时：不足 10 秒保留一位小数，长任务取整，避免宽度跳动 */
function durationText(ms: number | undefined): string {
  if (ms === undefined) return '';
  return ms >= 10_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 1000).toFixed(1)}s`;
}

/** 开合箭头：复用选择器的同一枚图标，只换旋转角度（收起 -90°、展开 0°） */
export function OpenChevron({
  open,
  className = 'text-zh-ink-3',
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <PickerChevron
      open={open}
      className={className}
      openClassName="rotate-0"
      closedClassName="-rotate-90"
    />
  );
}

/**
 * 编辑片段：old 段染红、new 段染绿。
 *
 * 只按 `TOOL_DIFF_SEPARATOR` 切两段，不做行级对齐 —— 片段是「改了什么」
 * 的提示，不是可应用的补丁；行级 diff 会让人误以为能一键回滚。
 */
function DiffBlock({ text }: { text: string }) {
  const [before, after] = text.split(TOOL_DIFF_SEPARATOR);
  return (
    <div className="grid gap-1 px-3 pb-2" data-testid="step-diff">
      {before ? (
        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-danger-50 p-1.5 font-mono text-[11px] leading-4 text-danger-700">
          {before}
        </pre>
      ) : null}
      {after ? (
        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-success-50 p-1.5 font-mono text-[11px] leading-4 text-success-700">
          {after}
        </pre>
      ) : null}
    </div>
  );
}

/** 输出尾：等宽滚动区；退出码非 0 时标红，0 时标绿，缺省不画 */
function OutputBlock({ text, exitCode }: { text: string; exitCode?: number }) {
  return (
    <div className="px-3 pb-2" data-testid="step-output">
      <div className="mb-1 flex items-center gap-2 text-[10px] text-zh-ink-3">
        <span>OUT</span>
        {exitCode !== undefined ? (
          <span className={exitCode === 0 ? 'text-success-700' : 'text-danger-700'}>
            exit {exitCode}
          </span>
        ) : null}
      </div>
      <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-zh-bg-secondary p-1.5 font-mono text-[11px] leading-4 text-zh-ink-2">
        {text}
      </pre>
    </div>
  );
}

/** 展开体：IN → diff → OUT → 降级文案，四段按有无选择渲染 */
function StepBody({ item }: { item: ToolProgressItem }) {
  const isRun = item.kind === 'run';
  return (
    <>
      {/* run 的 IN：收起态只看到截断的一行，展开后给完整命令（自动换行） */}
      {isRun && item.detail ? (
        <div className="px-3 pb-1" data-testid="step-input">
          <div className="mb-0.5 text-[10px] text-zh-ink-3">IN</div>
          <pre className="m-0 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-zh-bg-secondary p-1.5 font-mono text-[11px] leading-4 text-zh-ink-2">
            {item.detail}
          </pre>
        </div>
      ) : null}
      {item.diffExcerpt ? <DiffBlock text={item.diffExcerpt} /> : null}
      {item.outputTail ? <OutputBlock text={item.outputTail} exitCode={item.exitCode} /> : null}
      {/* 通道不提供输出时的明确降级：空白会让人以为坏了 */}
      {!isRun && !item.diffExcerpt && !item.outputTail ? (
        <p className="m-0 px-3 pb-2 text-[11px] text-zh-ink-3">
          {item.kind === 'edit'
            ? '该通道没有提供编辑片段（只记录了路径）。'
            : '该通道不提供输出明细（只记录了动作与结果状态）。'}
        </p>
      ) : null}
    </>
  );
}

/** 收起态右侧的三块数字（文件数 / 本次编辑行数 / 耗时）；没有就不画 */
function StepChips({ item, duration }: { item: ToolProgressItem; duration: string }) {
  return (
    <>
      {item.fileCount !== undefined && item.fileCount > 1 ? (
        <span className="shrink-0 text-zh-ink-3">改 {item.fileCount} 个文件</span>
      ) : null}
      {item.addedLines !== undefined || item.removedLines !== undefined ? (
        <span className="shrink-0 tabular-nums text-zh-ink-3">
          +{item.addedLines ?? 0} −{item.removedLines ?? 0}
        </span>
      ) : null}
      {duration ? (
        <span className="w-8 shrink-0 text-right tabular-nums text-zh-ink-3">{duration}</span>
      ) : null}
    </>
  );
}

/** 工作台里的一行。状态、时刻、耗时都在收起态；细节点开才渲染 */
export function StepRow({ item, live = false }: { item: ToolProgressItem; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const status = item.status ?? 'unknown';
  // 有结论 / 是命令 / 有片段或输出才可展开：读/查类即使通道不提供输出，
  // 也该能点开看到「该通道不提供输出明细」，而不是点了没反应或一片空白
  const hasBody = Boolean(
    item.diffExcerpt || item.outputTail || item.kind === 'run' || status !== 'unknown',
  );
  const duration = durationText(item.durationMs);
  const at = item.at ?? item.startedAt;
  return (
    <li data-testid="step-row" className="border-b border-zh-line-light last:border-b-0">
      <button
        type="button"
        onClick={() => (hasBody ? setOpen((v) => !v) : undefined)}
        aria-expanded={hasBody ? open : undefined}
        className={`flex w-full items-center gap-2 px-2 py-0.5 text-left text-[11px] leading-5 ${
          hasBody ? 'cursor-pointer hover:bg-zh-bg-secondary' : 'cursor-default'
        } bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300`}
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[status]} ${
            live && status === 'unknown' ? 'animate-pulse' : ''
          }`}
        />
        {/* 历史步骤读不到可靠时刻（库里只有 UTC 落库时间，直接解析会串时区）：
            没有时间就不画，而不是画一个 00:00 让人以为都在半夜跑的 */}
        {at !== undefined ? (
          <span className="w-9 shrink-0 tabular-nums text-zh-ink-3">{formatClock(at)}</span>
        ) : (
          <span className="w-9 shrink-0" />
        )}
        <span className="shrink-0 rounded bg-zh-line px-1 text-[10px] text-zh-ink-2">
          {TOOL_LABEL[item.kind]}
        </span>
        <span className="min-w-0 flex-1 truncate text-zh-ink" title={item.detail}>
          {item.detail || '—'}
        </span>
        <StepChips item={item} duration={duration} />
        {hasBody ? <OpenChevron open={open} className="shrink-0" /> : <span className="w-[14px] shrink-0" />}
      </button>
      {open ? <StepBody item={item} /> : null}
    </li>
  );
}

/**
 * 一组步骤（倒序，最新在上）。工作台与轮次过程共用：
 *
 * 两处各写一遍 `<ol max-h-72 …>` 曾被 zhcheck 判为跨文件重复，而它们的
 * 语义本来就完全一致 —— 收敛到这里，顺带保证「最新的在最上面」不会在
 * 一处改了另一处忘改。
 */
export function StepList({
  items,
  running = false,
  testId = 'workbench-trace',
}: {
  items: readonly ToolProgressItem[];
  running?: boolean;
  testId?: string;
}) {
  return (
    <ol
      /* 只许竖向滚动：`overflow-y-auto` 会把另一轴的计算值抬成 auto，里面的
         行一旦横向溢出就会在列表底部长出第二条横向滚动条（同一条假「进度条」
         问题，见 MessageScrollBody）。行内的 detail 已 truncate，这里显式
         关掉横滚只是兜底，不裁内容。 */
      className="m-0 max-h-72 overflow-y-auto overflow-x-hidden list-none rounded-md border border-zh-line-light p-0"
      data-testid={testId}
    >
      {[...items].reverse().map((it, i) => (
        <StepRow
          key={`${it.stepId ?? it.detail}-${items.length - i}`}
          item={it}
          // 最新一条未结束的步骤画脉冲点：这就是「正在做」那一行
          live={running && i === 0}
        />
      ))}
    </ol>
  );
}
