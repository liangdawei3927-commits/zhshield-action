import { useState } from 'react';
import {
  type RefactorFile,
  type Smell,
  type SmellGroup,
  SEVERITY_COLORS,
  SEVERITY_LABELS,
} from './refactor-logic';
import { useT } from '../i18n';
import type { RefactorAutoFixBackupEntryData } from '../types/electron';
import { BounceCard } from '../components/ui/Bounce';
import { ResultCard } from '../components/ui/ResultCard';
import { CopyToAiButton } from '../components/ui/CopyToAiButton';
import { CopyAllToAiButton } from '../components/ui/CopyAllToAiButton';
import { VerifySingleIssueButton } from '../components/ui/VerifyWithAgentsButton';
import { VerifyActionsRow } from '../components/ui/VerifyActionsRow';
import { refactorSmellToAiIssue } from './refactor-logic';

/**
 * 「一键应用自动修复」按钮：带二次确认行（写盘动作，先备份再改）。
 *
 * 只有存在可自动修复项（count > 0）时才出现；确认后调用 `onConfirm`，
 * 由上层触发主进程（子进程内扫描→生成补丁→备份→写盘）。`applying` 时禁止重复点击。
 */
export function AutoFixButton({
  count,
  applying,
  onConfirm,
}: {
  count: number;
  applying: boolean;
  onConfirm: () => void;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  if (count <= 0) return null;

  if (confirming) {
    return (
      <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
        <span className="text-[11px] text-zh-muted max-w-[280px]">
          {t('page.refactor.autoFix.confirm', { count })}
        </span>
        <button
          type="button"
          disabled={applying}
          onClick={() => {
            setConfirming(false);
            onConfirm();
          }}
          style={{ background: 'rgb(var(--zh-warning))' }}
          className="px-3 py-1.5 rounded-full text-xs font-semibold text-white border-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {applying ? t('page.refactor.scanning') : t('page.refactor.autoFix.confirmYes')}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="text-[11px] text-zh-muted hover:text-zh-ink-2 cursor-pointer bg-transparent border-none"
        >
          {t('page.refactor.autoFix.cancel')}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={applying}
      onClick={() => setConfirming(true)}
      style={{ background: 'rgb(var(--zh-warning))' }}
      className="px-4 py-1.5 rounded-full text-xs font-semibold text-white border-none cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {applying ? t('page.refactor.scanning') : t('page.refactor.autoFix.button', { count })}
    </button>
  );
}

/**
 * 「撤销最近一次自动修复」：与 AutoFixButton 成对出现 —— 应用与撤销都不该是单向门。
 *
 * 撤销入口来自磁盘 manifest（跨会话有效），因此用户隔天回来仍能撤销；
 * 没有可撤销备份时不渲染（不制造无效按钮）。
 */
export function AutoFixUndoBar({
  entry,
  undoing,
  onUndo,
}: {
  entry: RefactorAutoFixBackupEntryData;
  undoing: boolean;
  onUndo: () => void;
}) {
  const t = useT();
  const when = entry.createdAt ? entry.createdAt.slice(0, 19).replace('T', ' ') : '-';
  return (
    <div className="flex items-center gap-2 shrink-0">
      <span className="text-[11px] text-zh-muted max-w-[260px]">
        {t('page.refactor.autoFix.undoAvailable', { count: entry.fileCount, time: when })}
      </span>
      <button
        type="button"
        disabled={undoing}
        onClick={onUndo}
        className="px-3 py-1.5 rounded-full text-xs font-semibold border border-zh-border text-zh-ink-2 bg-transparent cursor-pointer hover:bg-zh-panel disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {undoing ? t('page.refactor.autoFix.undoBusy') : t('page.refactor.autoFix.undoButton')}
      </button>
    </div>
  );
}

function SmellRow({
  smell,
  onCopy,
}: {
  smell: Smell;
  onCopy: () => void;
}) {
  const t = useT();
  const issue = refactorSmellToAiIssue(smell.location.filePath, smell);
  /** 域展示名：进核实的群名，用导航栏同一份文案（术语只在一个地方定义） */
  const domainLabel = t('nav.refactor');
  return (
    <BounceCard className="flex items-start gap-3 p-3 rounded-lg bg-zh-panel">
      <span
        className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white shrink-0 mt-0.5"
        style={{ background: SEVERITY_COLORS[smell.severity] || 'rgb(var(--zh-muted))' }}
      >
        {t(SEVERITY_LABELS[smell.severity] || smell.severity)}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-[11px] text-zh-muted font-mono truncate">
          {smell.location.filePath}
          {smell.location.line ? `:${smell.location.line}` : ''}
        </p>
        <p className="text-xs text-zh-ink-2 mt-0.5">{smell.message}</p>
        <p className="text-xs mt-1 text-info-700">
          {t('page.refactor.suggestion', { suggestion: smell.suggestion.description })}
        </p>
      </div>
      {/* 核实与复制并列：不信这条结论就点核实让多家交叉验证，确定要改就复制给 AI */}
      <VerifySingleIssueButton
        issue={issue}
        domainLabel={domainLabel}
        className="shrink-0 mt-0.5"
      />
      <CopyToAiButton className="shrink-0" onClick={onCopy} />
    </BounceCard>
  );
}

export function SmellGroupPanel({
  group,
  onCopyGroup,
  onCopyItem,
}: {
  group: SmellGroup;
  onCopyGroup: () => void;
  onCopyItem: (smell: Smell) => void;
}) {
  const t = useT();
  const issues = group.items.map((smell) => refactorSmellToAiIssue(smell.location.filePath, smell));
  return (
    <ResultCard variant="score">
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <span className="px-2 py-0.5 rounded text-xs font-semibold text-white bg-info-600 shrink-0">
            {t(group.label)}
          </span>
          <span className="text-xs text-zh-muted shrink-0">
            {t('page.refactor.smellCount', { count: group.items.length })}
          </span>
          {group.technique && group.technique !== group.label ? (
            <span className="text-[11px] text-zh-muted bg-zh-panel px-2 py-0.5 rounded truncate">
              {group.technique}
            </span>
          ) : null}
        </div>
        {/* 核实放在「全部复制」左边：两者都是对整类的动作，
            先核实（这些真的成立吗）再复制（怎么改）符合决策顺序 */}
        <VerifyActionsRow
          issues={issues}
          title={t(group.label)}
          domainLabel={t('nav.refactor')}
          onCopyAll={onCopyGroup}
        />
      </div>
      <div className="flex flex-col gap-2">
        {group.items.map((smell) => (
          <SmellRow key={smell.id} smell={smell} onCopy={() => onCopyItem(smell)} />
        ))}
      </div>
    </ResultCard>
  );
}

/** 文件级优先级徽标样式（critical/high/medium/low） */
const PRIORITY_STYLE: Record<string, { key: string; fallback: string; bg: string }> = {
  critical: {
    key: 'page.refactor.priority.critical',
    fallback: '紧急',
    bg: 'rgb(var(--zh-danger))',
  },
  high: { key: 'page.refactor.priority.high', fallback: '高', bg: 'rgb(var(--zh-warning))' },
  medium: { key: 'page.refactor.priority.medium', fallback: '中', bg: 'rgb(var(--zh-info))' },
  low: { key: 'page.refactor.priority.low', fallback: '低', bg: 'rgb(var(--zh-muted))' },
};

/** 明细空态：卡片数字与明细子集本应同源，为空时必须显式说明而不是留白 */
function DetailEmpty() {
  const t = useT();
  return (
    <p className="text-xs text-zh-muted py-2">
      {t('page.refactor.detail.empty', { defaultValue: '该分类下暂无明细' })}
    </p>
  );
}

/**
 * 「代码异味」统计卡明细：跨规则平铺全部异味。
 *
 * 与下方「按类型分组」面板是两种视角（全量流水 vs 分类聚合），故不复用
 * `SmellGroupPanel`，只复用 `SmellRow` 保证单条样式一致。
 *
 * 受 `MAX_DETAIL_SMELLS` 截断：单卡明细是手风琴内联渲染，异味量大时（自家库
 * 实测可达数千条）全量铺开会拖死 8GB 机器，且下方分组面板才是浏览全量的入口。
 * 截断时必须显式告知「只显示前 N 条」，不能悄悄少渲染。
 */
const MAX_DETAIL_SMELLS = 200;

export function SmellDetailList({
  items,
  onCopyItem,
}: {
  items: Smell[];
  onCopyItem: (smell: Smell) => void;
}) {
  const t = useT();
  if (items.length === 0) return <DetailEmpty />;
  const shown = items.slice(0, MAX_DETAIL_SMELLS);
  return (
    <div className="flex flex-col gap-2">
      {shown.map((smell, i) => (
        <SmellRow
          // 跨文件平铺后 smell.id 不保证唯一（检测器按单文件生成）⇒ 补位置与序号
          key={`${smell.location.filePath}:${smell.location.line}:${smell.ruleId}:${i}`}
          smell={smell}
          onCopy={() => onCopyItem(smell)}
        />
      ))}
      {items.length > shown.length ? (
        <p className="text-xs text-zh-muted pt-1">
          {t('page.refactor.detail.truncated', {
            defaultValue: '仅显示前 {{shown}} 条，完整清单见下方「重构问题（按类型分组）」',
            shown: shown.length,
            total: items.length,
          })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * 「需重构文件 / 高优先级」统计卡明细：**一张卡**，与「重构问题（按类型分组）」
 * 的分类卡同形 —— 头部左侧是分类徽标 + 文件数，右侧「全部复制到 AI」，
 * 卡片内是文件行（优先级 + 路径 + 异味数 + 可维护性）。
 *
 * 复制是整表一次：一个文件条目 = 该文件要重构，复制内容是**所有文件的所有
 * 异味**（只给路径 AI 不知道改哪里）。不做逐行复制 —— 明细动辄上百行，
 * 逐个点不现实。
 */
export function RefactorFileDetailList({
  files,
  label,
  onCopyAll,
}: {
  files: RefactorFile[];
  /** 卡片头部徽标文案（来自统计卡标题：需重构文件 / 高优先级） */
  label: string;
  onCopyAll: (files: readonly RefactorFile[]) => void;
}) {
  const t = useT();
  if (files.length === 0) return <DetailEmpty />;
  return (
    <ResultCard variant="score">
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <span className="px-2 py-0.5 rounded text-xs font-semibold text-white bg-info-600 shrink-0">
            {label}
          </span>
          <span className="text-xs text-zh-muted shrink-0">
            {t('page.refactor.fileCount', { count: files.length })}
          </span>
        </div>
        <CopyAllToAiButton onClick={() => onCopyAll(files)} />
      </div>
      <div className="flex flex-col gap-2">
        {files.map((file) => {
          const priority = PRIORITY_STYLE[file.refactorPriority] ?? PRIORITY_STYLE.low;
          return (
            <div key={file.filePath} className="flex items-center gap-3 p-3 rounded-lg bg-zh-panel">
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white shrink-0"
                style={{ background: priority.bg }}
              >
                {t(priority.key, { defaultValue: priority.fallback })}
              </span>
              <p className="flex-1 min-w-0 text-[11px] text-zh-muted font-mono truncate">
                {file.filePath}
              </p>
              <span className="text-xs text-zh-ink-2 shrink-0">
                {t('page.refactor.smellCount', { count: file.totalSmells })}
              </span>
              <span className="text-[11px] text-zh-muted shrink-0">
                {t('page.refactor.maintainability', { defaultValue: '可维护性' })}
                {file.maintainabilityScore}
              </span>
            </div>
          );
        })}
      </div>
    </ResultCard>
  );
}
