import { useT } from '../i18n';
import type { AsyncScanViewProps } from './async-scan-props';
import { DetailEntryProvider } from '../contexts/DetailEntryContext';
import { useDomainDetailPage } from '../hooks/useDomainDetailEntry';
import { DomainSnapshotReport } from '../components/business/DomainSnapshotReport';
import { DomainReportShell } from '../components/business/domain-report-shell';
import { type ReportStatCard } from '../components/business/ReportShell';
import { ScanEmptyStateBranch } from '../components/business/ScanEmptyState';
import { NavGlyph } from '../components/business/page-glyph';
import { VerifyActionsRow } from '../components/ui/VerifyActionsRow';
import {
  garbageItemToAiIssue,
  useGarbagePage,
} from './garbage-logic';
import { GarbageEmptyState } from './garbage-empty-state';
import {
  garbageCheckCoverage,
  garbageTypeStates,
  isGarbageTypeUndetected,
  visibleGarbageTypes,
} from './garbage-type-logic';
import {
  GARBAGE_TYPE_LABEL,
  formatSize,
  GarbageList,
  GarbageActionBar,
  CleanResultBanner,
  RestoreBanner,
  GarbageSkippedNotice,
  NestedProjectNotice,
} from './garbage-parts';
import type { GarbageScanTarget } from './garbage-logic';
import type {
  GarbageScanReportData,
  GarbageCleanResultData,
  GarbageRestoreResultData,
} from '../types/electron';

interface GarbagePageProps {
  projectPath: string;
}

/**
 * 顶行分类图标 —— 与顶部导航栏「垃圾清理」按钮同一个图形。
 *
 * 此前这里内联了一份绿色垃圾桶 path，与导航栏的垃圾桶是两份实现（形状略有差异）。
 * 现统一走 `NavGlyph navId="garbage"`，图形只存在 NAV_ICON_CONTENT 一处。
 */
function GarbageIcon() {
  return <NavGlyph navId="garbage" />;
}

interface GarbageReportViewProps extends AsyncScanViewProps {
  projectPath: string;
  report: GarbageScanReportData;
  selected: Set<string>;
  cleaning: boolean;
  restoring: boolean;
  cleanResult: GarbageCleanResultData | null;
  restoreResult: GarbageRestoreResultData | null;
  onRescan: () => void;
  onBackHome: () => void;
  toggleSelect: (id: string) => void;
  toggleAll: () => void;
  handleClean: () => Promise<void>;
  handleRestore: () => Promise<void>;
  copyAllToAi: (items: GarbageScanReportData['items']) => void;
  /** 报告给出的唯一子项目建议（目标本身无代码可查时） */
  nestedSuggestion: GarbageScanTarget | null;
  /** 当前扫描对象（null = 页面所属项目本身） */
  scanTarget: GarbageScanTarget | null;
  onSwitchScanTarget: (target: GarbageScanTarget | null) => void;
  t: (key: string, params?: Record<string, unknown>) => string;
}

/** 四类垃圾统计卡：明细为该类清单，可整份复制给 AI */
function buildGarbageTypeCards({
  report,
  selected,
  t,
  copyAllToAi,
  toggleSelect,
}: {
  report: GarbageScanReportData;
  selected: Set<string>;
  t: (key: string, params?: Record<string, unknown>) => string;
  copyAllToAi: (items: GarbageScanReportData['items']) => void;
  toggleSelect: (id: string) => void;
}): ReportStatCard[] {
  /**
   * 类型卡配色：只区分「影响面大小」，不虚构严重级。
   * - unused-dependency 动的是依赖树（安装体积 + 供应链攻击面）→ warning
   * - 其余三类是仓库内的整洁度问题 → info
   */
  const typeColor = (type: string): string =>
    type === 'unused-dependency' ? 'rgb(var(--zh-warning))' : 'rgb(var(--zh-info))';
  const states = garbageTypeStates(report);
  // 报告未声明任何类型归属（历史快照等）时退回旧口径，避免把全部维度误标未检测
  const hasDeclaredTypes = states.covered.size > 0;
  // 重复代码已移交重构域：新报告不再摆一张必然「未检测」的空卡（旧报告仍保留）
  return visibleGarbageTypes(states, report.summary.byType).map((type) => {
      // 未检测 = 检测项跑了但没成功，或本域根本没有覆盖该类型的检测项（如重复代码已移交重构域）
      const undetected = isGarbageTypeUndetected(states, type, hasDeclaredTypes);
      const reasonText =
        states.reasons.get(type)?.join('；') ?? t('page.garbage.notDetectedNoProducer');
      return {
        key: `type-${type}`,
        label: t(GARBAGE_TYPE_LABEL[type] ?? type),
        // 未检测绝不渲染成 0：0 会被读成「查过且干净」
        value: undetected ? t('page.garbage.notDetected') : report.summary.byType[type] ?? 0,
        color: undetected ? 'rgb(var(--zh-muted))' : typeColor(type),
        detail: {
          items: report.items.filter((i) => i.type === type),
          ...(undetected
            ? { hint: t('page.garbage.notDetectedHint', { reason: reasonText }) }
            : {}),
          render: (sub: unknown[]) => (
            <div className="space-y-3">
              <VerifyActionsRow
                issues={(sub as GarbageScanReportData['items']).map(garbageItemToAiIssue)}
                title={t(GARBAGE_TYPE_LABEL[type] ?? type)}
                domainLabel={t('nav.garbage')}
                onCopyAll={() => copyAllToAi(sub as GarbageScanReportData['items'])}
              />
              <GarbageList
                items={sub as GarbageScanReportData['items']}
                selected={selected}
                onToggle={toggleSelect}
              />
            </div>
          ),
        },
      };
    },
  );
}

/** 报告统计卡：总量 + 可释放空间 + 四类分类卡 */
function garbageReportStats(
  report: GarbageScanReportData,
  typeCards: ReportStatCard[],
  t: (key: string, params?: Record<string, unknown>) => string,
): ReportStatCard[] {
  return [
    { key: 'items', label: t('page.garbage.stats.items'), value: report.items.length },
    {
      key: 'freeable',
      label: t('page.garbage.stats.freeable'),
      value: formatSize(report.summary.size),
      // 可释放空间 = 当前被占用的浪费量，越大越该处理
      color: 'rgb(var(--zh-warning))',
    },
    ...typeCards,
  ];
}

/** 垃圾清理报告视图：统计卡 + 结果横幅 + 操作栏 + 清单 */
function GarbageReportView({
  projectPath,
  report,
  loading,
  queued,
  onCancel,
  stopping,
  selected,
  cleaning,
  restoring,
  cleanResult,
  restoreResult,
  onRescan,
  onBackHome,
  toggleSelect,
  toggleAll,
  handleClean,
  handleRestore,
  copyAllToAi,
  nestedSuggestion,
  scanTarget,
  onSwitchScanTarget,
  t,
}: GarbageReportViewProps) {
  const typeCards = buildGarbageTypeCards({ report, selected, t, copyAllToAi, toggleSelect });
  // R6/C4：把本次检测项覆盖交给评分卡——有检测没跑成时不得显示等级（与安全页同一口径）
  const coverage = garbageCheckCoverage(report);

  return (
    <DomainReportShell
      projectPath={projectPath}
      domain="garbage"
      refreshKey={report}
      coverage={coverage}
      title={t('page.garbage.done')}
      actionLabel={t('page.garbage.rescan')}
      onAction={onRescan}
      loading={loading}
      queued={queued}
      onCancel={onCancel}
      stopping={stopping}
      onBackHome={onBackHome}
      stats={garbageReportStats(report, typeCards, t)}
    >
      {nestedSuggestion && (
        <NestedProjectNotice
          suggestion={nestedSuggestion}
          active={scanTarget?.path === nestedSuggestion.path}
          scanning={loading}
          onSwitch={onSwitchScanTarget}
        />
      )}
      <GarbageSkippedNotice report={report} />
      {restoreResult && <RestoreBanner result={restoreResult} />}
      {cleanResult && (
        <CleanResultBanner result={cleanResult} onRestore={handleRestore} restoring={restoring} />
      )}
      <GarbageActionBar
        items={report.items}
        selected={selected}
        onToggleAll={toggleAll}
        onClean={handleClean}
        onCopyAllToAi={() => copyAllToAi(report.items)}
        cleaning={cleaning}
      />
      <GarbageList
        items={report.items}
        selected={selected}
        onToggle={toggleSelect}
        undetectedCount={report.skipped}
      />
    </DomainReportShell>
  );
}

/** 空态参数：与 ScanEmptyStateBranch 的契约逐字对应（字段改名会在类型层立刻暴露） */
function emptyStateParamsOf(
  page: ReturnType<typeof useGarbagePage>,
  detail: ReturnType<typeof useDomainDetailPage>,
  projectPath: string,
) {
  return {
    projectPath,
    loading: page.loading,
    progress: page.progress,
    statusMessage: page.statusMessage,
    queued: page.queued,
    queuePosition: page.queuePosition,
    onCancel: page.cancel,
    stopping: page.stopping,
    onScan: detail.startScan,
  };
}

export function GarbagePage({ projectPath }: GarbagePageProps) {
  const t = useT();
  const page = useGarbagePage(projectPath);
  // report/handleScan 保持裸名：domain-reports 守卫逐字断言 `liveReport: report`、`onScan: handleScan`
  const { report, handleScan } = page;

  // 详情入口（读回落盘报告 + 快照通道 + 主页/详情切换）统一由 hook 装配
  const detail = useDomainDetailPage({
    projectPath,
    domain: 'garbage',
    liveReport: report,
    loading: page.loading,
    onScan: handleScan,
  });

  const emptyStateParams = emptyStateParamsOf(page, detail, projectPath);

  if (detail.showSnapshot) {
    return (
      <DomainSnapshotReport
        dimension="garbage"
        icon={<GarbageIcon />}
        {...detail.snapshotViewProps}
      />
    );
  }

  if (detail.detailReport && !detail.showHome) {
    return (
      <GarbageReportView
        projectPath={projectPath}
        report={detail.detailReport}
        loading={page.loading}
        progress={page.progress}
        statusMessage={page.statusMessage}
        queued={page.queued}
        onCancel={page.cancel}
        stopping={page.stopping}
        selected={page.selected}
        cleaning={page.cleaning}
        restoring={page.restoring}
        cleanResult={page.cleanResult}
        restoreResult={page.restoreResult}
        onRescan={handleScan}
        onBackHome={detail.backHome}
        toggleSelect={page.toggleSelect}
        toggleAll={page.toggleAll}
        handleClean={page.handleClean}
        handleRestore={page.handleRestore}
        copyAllToAi={page.copyAllToAi}
        nestedSuggestion={page.nestedSuggestion}
        scanTarget={page.scanTarget}
        onSwitchScanTarget={(target) => {
          void page.switchScanTarget(target);
        }}
        t={t}
      />
    );
  }

  return (
    <DetailEntryProvider
      key={detail.scanVersion}
      available={detail.hasDetail}
      onOpen={detail.openDetail}
    >
      <ScanEmptyStateBranch
        {...emptyStateParams}
        render={(empty) => <GarbageEmptyState {...empty} />}
      />
    </DetailEntryProvider>
  );
}
