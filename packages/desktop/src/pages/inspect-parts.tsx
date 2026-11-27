import type { InspectionReportData } from '../types/electron';
import { useT } from '../i18n';
import { STATUS_CONFIG, inspectCheckToAiIssue } from './inspect-logic';
import { isIssueStatus, selectIssueChecks } from './inspect-sop-mapper';
import { ResultCard } from '../components/ui/ResultCard';
import { CopyToAiButton } from '../components/ui/CopyToAiButton';
import { VerifyActionsRow } from '../components/ui/VerifyActionsRow';

export function ProgressBar({ passCount, total }: { passCount: number; total: number }) {
  const t = useT();
  return (
    <ResultCard variant="score" className="flex items-center gap-6 mb-6">
      <div className="text-center">
        <div className="text-3xl font-bold text-success-700">
          {passCount}/{total}
        </div>
        <div className="text-xs text-zh-muted mt-1">{t('page.inspect.checksPassed')}</div>
      </div>
      <div className="flex-1 h-1.5 rounded-full bg-zh-line">
        <div
          className="h-full rounded-full bg-gradient-to-r from-brand-600 to-brand-800 transition-all"
          style={{ width: `${total ? (passCount / total) * 100 : 0}%` }}
        />
      </div>
    </ResultCard>
  );
}

function CheckRow({
  item,
  isLast,
  onCopyToAi,
}: {
  item: InspectionReportData['checks'][number];
  isLast: boolean;
  onCopyToAi: (item: InspectionReportData['checks'][number]) => void;
}) {
  const t = useT();
  const config = STATUS_CONFIG[item.status] ?? STATUS_CONFIG.fail;
  const projectMetric = item.projectMetric === true;
  return (
    <div
      className="flex items-center gap-4 px-5 py-4"
      style={{ borderBottom: isLast ? 'none' : '1px solid rgb(var(--zh-line))' }}
    >
      <div
        className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold"
        style={{ background: config.bg, color: config.color }}
      >
        {config.icon}
      </div>
      <div className="flex-1">
        {/* 「AI 深度审查」徽章已删除（09-19）：原判据 `item.source === 'ai-code-review'` 恒为假
            —— 唯一数据源 toInspectionReportDataFromRuleEngine 产出的 checks 不含 source 字段，
            且 AiCodeReviewImpl.deepReview 只在已废弃的直扫分支调用，SOP 巡检不执行 AI 审查。
            留一个永不出现的承诺比没有更糟。若将来恢复 AI 审查，需同时：①SOP 映射补 source
            ②本处重新渲染 ③i18n 五语言补回 page.inspect.aiReviewBadge。 */}
        <span className="text-sm font-medium text-zh-ink-2">{item.name}</span>
        <div className="text-xs mt-0.5 text-zh-muted">{item.detail}</div>
      </div>
      {isIssueStatus(item.status) && (
        <CopyToAiButton onClick={() => onCopyToAi(item)} />
      )}
      {isIssueStatus(item.status) && projectMetric && (
        <span
          className="text-xs px-2 py-0.5 rounded font-medium"
          style={{ background: 'rgb(var(--zh-muted) / 0.1)', color: 'rgb(var(--zh-muted))' }}
          title={t('page.inspect.projectMetricHint')}
        >
          {t('page.inspect.projectMetricBadge')}
        </span>
      )}
      <span
        className="text-xs px-2 py-0.5 rounded font-medium"
        style={{ background: config.bg, color: config.color }}
      >
        {t(config.labelKey)}
      </span>
    </div>
  );
}

export function CheckList({
  items,
  onCopyToAi,
  onCopyAll,
  headerHint,
  headerStatus,
}: {
  items: InspectionReportData['checks'];
  onCopyToAi: (item: InspectionReportData['checks'][number]) => void;
  onCopyAll: (items: InspectionReportData['checks']) => void;
  /** 详情列表卡片头部的分类说明（与门禁守护状态行同位置） */
  headerHint?: string;
  /** 卡头前置状态项：问题/未检测/不适用，颜色取对应状态 */
  headerStatus?: { label: string; tone: string };
}) {
  const t = useT();
  const headerConfig = headerStatus
    ? (STATUS_CONFIG[headerStatus.tone] ?? STATUS_CONFIG.fail)
    : null;
  // 只有真实问题才可「复制到 AI 修复」：attention（未检测）与 notApplicable（不适用）
  // 都不是待修复项，混进来会让 AI 去「修」一个不存在的问题。
  const failedCount = items.filter((i) => isIssueStatus(i.status)).length;
  return (
    <ResultCard variant="list" className="overflow-hidden">
      {headerHint && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 border-b border-zh-line">
          {headerStatus && headerConfig && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
              style={{
                background: headerConfig.bg,
                color: headerConfig.color,
                borderColor: headerConfig.color,
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: headerConfig.color }}
              />
              {headerStatus.label}
            </span>
          )}
          <span className="text-sm leading-5 text-zh-ink-2">{headerHint}</span>
        </div>
      )}
      {failedCount > 0 && (
        <div className="flex items-center justify-between px-5 py-3 border-b border-zh-line">
          <span className="text-xs text-zh-muted">
            {t('page.inspect.copyAllPrompt', { count: failedCount })}
          </span>
          <VerifyActionsRow
            issues={selectIssueChecks(items).map(inspectCheckToAiIssue)}
            title={t('page.inspect.source')}
            domainLabel={t('nav.inspect')}
            onCopyAll={() => onCopyAll(items)}
          />
        </div>
      )}
      {items.map((item, i) => (
        <CheckRow
          key={item.id}
          item={item}
          isLast={i === items.length - 1}
          onCopyToAi={onCopyToAi}
        />
      ))}
    </ResultCard>
  );
}
