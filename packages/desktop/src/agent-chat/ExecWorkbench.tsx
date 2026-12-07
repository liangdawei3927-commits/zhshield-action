/**
 * 执行档的「做了什么」：时间线、工作台、待办清单。
 *
 * 从 `ChatViews.tsx` 拆出（那个文件原来 779 行，被门禁判为 oversized-file）。
 * 拆分边界是**执行档专属的展示块**：它只吃 `progress` / `todos` 两份只读数据，
 * 与输入框、成员条、栏头没有任何共享状态，是天然的一刀。
 *
 * `ToolTrace`（讨论档的一行轻提示）与 `ExecuteWorkbench`（执行档的常驻面板）
 * 放在一起：两者看的是同一种数据，差别只在密度，分开反而要各自导一遍类型。
 *
 * 27 号稿（2026-12-07）起工作台按轮分段、跨轮保留：每一步的可展开细节
 * 由 `StepRow.tsx` 承载，这里负责分组、计数与栏头。
 */
import { useState } from 'react';
import type { TodoItemView, ToolProgressItem } from './chat-contract';
import { StepList, TOOL_LABEL } from './StepRow';
import { CollapsiblePanel } from './CollapsiblePanel';
import { prettyCommand, summarizeWork, type WorkSummary } from './workbench-summary';

/** 每名执行者最多显示最近几条：只留「刚刚做了什么」，不铺成日志 */
const TRACE_KEEP = 6;

/**
 * 工具调用时间线：讨论档「做了什么清清楚楚」的那一块。
 *
 * 只在一轮进行中显示。讨论档的参与者不写文件，条目少而短，滚动的
 * 一行带够用；执行 / 流水线档的过程由下方工作台完整承载。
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
              /* 不钉 nowrap：工具细节里常有一条几百字符的整条 shell 命令，
                 钉住不换行会把它所在的整行撑得比列宽更宽 —— 那是消息区横向
                 溢出（以及输入框上方那条假「进度条」）的直接来源。
                 `break-words` 兜住没有空格的超长路径 / 命令。 */
              <span key={`${key}-${i}`} className="ml-1.5 break-words">
                <span className="rounded bg-zh-line px-1 text-[10px] text-zh-ink-2">
                  {TOOL_LABEL[it.kind]}
                </span>
                <span className="ml-1 text-zh-ink">
                  {it.kind === 'run' ? prettyCommand(it.detail) || it.providerLabel : it.detail || it.providerLabel}
                </span>
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}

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

/** 一轮里的一组步骤（同一发言人）；轮次缺省（旧事件）排最后 */
interface RoundSection {
  round: number | undefined;
  groups: Array<[string, ToolProgressItem[]]>;
}

/**
 * 按「轮 → 发言人」分组。
 *
 * 事件里带的 `round` 是轮次序号；旧事件没有它时归到「未知轮」排最后，
 * 不丢数据、也不冒充成当前轮。同一轮里按发言人分块，流水线轮换执行者与
 * 审查者时，用户能一眼看出「这一步是谁做的」。
 */
function roundSections(progress: Record<string, ToolProgressItem[]>): RoundSection[] {
  const byRound = new Map<number | 'unknown', Map<string, ToolProgressItem[]>>();
  for (const [key, list] of Object.entries(progress)) {
    for (const it of list) {
      const rk = it.round ?? 'unknown';
      let byAgent = byRound.get(rk);
      if (!byAgent) {
        byAgent = new Map<string, ToolProgressItem[]>();
        byRound.set(rk, byAgent);
      }
      const arr = byAgent.get(key) ?? [];
      arr.push(it);
      byAgent.set(key, arr);
    }
  }
  return [...byRound.entries()]
    .sort(([a], [b]) => {
      if (a === 'unknown') return 1;
      if (b === 'unknown') return -1;
      return a - b;
    })
    .map(([rk, byAgent]) => ({
      round: rk === 'unknown' ? undefined : rk,
      groups: [...byAgent.entries()] as Array<[string, ToolProgressItem[]]>,
    }));
}

/** 栏头活体计数：步数 / 文件数 / 命令数（都是真实事件统计，不是估算） */
function workbenchCounts(progress: Record<string, ToolProgressItem[]>): {
  steps: number;
  files: number;
  commands: number;
} {
  let steps = 0;
  let commands = 0;
  const files = new Set<string>();
  for (const list of Object.values(progress)) {
    for (const it of list) {
      steps += 1;
      if (it.kind === 'run') commands += 1;
      if (it.kind === 'edit' && it.detail) files.add(it.detail);
    }
  }
  return { steps, files: files.size, commands };
}

/** 一组步骤：倒序展示（最新的在最上面），可展开细节见 `StepRow` */
function WorkbenchTraceGroup({ list, running }: { list: ToolProgressItem[]; running: boolean }) {
  return (
    <div className="px-2 py-1.5">
      <div className="mb-1 px-1 text-[11px] text-zh-ink-2">
        {/* 这里是「调用了几次」，与栏头那个「第 N 步」（CLI 轮次）不是一个东西：
            两个「步」并排放会让用户对不上账，故一个叫步骤、一个叫调用 */}
        {list[0].name} · 共 {list.length} 次调用
      </div>
      {/* 倒序：最新的在最上面，用户不必滚到底看它在干什么 */}
      <StepList items={list} running={running} />
    </div>
  );
}

/** 摘要块：先讲「改了什么 / 跑了什么」，原始步骤由外层折叠 */
function WorkbenchSummary({ summary }: { summary: WorkSummary }) {
  return (
    <div className="border-b border-zh-line px-3 py-2" data-testid="workbench-summary">
      <div className="text-[11px] text-zh-ink-2">
        本轮共 {summary.steps} 步
        {summary.commands > 0 ? ` · ${summary.commands} 条命令` : ''}
        {summary.files.length > 0 ? ` · 改动 ${summary.files.length} 个文件` : ''}
      </div>
      {summary.files.length > 0 ? (
        <ul className="m-0 mt-1 list-none p-0">
          {summary.files.slice(0, 6).map((file) => (
            <li key={file.path} className="flex items-baseline gap-2 text-[12px] leading-5">
              <span className="min-w-0 truncate text-zh-ink" title={file.path}>
                {file.path}
              </span>
              {file.added > 0 || file.removed > 0 ? (
                <span className="shrink-0 tabular-nums text-[11px]">
                  <span className="text-success-700">+{file.added}</span>{' '}
                  <span className="text-danger-700">−{file.removed}</span>
                </span>
              ) : null}
            </li>
          ))}
          {summary.files.length > 6 ? (
            <li className="text-[11px] text-zh-ink-3">还有 {summary.files.length - 6} 个文件…</li>
          ) : null}
        </ul>
      ) : (
        <p className="m-0 mt-1 text-[11px] text-zh-ink-3">
          这一轮以命令 / 检索为主，没有文件改动记录。
        </p>
      )}
      {summary.commandSamples.length > 0 ? (
        <p className="m-0 mt-1 break-words text-[11px] text-zh-ink-3">
          最近命令：{summary.commandSamples.join('；')}
        </p>
      ) : null}
    </div>
  );
}

/** 展开体：摘要 → 待办 → 折叠的原始步骤流 */
function WorkbenchBody({
  summary,
  todoGroups,
  sections,
  running,
}: {
  summary: WorkSummary;
  todoGroups: Array<[string, TodoItemView[]]>;
  sections: RoundSection[];
  running: boolean;
}) {
  return (
    <>
      <WorkbenchSummary summary={summary} />
      {todoGroups.map(([key, list]) => (
        <WorkbenchTodoGroup key={`todo-${key}`} groupKey={key} list={list} />
      ))}
      {/* 原始步骤默认收起：摘要已经回答「改了什么」，这里只在排查时展开 */}
      <details className="border-t border-zh-line" data-testid="workbench-raw">
        <summary className="cursor-pointer px-3 py-1.5 text-[11px] text-zh-ink-2 hover:bg-zh-bg-secondary">
          查看原始步骤（{summary.steps} 条）
        </summary>
        {sections.map((section) => (
          <div key={`round-${section.round ?? 'unknown'}`}>
            {/* 多于一轮时才画轮次头：只有一轮时栏头的「第 N 步」已经说明了，
                再画一遍是同一信息出现两次（2026-11-28 截图教训） */}
            {sections.length > 1 && section.round !== undefined ? (
              <div className="border-b border-zh-line bg-zh-bg-secondary px-3 py-1 text-[11px] text-zh-ink-2">
                第 {section.round} 轮
              </div>
            ) : null}
            {section.groups.map(([key, list]) => (
              <WorkbenchTraceGroup key={`trace-${key}`} list={list} running={running} />
            ))}
          </div>
        ))}
      </details>
    </>
  );
}

/**
 * 执行档工作台：按轮分段的完整时间线 + 待办 + 当前动作。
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
  // 折叠只影响「时间线 / 待办」正文，栏头（标题 + 轮次 + 计数 + 状态）始终在：
  // 收起后用户仍要看得出「这是执行工作台、跑到第几步、还在不在跑」。
  // 默认展开 —— 工作台的价值就是一眼看到它在干什么，先藏起来等于没有。
  const [open, setOpen] = useState(true);

  const sections = roundSections(progress);
  const todoGroups = Object.entries(todos).filter(([, list]) => list.length > 0);
  const counts = workbenchCounts(progress);
  const summary = summarizeWork(progress);
  if (sections.length === 0 && todoGroups.length === 0) return null;

  // 收起态也要看得出「这轮干了多少」：计数放栏头，不必展开
  const meta = `${counts.steps} 步${counts.files > 0 ? ` · ${counts.files} 文件` : ''}${
    counts.commands > 0 ? ` · ${counts.commands} 命令` : ''
  }`;
  return (
    <CollapsiblePanel
      testId="execute-workbench"
      open={open}
      onToggle={() => setOpen((v) => !v)}
      title="执行工作台"
      meta={meta}
      className="mb-3"
      right={
        <span className="flex items-center gap-2 text-[11px] text-zh-ink-2">
          {roundLabel && <span data-testid="workbench-round">{roundLabel}</span>}
          {running && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-zh-brand" />
              进行中
            </span>
          )}
        </span>
      }
    >
      <WorkbenchBody
        summary={summary}
        todoGroups={todoGroups}
        sections={sections}
        running={running}
      />
    </CollapsiblePanel>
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
