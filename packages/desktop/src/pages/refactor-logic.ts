import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '@zh/i18n';
import {
  runRefactor,
  applyRefactorFixes,
  listRefactorAutoFixBackups,
  restoreRefactorAutoFix,
} from '../services/engineApi';
import type { RefactorReportData, RefactorAutoFixBackupEntryData } from '../types/electron';
import { useToast } from '../components/ui/Toast';
import { copyIssuesToAi, type AiFixIssue } from '../utils/copyToAi';
import { useDailyAutoCheck } from '../hooks/useDailyAutoCheck';
import { useDomainRunState } from './domain-run-state';
import { isCancelledError } from '../services/cancel-error';

/** 单个代码异味条目（与 @zh/refactor 报告结构对齐） */
export type Smell = RefactorReportData['files'][number]['smells'][number];

/** 单个文件的重构条目（含异味列表、可维护性分与文件级优先级） */
export type RefactorFile = RefactorReportData['files'][number];

/** 按 ruleId 聚合后的一个分类 */
export interface SmellGroup {
  ruleId: string;
  label: string;
  technique: string;
  items: Smell[];
}

/** ruleId → 分类名 i18n 键（与 @zh/refactor 检测器描述一致） */
const RULE_LABELS: Record<string, string> = {
  'long-method': 'page.refactor.smell.longMethod',
  'oversized-file': 'page.refactor.smell.oversizedFile',
  'long-parameter-list': 'page.refactor.smell.longParameterList',
  'mixed-responsibilities': 'page.refactor.smell.mixedResponsibilities',
  'deep-nesting': 'page.refactor.smell.deepNesting',
  'duplicated-code': 'page.refactor.smell.duplicatedCode',
  'callback-hell': 'page.refactor.smell.callbackHell',
  'shotgun-surgery': 'page.refactor.smell.shotgunSurgery',
  'data-class': 'page.refactor.smell.dataClass',
  'oversized-component': 'page.refactor.smell.oversizedComponent',
  'god-object': 'page.refactor.smell.godObject',
  'large-class': 'page.refactor.smell.largeClass',
  'feature-envy': 'page.refactor.smell.featureEnvy',
  'inappropriate-intimacy': 'page.refactor.smell.inappropriateIntimacy',
  'middle-man': 'page.refactor.smell.middleMan',
  'message-chains': 'page.refactor.smell.messageChains',
  'refused-bequest': 'page.refactor.smell.refusedBequest',
  'lazy-class': 'page.refactor.smell.lazyClass',
  'switch-statement': 'page.refactor.smell.switchStatement',
  'data-clumps': 'page.refactor.smell.dataClumps',
  'primitive-obsession': 'page.refactor.smell.primitiveObsession',
};

const SEVERITY_ORDER: Record<string, number> = { error: 0, warning: 1, info: 2 };

export function groupSmellsByRule(files: RefactorReportData['files']): SmellGroup[] {
  const map = new Map<string, SmellGroup['items']>();
  for (const file of files) {
    for (const smell of file.smells) {
      const items = map.get(smell.ruleId) ?? [];
      items.push(smell);
      map.set(smell.ruleId, items);
    }
  }
  return Array.from(map.entries(), ([ruleId, items]) => {
    const first = items[0];
    // 同一 ruleId 下手法可能不止一种：duplicated-code 会按重复区形态分流为
    // 「提取公共函数 / 收敛共享类型 / 上提共享常量 / 提取共用组件」四种。
    // 只取第一条会把整个分组标成其中一种，用户照着做会发现对不上——
    // 多于一种手法时不展示具体手法（标题已是 i18n 分类名，足够定位）。
    const techniques = new Set(items.map((s) => s.suggestion.type).filter(Boolean));
    return {
      ruleId,
      label: RULE_LABELS[ruleId] ?? first.suggestion.type ?? ruleId,
      technique: techniques.size === 1 ? first.suggestion.type : '',
      items: items.sort(
        (a, b) =>
          (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
          (a.location?.line ?? 0) - (b.location?.line ?? 0),
      ),
    };
  }).sort(
    (a, b) =>
      b.items.length - a.items.length ||
      (SEVERITY_ORDER[a.items[0].severity] ?? 9) - (SEVERITY_ORDER[b.items[0].severity] ?? 9),
  );
}

export const SEVERITY_COLORS: Record<string, string> = {
  error: 'rgb(var(--zh-danger))',
  warning: 'rgb(var(--zh-warning))',
  info: 'rgb(var(--zh-info))',
};
export const SEVERITY_LABELS: Record<string, string> = {
  error: 'page.refactor.severity.error',
  warning: 'page.refactor.severity.warning',
  info: 'severity.info',
};

/**
 * 重构异味 → AI 修复/核实问题条目。
 *
 * 导出（而非只作 `useCopyToAi` 内部闭包）：结果页的「多Agent核实」必须看到
 * 与「复制到AI」逐字相同的内容 —— 两份映射会漂移，届时用户面对同一个异味
 * 会看到两种不同的说法，不知道该信哪一个。
 */
export function refactorSmellToAiIssue(filePath: string, smell: Smell): AiFixIssue {
  return {
    source: t('page.refactor.source'),
    ruleId: smell.ruleId,
    severity: SEVERITY_LABELS[smell.severity] ? t(SEVERITY_LABELS[smell.severity]) : smell.severity,
    file: filePath,
    line: smell.location?.line,
    message: smell.message,
    suggestion: smell.suggestion.description,
    domain: 'refactor',
  };
}

/** 复制重构问题到 AI：构建提示词并写入剪贴板 */
export function useCopyToAi(projectPath: string) {
  const { toast } = useToast();
  const copyIssues = useCallback(
    (issues: AiFixIssue[]) => copyIssuesToAi(projectPath, toast, issues),
    [projectPath, toast],
  );
  const toAiIssue = refactorSmellToAiIssue;
  const copyToAi = useCallback(
    (filePath: string, smell: Smell) => copyIssues([toAiIssue(filePath, smell)]),
    [copyIssues],
  );
  const copyGroupToAi = useCallback(
    (group: SmellGroup) =>
      copyIssues(group.items.map((smell) => toAiIssue(smell.location.filePath, smell))),
    [copyIssues],
  );
  // 文件清单整表复制（「需重构文件 / 高优先级」明细的「全部复制到AI」）：
  // 一个文件条目代表「这个文件要重构」，复制内容是该文件下的全部异味
  // （引擎只输出有异味的文件，故 smells 必非空）
  const copyFilesToAi = useCallback(
    (files: readonly RefactorFile[]) =>
      copyIssues(
        files.flatMap((file) => file.smells.map((smell) => toAiIssue(file.filePath, smell))),
      ),
    [copyIssues],
  );
  return { copyToAi, copyGroupToAi, copyFilesToAi };
}

/** 重构扫描执行：loading/进度来自任务中心，状态 + 手动扫描（防重入） */
export function useRefactorScan(projectPath: string) {
  const [report, setReport] = useState<RefactorReportData | null>(null);
  const [error, setError] = useState('');
  const scanningRef = useRef(false);
  const runState = useDomainRunState('refactor', projectPath);
  const handleScan = useCallback(async () => {
    if (!projectPath) {
      setError(t('page.refactor.addProjectFirst'));
      return;
    }
    if (scanningRef.current) return;
    scanningRef.current = true;
    setError('');
    try {
      const result = await runRefactor(projectPath);
      setReport(result);
    } catch (e: unknown) {
      // 用户点「停止」不是失败：不写错误横幅
      if (isCancelledError(e)) return;
      const msg = e instanceof Error ? e.message : String(e);
      setError(t('page.refactor.scanFailed', { message: msg }));
    } finally {
      scanningRef.current = false;
    }
  }, [projectPath, t]);
  return { ...runState, report, error, handleScan };
}

/** 按 ruleId 分类聚合 + 当前选中分类 */
export function useSmellGroups(report: RefactorReportData | null) {
  const [activeRuleId, setActiveRuleId] = useState('');
  const groups = useMemo(() => (report ? groupSmellsByRule(report.files) : []), [report]);
  const activeGroup = useMemo(
    () => groups.find((g) => g.ruleId === activeRuleId) ?? groups[0] ?? null,
    [groups, activeRuleId],
  );
  useEffect(() => {
    if (groups.length === 0) {
      setActiveRuleId('');
    } else if (!groups.some((g) => g.ruleId === activeRuleId)) {
      setActiveRuleId(groups[0].ruleId);
    }
  }, [groups, activeRuleId]);
  return { activeRuleId, setActiveRuleId, groups, activeGroup };
}

/**
 * 重构页全部状态与副作用：扫描、每日自动检查、复制到 AI。
 *
 * 注意：**分类聚合（`useSmellGroups`）故意不在这里做**。
 * 这里能拿到的只有内存 `report`，而页面真正渲染的可能是落盘读回的完整报告
 * （`detailReport = report ?? savedReport`）。早先在这里聚合，导致「重开页面 →
 * 报告读回来了，但 groups 仍按 null 算」⇒ 分类 tab 全消失、只剩「暂无重构异味」。
 * 聚合必须由页面拿 `detailReport` 调用，见 RefactorPage。
 */
/**
 * 一键应用自动修复：调用主进程（子进程内扫描→生成补丁→备份→写盘），
 * 成功后自动重扫让页面反映改动。
 *
 * 与「复制到 AI」同类交互（都是把修复动作交给用户触发），差别是本动作
 * **直接改文件**——因此后端先备份到 `.zhshield/backups/refactor-autofix-<时间戳>/`，
 * 结果回执里带 `backupDir`，用户可整目录回滚。
 */
/** Toast 句柄类型（从 useToast 推导，避免另开一个"真相源"） */
type ToastFn = ReturnType<typeof useToast>['toast'];

/** 应用自动修复的落点：把一次「应用」的所有分支收在一处，便于主 hook 保持短小 */
async function performAutoFixApply(params: {
  projectPath: string;
  toast: ToastFn;
  refreshUndo: () => Promise<void>;
  rescan: () => Promise<void> | void;
}): Promise<void> {
  const { projectPath, toast, refreshUndo, rescan } = params;
  try {
    const result = await applyRefactorFixes(projectPath);
    if (!result.applied || result.fixCount === 0) {
      toast(result.message ?? t('page.refactor.autoFix.none'), 'info');
      return;
    }
    toast(
      t('page.refactor.autoFix.result', { fixed: result.fixed, backup: result.backupDir ?? '-' }),
      'success',
    );
    await refreshUndo();
    await rescan();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    toast(t('page.refactor.autoFix.failed', { message: msg }), 'error');
  }
}

/**
 * 撤销最近一次自动修复：调主进程按备份恢复（幂等 + 逐字节校验），随后重扫。
 *
 * 撤销是写盘动作，与「应用」同等对待：失败必须让用户看到原因，不能静默。
 */
async function performAutoFixUndo(params: {
  projectPath: string;
  backupDir: string;
  toast: ToastFn;
  refreshUndo: () => Promise<void>;
  rescan: () => Promise<void> | void;
}): Promise<void> {
  const { projectPath, backupDir, toast, refreshUndo, rescan } = params;
  try {
    const result = await restoreRefactorAutoFix(projectPath, backupDir);
    if (result.ok) {
      toast(
        t('page.refactor.autoFix.undoSuccess', { count: result.restoredFiles.length }),
        'success',
      );
    } else {
      toast(t('page.refactor.autoFix.undoFailed', { message: result.message }), 'error');
    }
    await refreshUndo();
    await rescan();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    toast(t('page.refactor.autoFix.undoFailed', { message: msg }), 'error');
  }
}

export function useRefactorAutoFix(
  projectPath: string,
  rescan: () => Promise<void> | void,
): {
  applying: boolean;
  applyAutoFix: () => Promise<void>;
  undo: RefactorAutoFixBackupEntryData | null;
  undoing: boolean;
  undoAutoFix: () => Promise<void>;
} {
  const { toast } = useToast();
  const [applying, setApplying] = useState(false);
  const [undo, setUndo] = useState<RefactorAutoFixBackupEntryData | null>(null);
  const [undoing, setUndoing] = useState(false);

  /** 读取最近一次仍可撤销的备份（撤销入口来自磁盘 manifest，跨会话有效） */
  const refreshUndo = useCallback(async () => {
    if (!projectPath) {
      setUndo(null);
      return;
    }
    try {
      const list = await listRefactorAutoFixBackups(projectPath);
      setUndo(list[0] ?? null);
    } catch {
      // 列不出备份不是致命错误：撤销入口消失，但页面照常可用
      setUndo(null);
    }
  }, [projectPath]);

  useEffect(() => {
    void refreshUndo();
  }, [refreshUndo]);

  const applyAutoFix = useCallback(async () => {
    if (!projectPath || applying) return;
    setApplying(true);
    try {
      await performAutoFixApply({ projectPath, toast, refreshUndo, rescan });
    } finally {
      setApplying(false);
    }
  }, [projectPath, applying, toast, rescan, refreshUndo]);

  const undoAutoFix = useCallback(async () => {
    if (!projectPath || !undo || undoing) return;
    setUndoing(true);
    try {
      await performAutoFixUndo({
        projectPath,
        backupDir: undo.backupDir,
        toast,
        refreshUndo,
        rescan,
      });
    } finally {
      setUndoing(false);
    }
  }, [projectPath, undo, undoing, toast, rescan, refreshUndo]);

  return { applying, applyAutoFix, undo, undoing, undoAutoFix };
}

export function useRefactorPage(projectPath: string) {
  const { copyToAi, copyGroupToAi, copyFilesToAi } = useCopyToAi(projectPath);
  const scan = useRefactorScan(projectPath);
  const { applying, applyAutoFix, undo, undoing, undoAutoFix } = useRefactorAutoFix(
    projectPath,
    scan.handleScan,
  );
  const { lastAutoAt } = useDailyAutoCheck(
    'refactor',
    projectPath,
    () => void scan.handleScan(),
    'refactor',
  );
  return {
    ...scan,
    lastAutoAt,
    copyToAi,
    copyGroupToAi,
    copyFilesToAi,
    applying,
    applyAutoFix,
    undo,
    undoing,
    undoAutoFix,
  };
}
