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
import { useRoundCards } from './useRoundCards';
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
}) {
  const { card, index, open, onToggle } = props;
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
      {card.status !== 'done' ? (
        <span className="text-warning-700">
          {card.status === 'aborted' ? '已中止' : card.status === 'all_failed' ? '全员失败' : '未完成'}
        </span>
      ) : null}
      <span className="ml-auto text-zh-ink-3">{index === 0 ? '最新' : ''}</span>
      <OpenChevron open={open} />
    </button>
  );
}

/** 展开体：加载中 / 读取失败 / 空 / 步骤列表，四种状态各自有话说 */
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
    <div className="px-2 pb-1.5">
      <StepList items={steps.map((s) => toProgressItem(s, card))} testId="round-feed-steps" />
    </div>
  );
}

/** 某一轮的展开体：打开时才拉步骤，失败给一句人话而不是空块 */
function RoundFeedGroup({
  card,
  index,
  defaultOpen,
}: {
  card: RoundCardView;
  index: number;
  /** 最新一轮默认展开：用户最想看的通常是刚跑完的那轮 */
  defaultOpen: boolean;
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
      <FeedGroupHeader card={card} index={index} open={open} onToggle={() => setOpen((v) => !v)} />
      {open ? <FeedGroupBody card={card} steps={steps} failed={failed} /> : null}
    </div>
  );
}

/**
 * 消息区里的轮次过程面板。
 *
 * 只渲染「有步骤」的轮次：纯讨论轮次没有工具过程，列出来只会让用户
 * 点开一个空块。一块都没有时整块不占空间。
 */
export function RoundFeed({
  sessionId,
  running,
}: {
  sessionId: string | null;
  running: boolean;
}) {
  const { cards } = useRoundCards(sessionId, running);
  const [open, setOpen] = useState(false);
  const withSteps = cards.filter((c) => c.stepCount > 0).slice(0, FEED_LIMIT);
  if (withSteps.length === 0) return null;
  return (
    <CollapsiblePanel
      testId="round-feed"
      open={open}
      onToggle={() => setOpen((v) => !v)}
      title="任务过程"
      meta={`${withSteps.length} 轮`}
      right={
        running ? <span className="text-[11px] text-zh-ink-2">本轮进行中</span> : null
      }
    >
      {withSteps.map((card, i) => (
        <RoundFeedGroup
          key={card.roundId}
          card={card}
          index={i}
          // 只默认展开最新一轮：再往前是「上一件事」，要看再点
          defaultOpen={i === 0}
        />
      ))}
    </CollapsiblePanel>
  );
}
