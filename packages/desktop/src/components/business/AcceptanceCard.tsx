/**
 * 修复验收卡片（AcceptanceCard.tsx）—— **只挂在分类详情页外壳上**，无条件显示。
 *
 * ## 挂载位置
 *
 * 只有一处挂载点：`ReportShell`（详情页）。主页空态（`DomainEmptyView`）不再挂它 ——
 * 主页是「还没看结果」的入口，把验收结论摊在这里，用户既没有可比的上下文，
 * 也挤占了一键体检这条主路径。查看详情走右上角入口（`DetailEntryContext`）。
 *
 * ## 存在理由
 *
 * AI 改完代码后，用户面对的是「历史记录里 +0/-1」这样一个数字，无法回答三个问题：
 *   1. 被报成「已修复」的那条，是真的没了，还是只是行号挪了？
 *   2. 这次改动有没有引入新问题？
 *   3. 如果没修好，我该信谁？
 *
 * 本卡片把「本次扫描 vs 上一次扫描」摊开成逐条判定，判据与 `zhshield accept`、
 * MCP 的 verifyAcceptance 完全同源：按 **(文件, 规则) 条目计数** 比对，不含行列
 *（见 @zh/refactor 的 acceptance.ts 与 domain-history-logic.ts 的 fingerprintGroupKey）。
 *
 * ## 为什么自己取数，而不是由父组件传入
 *
 * 上一版把卡片塞进 DomainHistoryPanel 内部，而那个面板开头有
 * `if (records.length === 0) return null` —— 首次扫描没有历史记录时整个面板不渲染，
 * 卡片跟着一起消失。结果是**新功能挂在了一个无关的旧前提上**：
 * 用户扫完一次、进到详情页，看不到任何验收信息，还以为什么都没做。
 *
 * 现在卡片自己调 useDomainHistory，自己决定显不显示：
 *   · 无历史（首次扫描）→ 显式告诉用户「首次扫描，无可比基线」；
 *   · 有历史 → 给出结论。
 * 任何情况下都**不静默消失** —— 一块说明「还没有基线」的卡片，也比空白强。
 */
import { useMemo, useState } from 'react';
import { useT } from '../../i18n';
import { useDomainHistory } from '../../hooks/useDomainHistory';
import { buildHistoryRows, type HistoryRow } from '../../pages/domain-history-logic';
import { deriveVerdict, VERDICT_TONE_COLOR } from '../../pages/acceptance-verdict';

export interface AcceptanceCardProps {
  projectPath: string;
  /** 域键（refactor/inspect/…）；缺省不渲染 */
  domain?: string;
}

/** 卡片外壳：进度、无基线、有结论三种态共用同一套边框与底色 */
function CardShell({ children, testId }: { children: React.ReactNode; testId: string }) {
  return (
    <section
      className="rounded-xl border mb-4"
      style={{ borderColor: 'rgb(var(--zh-line))', background: 'rgb(var(--zh-surface))' }}
      data-testid={testId}
    >
      {children}
    </section>
  );
}

/** 读取历史中：占位但不消失，避免布局跳动 */
function LoadingState() {
  const t = useT();
  return (
    <CardShell testId="acceptance-card-loading">
      <div className="px-5 py-4 text-sm text-zh-muted">
        {t('page.acceptance.loading', { defaultValue: '修复验收 · 读取历史中…' })}
      </div>
    </CardShell>
  );
}

/** 无基线（首次扫描）：明确说明，不编造结论，也不隐藏 */
function NoBaselineState() {
  const t = useT();
  return (
    <CardShell testId="acceptance-card-no-baseline">
      <div className="flex items-center gap-2 px-5 py-4">
        <span
          className="inline-block w-2 h-2 rounded-full shrink-0"
          style={{ background: 'rgb(var(--zh-muted))' }}
          aria-hidden
        />
        <span className="text-sm font-semibold text-zh-ink">
          {t('page.acceptance.title', { defaultValue: '修复验收' })}
        </span>
        <span className="text-xs text-zh-muted">
          {t('page.acceptance.noBaseline', { defaultValue: '首次扫描，无可比基线' })}
        </span>
      </div>
      <p className="px-5 pb-4 text-xs text-zh-muted leading-relaxed">
        {t('page.acceptance.noBaselineHint', {
          defaultValue:
            '再扫描一次后，这里会逐条判定「上次的问题是否真的消除」，并区分「没修」与「只是行号挪了」。',
        })}
      </p>
    </CardShell>
  );
}

/** 基线 → 本次的时间行；两边都没有时不渲染 */
function TimeLine({
  previous,
  current,
}: {
  previous?: { scannedAt?: string };
  current?: string;
}) {
  const t = useT();
  if (!previous?.scannedAt && !current) return null;
  return (
    <p className="mt-1 text-[11px] text-zh-muted">
      {previous?.scannedAt && (
        <span>
          {t('page.acceptance.baselineAt', {
            defaultValue: '基线：{{time}}',
            time: new Date(previous.scannedAt).toLocaleString(),
          })}
        </span>
      )}
      {previous?.scannedAt && current && <span className="mx-1.5">→</span>}
      {current && (
        <span>
          {t('page.acceptance.currentAt', {
            defaultValue: '本次：{{time}}',
            time: new Date(current).toLocaleString(),
          })}
        </span>
      )}
    </p>
  );
}

/** 展开后的明细：四档计数 + 判定口径 + 基线/本次时间 + 「数量没变」提醒 */
function AcceptanceBody({
  latest,
  previous,
  meta,
}: {
  latest: HistoryRow;
  previous?: { scannedAt?: string };
  meta: ReturnType<typeof deriveVerdict>;
}) {
  const t = useT();
  const hasDelta = latest.added > 0 || latest.removed > 0;
  return (
    <div className="px-5 pb-4" data-testid="acceptance-card-body">
      <p className="text-xs text-zh-muted leading-relaxed mb-3">
        {t(`page.acceptance.hint.${meta.hintKey}`, {
          defaultValue: meta.hintKey,
          ...meta.vars,
        })}
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Stat
          label={t('page.acceptance.added', { defaultValue: '新增' })}
          value={latest.added}
          tone={latest.added > 0 ? 'danger' : 'muted'}
        />
        <Stat
          label={t('page.acceptance.removed', { defaultValue: '已消除' })}
          value={latest.removed}
          tone={latest.removed > 0 ? 'success' : 'muted'}
        />
        <Stat
          label={t('page.acceptance.persisting', { defaultValue: '仍存在' })}
          value={latest.persisting}
          tone={latest.persisting > 0 ? 'warning' : 'muted'}
        />
        <Stat
          label={t('page.acceptance.total', { defaultValue: '本次总数' })}
          value={latest.record.total}
          tone="muted"
        />
      </div>

      <p className="mt-3 text-[11px] text-zh-muted leading-relaxed" data-testid="acceptance-basis">
        {t('page.acceptance.basis', {
          defaultValue:
            '判定口径：按「文件 + 规则」的条目数比对，不含行号。因此改动行号或重命名函数不会被算作修复；只有真正消除问题才会。',
        })}
      </p>

      <TimeLine previous={previous} current={latest.record.scannedAt} />

      {!hasDelta && latest.persisting > 0 && (
        <p className="mt-2 text-[11px] leading-relaxed" style={{ color: 'rgb(var(--zh-warning))' }}>
          {t('page.acceptance.sameCountWarning', {
            defaultValue:
              '问题数与上次完全相同。若你刚改过代码，说明改动没有真正消除问题（例如只调整了行号或重命名）。',
          })}
        </p>
      )}
    </div>
  );
}

export function AcceptanceCard({ projectPath, domain }: AcceptanceCardProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { records, loading } = useDomainHistory(projectPath, domain);

  const rows = useMemo(() => (records.length > 0 ? buildHistoryRows(records) : []), [records]);

  if (!domain) return null;
  if (loading) return <LoadingState />;

  const latest: HistoryRow | null = rows[0] ?? null;
  if (!latest) return <NoBaselineState />;

  const meta = deriveVerdict(latest);
  const toneColor = VERDICT_TONE_COLOR[meta.tone];
  const verdictLabel = t(`page.acceptance.verdict.${meta.labelKey}`, {
    defaultValue: meta.labelKey,
  });
  const previous = records[1];

  return (
    <CardShell testId="acceptance-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-3 px-5 py-4 text-left"
        data-testid="acceptance-card-toggle"
      >
        <span
          className="inline-block w-2 h-2 rounded-full shrink-0"
          style={{ background: toneColor }}
          aria-hidden
        />
        <span className="text-sm font-semibold text-zh-ink">
          {t('page.acceptance.title', { defaultValue: '修复验收' })}
        </span>
        <span
          className="text-sm font-medium"
          style={{ color: toneColor }}
          data-testid="acceptance-verdict"
        >
          {verdictLabel}
        </span>
        <span className="ml-auto text-xs text-zh-muted">
          {t('page.acceptance.compareHint', { defaultValue: '对比上一次扫描' })}
        </span>
        <span className="text-zh-muted text-xs" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
      </button>

      {open && <AcceptanceBody latest={latest} previous={previous} meta={meta} />}
    </CardShell>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'danger' | 'success' | 'warning' | 'muted';
}) {
  const color =
    tone === 'danger'
      ? 'rgb(var(--zh-danger))'
      : tone === 'success'
        ? 'rgb(var(--zh-success))'
        : tone === 'warning'
          ? 'rgb(var(--zh-warning))'
          : 'rgb(var(--zh-ink))';
  return (
    <div
      className="rounded-lg px-3 py-2"
      style={{ background: 'color-mix(in srgb, rgb(var(--zh-line)) 30%, transparent)' }}
    >
      <div className="text-[11px] text-zh-muted">{label}</div>
      <div className="text-lg font-bold" style={{ color }}>
        {value}
      </div>
    </div>
  );
}
