/**
 * 轮次过程（27 号稿 M3）：消息区里按轮回看「刚才每一步做了什么」。
 *
 * ## 和工作台的分工
 *
 * - `ExecuteWorkbench` 是**实时**视图：只讲当前这一轮，随事件增长；
 * - 本组件是**历史**视图：读迁移 028 的步骤表，切会话 / 重启 / 刷新后仍在。
 *   两者共用 `StepRow` 的渲染，避免「实时能展开、历史不能」的分裂。
 *
 * ## 为什么整块默认收起、每轮也默认收起
 *
 * 轮次过程是排查用的第二层信息。默认铺开会把消息区挤成日志；收起态
 * 只保留「哪几轮有过程」这一行，点开某一轮才拉明细（一次 IPC、一屏数据）。
 *
 * ## 为什么明细懒加载
 *
 * 20 轮 × 200 步 × 几 KB 的输出尾，一次拉全既慢又占内存，而用户多数时候
 * 只看收起态的数字。`listRoundSteps` 按 roundId 取，展开哪轮拉哪轮。
 */
import { useEffect, useState } from 'react';
import type { RoundCardView, RoundStepView, ToolProgressItem } from './chat-contract';
import { getBridge } from './chat-bridge-types';
import { OpenChevron, StepList } from './StepRow';
import { CollapsiblePanel } from './CollapsiblePanel';

/** 一次最多列几轮：与卡片的 20 轮上限一致，只留最近的 */
const FEED_LIMIT = 6;

/** 库里的一步 → `StepRow` 吃的形状（没有渲染层时钟，故不带 at） */
function toProgressItem(step: RoundStepView, card: RoundCardView): ToolProgressItem {
  return {
    agentKey: step.agentKey,
    name: step.agentName ?? step.agentKey,
    provider: step.provider,
    providerLabel: step.provider,
    kind: step.kind,
    detail: step.detail,
    stepId: step.stepId,
    round: card.round,
    status: step.status,
    exitCode: step.exitCode,
    durationMs: step.durationMs,
    addedLines: step.addedLines,
    removedLines: step.removedLines,
    diffExcerpt: step.diffExcerpt,
    outputTail: step.outputTail,
    fileCount: step.fileCount,
  };
}

/** 轮次头：第几轮 + 步数 / 命令 / 文件 + 结局 + 「最新」标记 */
function FeedGroupHeader(props: {
  card: RoundCardView;
  index: number;
  open: boolean;
  onToggle: () => void;
  /** 是否标「最新」：内联到某一轮末尾时，那一轮不一定是整场最新 */
  latest: boolean;
}) {
  const { card, index, open, onToggle, latest } = props;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] bg-transparent cursor-pointer hover:bg-zh-bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
    >
      <span className="shrink-0 font-medium text-zh-ink">第 {card.round} 轮</span>
      <span className="text-zh-ink-2">{card.stepCount} 步</span>
      {card.commandCount > 0 ? <span className="text-zh-ink-2">{card.commandCount} 命令</span> : null}
      {card.changedFiles > 0 ? <span className="text-zh-ink-2">{card.changedFiles} 文件</span> : null}
      {card.addedLines !== undefined || card.removedLines !== undefined ? (
        <span className="shrink-0 tabular-nums">
          <span className="text-success-700">+{card.addedLines ?? 0}</span>{' '}
          <span className="text-danger-700">−{card.removedLines ?? 0}</span>
        </span>
      ) : null}
      {card.status !== 'done' ? (
        <span className="text-warning-700">
          {card.status === 'aborted' ? '已中止' : card.status === 'all_failed' ? '全员失败' : '未完成'}
        </span>
      ) : null}
      <span className="ml-auto text-zh-ink-3">{latest && index === 0 ? '最新' : ''}</span>
      <OpenChevron open={open} />
    </button>
  );
}

/** 人话摘要：结论与改动文件在前，原始步骤折叠在后 */
function RoundCardSummary({ card }: { card: RoundCardView }) {
  return (
    <div className="px-3 py-2" data-testid="round-card-summary">
      {card.signalNote ? (
        <p
          className={`m-0 text-[12px] leading-5 ${
            card.signal === 'verdict_fail' ? 'text-danger-700' : 'text-zh-ink'
          }`}
        >
          结论：{card.signalNote}
        </p>
      ) : null}
      {card.files.length > 0 ? (
        <ul className="m-0 mt-1 list-none p-0">
          {card.files.slice(0, 6).map((file) => (
            <li key={file.path} className="flex items-baseline gap-2 text-[12px] leading-5">
              <span className="min-w-0 truncate text-zh-ink" title={file.path}>
                {file.path}
              </span>
              {file.addedLines !== undefined || file.removedLines !== undefined ? (
                <span className="shrink-0 tabular-nums text-[11px]">
                  <span className="text-success-700">+{file.addedLines ?? 0}</span>{' '}
                  <span className="text-danger-700">−{file.removedLines ?? 0}</span>
                </span>
              ) : null}
              {file.restored ? <span className="text-[10px] text-zh-ink-3">已撤销</span> : null}
            </li>
          ))}
          {card.files.length > 6 ? (
            <li className="text-[11px] text-zh-ink-3">还有 {card.files.length - 6} 个文件…</li>
          ) : null}
        </ul>
      ) : (
        <p className="m-0 mt-1 text-[11px] text-zh-ink-3">
          这一轮没有记录文件改动（可能以命令 / 检索为主）。
        </p>
      )}
    </div>
  );
}

/** 展开体：加载中 / 读取失败 / 空 / 摘要 + 折叠的步骤明细 */
function FeedGroupBody({
  card,
  steps,
  failed,
}: {
  card: RoundCardView;
  steps: RoundStepView[] | null;
  failed: boolean;
}) {
  if (failed) {
    return (
      <p className="m-0 px-3 py-1 text-[11px] text-warning-700">
        过程明细读取失败，请重新打开话题再试。
      </p>
    );
  }
  if (steps === null) {
    return <p className="m-0 px-3 py-1 text-[11px] text-zh-ink-3">加载中…</p>;
  }
  if (steps.length === 0) {
    return (
      <p className="m-0 px-3 py-1 text-[11px] text-zh-ink-3">
        这一轮没有记录工具步骤（模型未调用可解析的工具，或该通道不提供过程）。
      </p>
    );
  }
  return (
    <>
      <RoundCardSummary card={card} />
      <details className="border-t border-zh-line">
        <summary className="cursor-pointer px-3 py-1 text-[11px] text-zh-ink-2 hover:bg-zh-bg-secondary">
          查看原始步骤（{steps.length} 条）
        </summary>
        <div className="px-2 pb-1.5">
          <StepList items={steps.map((s) => toProgressItem(s, card))} testId="round-feed-steps" />
        </div>
      </details>
    </>
  );
}

/** 某一轮的展开体：打开时才拉步骤，失败给一句人话而不是空块 */
function RoundFeedGroup({
  card,
  index,
  defaultOpen,
  latest = true,
}: {
  card: RoundCardView;
  index: number;
  /** 最新一轮默认展开：用户最想看的通常是刚跑完的那轮 */
  defaultOpen: boolean;
  /** 是否标「最新」：内联卡片永远不标，整场最新不一定是这一轮 */
  latest?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [steps, setSteps] = useState<RoundStepView[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || steps !== null) return;
    const bridge = getBridge();
    if (!bridge) return;
    let alive = true;
    void bridge
      .listRoundSteps({ roundId: card.roundId })
      .then((res) => {
        if (!alive) return;
        if (!res.ok) {
          setFailed(true);
          return;
        }
        setSteps(res.steps ?? []);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [open, steps, card.roundId]);

  return (
    <div data-testid="round-feed-group" className="border-b border-zh-line last:border-b-0">
      <FeedGroupHeader
        card={card}
        index={index}
        open={open}
        onToggle={() => setOpen((v) => !v)}
        latest={latest}
      />
      {open ? <FeedGroupBody card={card} steps={steps} failed={failed} /> : null}
    </div>
  );
}

/**
 * 某一轮内联在消息流末尾的「任务卡」。
 *
 * 用户 2026-12-07 的要求：每轮讨论和这一轮做了什么要挨着放 ——
 * 之前所有轮次合并成底部一张卡，读到第 3 轮时得滚到底再展开「第 3 轮」，
 * 因果链是断的。这里只负责画一轮，默认收起，点开才拉步骤。
 */
export function RoundTaskCard({ card }: { card: RoundCardView }) {
  return (
    <div
      id={`round-task-${card.roundId}`}
      data-testid="round-task-card"
      className="scroll-mt-24 rounded-lg border border-zh-line overflow-hidden bg-zh-bg-secondary/40"
    >
      <RoundFeedGroup card={card} index={0} defaultOpen={false} latest={false} />
    </div>
  );
}

/**
 * 底部总览：只报总量与「跳到该轮」，不重复展开步骤。
 *
 * 步骤已经内联到每一轮末尾了；这里再铺一份就成了同一批调用出现两次。
 * 它的用处是整场扫一眼「跑了几轮、多少步」，点一行滚回对应轮次。
 */
export function RoundFeedOverview({
  cards,
  onJump,
}: {
  cards: readonly RoundCardView[];
  onJump?: (roundId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const withSteps = cards.filter((c) => c.stepCount > 0).slice(0, FEED_LIMIT);
  if (withSteps.length === 0) return null;
  const totalSteps = withSteps.reduce((n, c) => n + c.stepCount, 0);
  return (
    <CollapsiblePanel
      testId="round-feed"
      open={open}
      onToggle={() => setOpen((v) => !v)}
      title="任务过程"
      meta={`${withSteps.length} 轮 · ${totalSteps} 步`}
    >
      {withSteps.map((card) => (
        <button
          key={card.roundId}
          type="button"
          data-testid="round-feed-row"
          onClick={() => onJump?.(card.roundId)}
          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] bg-transparent cursor-pointer hover:bg-zh-bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        >
          <span className="shrink-0 font-medium text-zh-ink">第 {card.round} 轮</span>
          <span className="text-zh-ink-2">{card.stepCount} 步</span>
          {card.commandCount > 0 ? (
            <span className="text-zh-ink-2">{card.commandCount} 命令</span>
          ) : null}
          {card.changedFiles > 0 ? (
            <span className="text-zh-ink-2">{card.changedFiles} 文件</span>
          ) : null}
          <span className="ml-auto text-zh-ink-3">跳到该轮</span>
        </button>
      ))}
    </CollapsiblePanel>
  );
}
