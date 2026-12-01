/**
 * 执行档的「做了什么」：时间线、工作台、待办清单。
 *
 * 从 `ChatViews.tsx` 拆出（那个文件原来 779 行，被门禁判为 oversized-file）。
 * 拆分边界是**执行档专属的展示块**：它只吃 `progress` / `todos` 两份只读数据，
 * 与输入框、成员条、栏头没有任何共享状态，是天然的一刀。
 *
 * `ToolTrace`（讨论档的一行轻提示）与 `ExecuteWorkbench`（执行档的常驻面板）
 * 放在一起：两者看的是同一种数据，差别只在密度，分开反而要各自导一遍类型。
 */
import { useState } from 'react';
import type { TodoItemView, ToolProgressItem } from './chat-contract';
import { ComposerGlyph } from './composer-glyphs';

/** 五类工具动作的中文标签：用户在时间线上看到的是「读 / 改 / 跑 / 查」 */
const TOOL_LABEL: Record<ToolProgressItem['kind'], string> = {
  read: '读',
  edit: '改',
  run: '跑',
  search: '查',
  other: '调',
};

/** 每名执行者最多显示最近几条：只留「刚刚做了什么」，不铺成日志 */
const TRACE_KEEP = 6;

/**
 * 工具调用时间线：执行档「做了什么清清楚楚」的那一块。
 *
 * 只在一轮进行中显示。轮次结束后这些条目会被下一轮覆盖 ——
 * 保留滚动历史的成本（几百条 × 每帧重绘）远大于收益，
 * 落定的「改了什么文件」由改动账本（WriteLedgerBanner）负责。
 */
export function ToolTrace({
  progress,
  running,
}: {
  progress: Record<string, ToolProgressItem[]>;
  running: boolean;
}) {
  if (!running) return null;
  const groups = Object.entries(progress).filter(([, list]) => list.length > 0);
  if (groups.length === 0) return null;
  return (
    <div
      className="mb-2 rounded-lg border border-zh-line bg-zh-panel px-3 py-2"
      data-testid="tool-trace"
    >
      {groups.map(([key, list]) => {
        const recent = list.slice(-TRACE_KEEP);
        return (
          <div key={key} className="text-[11px] leading-5 text-zh-ink-2">
            <span className="font-medium text-zh-ink">{list[0].name}</span>
            <span className="ml-1">正在做：</span>
            {recent.map((it, i) => (
              <span key={`${key}-${i}`} className="ml-1.5 whitespace-nowrap">
                <span className="rounded bg-zh-line px-1 text-[10px] text-zh-ink-2">
                  {TOOL_LABEL[it.kind]}
                </span>
                <span className="ml-1 text-zh-ink">{it.detail || it.providerLabel}</span>
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** 工作台里每一行的时间格式：只看时分，同一天内不重复日期 */
function traceTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * 执行档工作台：完整时间线 + 待办 + 当前动作。
 *
 * 与 `ToolTrace`（聊天里那条一行进度带）的分工：
 * - `ToolTrace` 是**讨论档**的轻提示：谁在干什么，一行，滚动覆盖；
 * - 本组件是**执行档**的工作页：完整、可回溯、带时刻与状态。
 *
 * 为什么执行档必须单独一块地方：一次任务可能跑几十步、几百次调用，
 * 挤在消息流顶上一条横带里，用户永远只能看到最后 6 条，等于没有时间线。
 * 而且执行档没有「轮流发言」这回事，聊天流本身没什么可看的 ——
 * 需要的是一块「它在干什么」的常驻面板。
 */
/** 待办状态 → 前缀标记（不用图标库，纯文字也能一眼看出进度） */
const TODO_MARK: Record<TodoItemView['status'], string> = {
  completed: '✓',
  in_progress: '▸',
  pending: '○',
};

/** 工作台里的一组待办：完成数 + 逐条勾选状态 */
function WorkbenchTodoGroup({ groupKey, list }: { groupKey: string; list: TodoItemView[] }) {
  const done = list.filter((t) => t.status === 'completed').length;
  return (
    <div className="border-b border-zh-line px-3 py-2">
      <div className="mb-1 text-[11px] text-zh-ink-2">
        待办 {done}/{list.length}
      </div>
      <ul className="m-0 list-none p-0">
        {list.map((t, i) => (
          <li
            key={`${groupKey}-t-${i}`}
            className={`text-[12px] leading-5 ${
              t.status === 'completed'
                ? 'text-zh-ink-3 line-through'
                : t.status === 'in_progress'
                  ? 'font-medium text-zh-ink'
                  : 'text-zh-ink-2'
            }`}
          >
            <span className="mr-1.5">{TODO_MARK[t.status]}</span>
            {t.content}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 工作台里一家执行者的完整调用列表（倒序，最新的在最上面） */
function WorkbenchTraceGroup({ groupKey, list }: { groupKey: string; list: ToolProgressItem[] }) {
  return (
    <div className="px-3 py-2">
      <div className="mb-1 text-[11px] text-zh-ink-2">
        {/* 这里是「调用了几次」，与栏头那个「第 N 步」（CLI 轮次）不是一个东西：
            两个「步」并排放会让用户对不上账，故一个叫步骤、一个叫调用 */}
        {list[0].name} · 共 {list.length} 次调用
      </div>
      {/* 倒序：最新的在最上面，用户不必滚到底看它在干什么 */}
      <ol className="m-0 max-h-56 overflow-y-auto list-none p-0" data-testid="workbench-trace">
        {[...list].reverse().map((it, i) => (
          <li
            key={`${groupKey}-${list.length - i}`}
            className="flex gap-2 py-0.5 text-[11px] leading-5"
            title={it.detail}
          >
            <span className="w-9 shrink-0 tabular-nums text-zh-ink-3">{traceTime(it.at ?? 0)}</span>
            <span className="shrink-0 rounded bg-zh-line px-1 text-[10px] text-zh-ink-2">
              {TOOL_LABEL[it.kind]}
            </span>
            {/* 单行截断 + 悬停看全文：长命令（python3 -c "…"）整段换行会把
                工作台撑成一屏高，把「一眼看到进度」这个唯一用途毁掉 */}
            <span className="min-w-0 flex-1 truncate text-zh-ink">{it.detail || '—'}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ExecuteWorkbench({
  progress,
  todos,
  running,
  roundLabel,
}: {
  progress: Record<string, ToolProgressItem[]>;
  todos: Record<string, TodoItemView[]>;
  running: boolean;
  /** 栏头文案：「第 N 步 · 执行」；不传则不显示 */
  roundLabel?: string;
}) {
  // 折叠只影响「时间线 / 待办」正文，栏头（标题 + 轮次 + 状态）始终在：
  // 收起后用户仍要看得出「这是执行工作台、跑到第几步、还在不在跑」。
  // 默认展开 —— 工作台的价值就是一眼看到它在干什么，先藏起来等于没有。
  const [open, setOpen] = useState(true);

  const groups = Object.entries(progress).filter(([, list]) => list.length > 0);
  const todoGroups = Object.entries(todos).filter(([, list]) => list.length > 0);
  if (groups.length === 0 && todoGroups.length === 0) return null;

  return (
    <section
      className="mb-3 rounded-xl border border-zh-line bg-zh-panel"
      data-testid="execute-workbench"
      data-open={open ? 'true' : 'false'}
    >
      {/* 栏头本身是折叠开关：整条都能点，比只点一个 12px 的小箭头好按得多 */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between border-b border-zh-line px-3 py-2 bg-transparent text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        data-testid="workbench-toggle"
      >
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-zh-ink">
          {/* 箭头随开合旋转：右边（收起态）朝右，展开后朝下，形状本身说明可点 */}
          <span
            className={`inline-flex text-zh-ink-2 transition-transform duration-150 ${
              open ? 'rotate-0' : '-rotate-90'
            }`}
          >
            <ComposerGlyph kind="chevron" />
          </span>
          执行工作台
        </span>
        <span className="flex items-center gap-2 text-[11px] text-zh-ink-2">
          {roundLabel && <span data-testid="workbench-round">{roundLabel}</span>}
          {running && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-zh-brand" />
              进行中
            </span>
          )}
        </span>
      </button>

      {open && (
        <>
          {todoGroups.map(([key, list]) => (
            <WorkbenchTodoGroup key={`todo-${key}`} groupKey={key} list={list} />
          ))}
          {groups.map(([key, list]) => (
            <WorkbenchTraceGroup key={`trace-${key}`} groupKey={key} list={list} />
          ))}
        </>
      )}
    </section>
  );
}

/**
 * 执行者自报的待办清单。
 *
 * 只在有清单时显示：讨论档的参与者不会调用 todo 工具，硬塞一块空面板
 * 会让界面显得比实际忙。`completed` 的条目加删除线并压暗，用户扫一眼
 * 就知道「这条任务做到哪了」。
 */
export function TodoPanel({
  todos,
  running,
}: {
  /** 允许缺省：会话建立前、以及不调用 todo 工具的场景下这里本来就没有值 */
  todos?: Record<string, TodoItemView[]> | undefined;
  running: boolean;
}) {
  const groups = Object.entries(todos ?? {}).filter(([, list]) => list?.length > 0);
  if (groups.length === 0) return null;
  return (
    <div
      className="mb-2 rounded-lg border border-zh-line bg-zh-panel px-3 py-2"
      data-testid="todo-panel"
    >
      {groups.map(([key, list]) => {
        const done = list.filter((t) => t.status === 'completed').length;
        return (
          <div key={key} className="text-[11px] leading-5 text-zh-ink-2">
            <span className="font-medium text-zh-ink">待办</span>
            <span className="ml-1">
              {done}/{list.length}
              {running ? ' · 进行中' : ''}
            </span>
            <ul className="m-0 mt-0.5 list-none p-0">
              {list.map((t, i) => (
                <li
                  key={`${key}-${i}`}
                  className={t.status === 'completed' ? 'text-zh-ink-3 line-through' : 'text-zh-ink'}
                >
                  <span className="mr-1.5 text-zh-ink-2">{TODO_MARK[t.status]}</span>
                  {t.content}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
