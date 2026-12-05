/**
 * 轮次任务卡：一次会话里「每一轮干了什么」的一行摘要 + 可展开详情。
 *
 * ## 为什么默认收起
 *
 * 执行档一轮动 8 个文件是常态。全部展开会把消息区挤没，而用户多数时候
 * 只想扫一眼「这轮成没成、动了几个文件」。收起态一行就够，点开才铺明细。
 *
 * ## 为什么这些数字都带「缺省不显示」
 *
 * 行数测不出来（二进制 / 无备份）时不显示 `+0 −0` —— 那是在声称「一行都没改」，
 * 与「测不出来」是两件完全不同的事。费用为 0 时同理（DeepSeek 这类只报 token
 * 的通道，画一个 `$0.0000` 会让人以为记账坏了）。
 *
 * ## 为什么结论一律标「自报」
 *
 * `TASK:` / `VERDICT:` 是执行者与审查者**自己写的标记**，不是我们测出来的
 * 结果。把它画成看起来像测量结论的东西（像别的产品那样写「354 tests passed」），
 * 就是把自然语言包装成证据 —— 本仓反复拒绝的假绿。文案里必须带上这一层。
 */
import { useState } from 'react';
import type { RoundCardFile, RoundCardView } from './chat-contract';
import { chatModeLabel } from './chat-session-mode';
import type { useT } from '../i18n';

type T = ReturnType<typeof useT>;

/** 展开时最多列几个文件；再多折成计数（卡片不是 diff 浏览器） */
const FILE_KEEP = 8;

/** 文件改动类型的中文标签与颜色 */
const KIND_STYLE: Record<RoundCardFile['changeKind'], { label: string; className: string }> = {
  created: { label: '+', className: 'text-success-600' },
  modified: { label: '~', className: 'text-warning-600' },
  deleted: { label: '−', className: 'text-danger-600' },
};

/** 状态对应的措辞 key；`done` 不写状态词，正常轮次不需要一句「成功了」 */
function statusKey(status: RoundCardView['status']): string | null {
  if (status === 'aborted') return 'chat.roundCard.statusAborted';
  if (status === 'all_failed') return 'chat.roundCard.statusAllFailed';
  if (status === 'unavailable') return 'chat.roundCard.statusUnavailable';
  return null;
}

/** 收尾结论的一句话；null = 这一轮没给结论 */
function signalText(card: RoundCardView, t: T): string | null {
  switch (card.signal) {
    case 'task_done':
      return t('chat.roundCard.signalDone');
    case 'task_continue':
      return card.signalNote
        ? t('chat.roundCard.signalContinueWith').replace('{next}', card.signalNote)
        : t('chat.roundCard.signalContinue');
    case 'verdict_pass':
      return t('chat.roundCard.signalPass');
    case 'verdict_fail':
      return card.signalNote
        ? t('chat.roundCard.signalFailWith').replace('{reason}', card.signalNote)
        : t('chat.roundCard.signalFail');
    default:
      return null;
  }
}

/** 收起态的一行：第几轮 · 模式 · 状态 · 行数 · 待办 · 人名 */
function SummaryLine({ card, t }: { card: RoundCardView; t: T }) {
  const status = statusKey(card.status);
  const doneTodos = card.todos.filter((x) => x.status === 'completed').length;
  const names = [...new Set(card.files.map((f) => f.agentName).filter(Boolean))];

  return (
    <div className="flex items-center gap-2 min-w-0 text-[12px]">
      <span className="font-medium text-zh-ink shrink-0">
        {t('chat.roundCard.roundN').replace('{n}', String(card.round))}
      </span>
      <span className="text-zh-ink-2 shrink-0">{chatModeLabel(card.mode)}</span>
      {status && <span className="text-warning-700 shrink-0">{t(status)}</span>}
      {card.addedLines !== undefined && card.removedLines !== undefined && (
        <span className="shrink-0 tabular-nums">
          <span className="text-success-600">+{card.addedLines}</span>{' '}
          <span className="text-danger-600">−{card.removedLines}</span>
        </span>
      )}
      {card.todos.length > 0 && (
        <span className="text-zh-ink-2 shrink-0 tabular-nums">
          {t('chat.roundCard.todoProgress')
            .replace('{done}', String(doneTodos))
            .replace('{total}', String(card.todos.length))}
        </span>
      )}
      {names.length > 0 && (
        <span className="text-zh-ink-2 shrink-0 truncate max-w-[160px]">{names.join('、')}</span>
      )}
      {card.changedFiles > 0 && (
        <span className="text-zh-ink-2 shrink-0">
          {t('chat.roundCard.fileCount').replace('{count}', String(card.changedFiles))}
        </span>
      )}
    </div>
  );
}

/** 展开态：结论 → 待办 → 改动文件 → 费用 */
/** 结论一块；「自报」这层说明必须在，见文件头 */
function ConclusionRow({ card, t }: { card: RoundCardView; t: T }) {
  const signal = signalText(card, t);
  return (
    <div className="flex gap-2">
      <span className="text-zh-ink-2 shrink-0">{t('chat.roundCard.conclusion')}</span>
      <span className="text-zh-ink min-w-0">
        {signal ?? t('chat.roundCard.signalNone')}
        {signal && card.signal !== null && (
          <span className="text-zh-ink-2 ml-1">（{t('chat.roundCard.selfReported')}）</span>
        )}
      </span>
    </div>
  );
}

/** 待办一块；空数组时整块不渲染，不画一个空标题 */
function TodoRows({ card, t }: { card: RoundCardView; t: T }) {
  return (
    <div className="flex gap-2">
      <span className="text-zh-ink-2 shrink-0">{t('chat.roundCard.todos')}</span>
      <ul className="m-0 p-0 list-none min-w-0 space-y-0.5">
        {card.todos.map((todo) => (
          <li key={todo.content} className="flex items-start gap-1.5">
            <span className="shrink-0 w-3 text-center text-zh-ink-2">
              {todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '◐' : '○'}
            </span>
            <span
              className={todo.status === 'completed' ? 'line-through text-zh-ink-2' : 'text-zh-ink'}
            >
              {todo.content}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 单个文件的改动明细一行 */
function FileRow({ file }: { file: RoundCardFile }) {
  const style = KIND_STYLE[file.changeKind];
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <span className={`shrink-0 w-2 text-center ${style.className}`}>{style.label}</span>
      <span className="truncate text-zh-ink font-mono text-[11px]">{file.path}</span>
      {file.agentName && <span className="shrink-0 text-zh-ink-2">{file.agentName}</span>}
      {file.addedLines !== undefined && file.removedLines !== undefined && (
        <span className="shrink-0 tabular-nums text-zh-ink-2">
          +{file.addedLines} −{file.removedLines}
        </span>
      )}
    </div>
  );
}

/** 改动文件一块 + 撤销按钮 */
function FilesBlock({
  card,
  t,
  onUndo,
}: {
  card: RoundCardView;
  t: T;
  onUndo?: () => void;
}) {
  const shown = card.files.slice(0, FILE_KEEP);
  const more = card.files.length - shown.length;
  return (
    <div className="flex gap-2">
      <span className="text-zh-ink-2 shrink-0">{t('chat.roundCard.files')}</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        {shown.map((f) => (
          <FileRow key={f.path} file={f} />
        ))}
        {more > 0 && (
          <div className="text-zh-ink-2">
            {t('chat.roundCard.moreFiles').replace('{count}', String(more))}
          </div>
        )}
        <div className="pt-1">
          <button
            onClick={onUndo}
            disabled={!card.undoable}
            title={card.undoBlockedReason ?? undefined}
            className="px-2 h-6 rounded-md border border-zh-line bg-zh-bg text-zh-ink text-[12px] cursor-pointer hover:bg-zh-hover transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {card.undoable ? t('chat.roundCard.undo') : t('chat.roundCard.undoBlocked')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 费用一块；为 0 不渲染（只报 token 的通道会显示 $0.0000，看着像坏了） */
function CostRow({ card, t }: { card: RoundCardView; t: T }) {
  if (card.costUsd <= 0) return null;
  return (
    <div className="flex gap-2 text-zh-ink-2">
      <span className="shrink-0">{t('chat.roundCard.cost')}</span>
      <span className="tabular-nums">
        ${card.costUsd.toFixed(4)}
        {card.tokens > 0 && (
          <span className="ml-2">{t('chat.roundCard.tokens').replace('{n}', String(card.tokens))}</span>
        )}
      </span>
    </div>
  );
}

/** 展开态：结论 → 待办 → 改动文件 → 费用（顺序即信息优先级） */
function Detail({ card, t, onUndo }: { card: RoundCardView; t: T; onUndo?: () => void }) {
  return (
    <div className="mt-2 pt-2 border-t border-zh-line space-y-2 text-[12px]">
      <ConclusionRow card={card} t={t} />
      {card.todos.length > 0 && <TodoRows card={card} t={t} />}
      {card.files.length > 0 && <FilesBlock card={card} t={t} onUndo={onUndo} />}
      <CostRow card={card} t={t} />
    </div>
  );
}

/** 一张卡。收起态一行，点开铺明细 */
export function RoundCard({
  card,
  t,
  onUndo,
}: {
  card: RoundCardView;
  t: T;
  onUndo?: (roundId: string) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-lg border border-zh-line bg-zh-bg px-3 py-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 rounded"
      >
        <SummaryLine card={card} t={t} />
        <span className="ml-auto shrink-0 text-zh-ink-2 text-[11px]">{open ? '▾' : '▸'}</span>
      </button>
      {open && <Detail card={card} t={t} onUndo={onUndo ? () => onUndo(card.roundId) : undefined} />}
    </div>
  );
}

/**
 * 一组卡（新→旧）。
 *
 * 空数组时**什么都不渲染**：一个「暂无任务卡」的空盒子只会占位。
 */
export function RoundCardList({
  cards,
  t,
  onUndo,
}: {
  cards: readonly RoundCardView[];
  t: T;
  onUndo?: (roundId: string) => void;
}) {
  if (cards.length === 0) return null;
  return (
    <div className="space-y-1.5">
      {cards.map((c) => (
        <RoundCard key={c.roundId} card={c} t={t} onUndo={onUndo} />
      ))}
    </div>
  );
}
