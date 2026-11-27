/**
 * 修复验收：判定「一次改动是否真的把某处问题修好了」。
 *
 * ── 为什么不能直接比 fingerprint ──────────────────────────
 * 现有 `fingerprint` 形如 `${ruleId}:${file}:${line}`（见 @zh/shared output-mappers），
 * 含行号。实测（2026-11-23 受控工程）：
 *
 *   · 同一缺陷、同一路径，仅在重复块上方插入 2 行 import → 指纹 :2:1 变 :4:1
 *   · 因此「比对指纹集合」会把「只挪动了行号、缺陷仍在」判成已修复
 *   · 反过来，AI 修复常伴随行号变动，真修也可能产出「旧指纹消失 + 新指纹出现」
 *     而被判成未修复 —— 两种方向都错
 *
 * 仓库内已有两处踩过同一坑并定下了口径，本模块沿用、不另造：
 *   · auto-fix-verify.ts：「诊断键不含行列（避免编辑造成行/列漂移被误判新增）」
 *   · baseline.ts：按 (文件, 规则) 计数，不追踪行列
 *
 * ── 口径：按 (文件, 规则) 的**计数**比对 ──────────────────
 * 对每个 (file, rule) 取「条目数」，比较修复前后：
 *   · 计数下降 → 该组有进展；降到 0 → 该组已消除
 *   · 计数不变 → 该组未消除（无论行号怎么漂移、代码怎么改，缺陷条数没少）
 *   · 计数上升 → 该组恶化（改动引入了新问题）
 *
 * 这天然免疫行号位移与重复指纹：430 条 issue 只有 395 个唯一指纹（实测），
 * 计数法不关心指纹是否唯一，只关心条数。
 *
 * ── 何时必须拒绝下结论（fail-closed）──────────────────────
 * 验收的生命线是「说已修复就真的已修复」。以下情况返回 inconclusive 而不是 passed：
 *   · 报告缺 skippedFiles 记录 —— 无法证明「文件被扫过」，缺席不能反证已修复
 *   · 目标文件出现在 skippedFiles —— 该文件没被检测，任何缺席都无意义
 *   · 修复后的扫描覆盖率为 0 或骤降 —— 扫描没跑起来，不是问题消失了
 */

import { relative } from 'node:path';
import type { RefactorReport } from './types';

/** 验收目标：要判定「是否已修好」的具体问题 */
export interface AcceptanceTarget {
  /** 相对 projectRoot 的文件路径（POSIX 分隔符）；接受绝对路径，内部归一 */
  file: string;
  /** 规则 id，如 `duplicated-code` */
  ruleId: string;
}

/**
 * 验收结论：
 *  · `fixed`        — 目标 (文件, 规则) 计数降到 0，且本次扫描可证覆盖到该文件
 *  · `improved`     — 计数下降但未清零（部分修复）
 *  · `unresolved`   — 计数未下降（含行号位移、改函数名等「看起来改了但没修」）
 *  · `regressed`    — 计数上升
 *  · `inconclusive` — 证据不足，拒绝下结论（覆盖率不足 / 文件未检测 / 缺记录）
 */
export type AcceptanceVerdict =
  | 'fixed'
  | 'improved'
  | 'unresolved'
  | 'regressed'
  | 'inconclusive';

/** 单目标的验收结果 */
export interface AcceptanceResult {
  verdict: AcceptanceVerdict;
  target: AcceptanceTarget;
  /** 归一后的相对路径 */
  file: string;
  ruleId: string;
  /** 修复前该 (文件, 规则) 的条目数 */
  before: number;
  /** 修复后该 (文件, 规则) 的条目数 */
  after: number;
  /** 面向人和 AI 的一句话结论（中文，可直接展示） */
  reason: string;
}

/** 整体验收回执 */
export interface AcceptanceReport {
  /**
   * 判定模式：
   *  · `target` — 指定了目标，`passed` 表示「全部目标都已修复」
   *  · `trend`  — 未指定目标，`passed` 只表示「没有恶化、没有证据不足」，
   *              **不代表任何问题已被修复**。两者语义不同，消费方必须据此措辞，
   *              否则会把「今天没变得更糟」误读成「修好了」。
   */
  mode: 'target' | 'trend';
  /** target 模式：全部目标均 fixed；trend 模式：无 regressed 且无 inconclusive */
  passed: boolean;
  /** 逐目标结论 */
  results: AcceptanceResult[];
  /** 汇总计数，便于 CI 直接断言 */
  summary: {
    total: number;
    fixed: number;
    improved: number;
    unresolved: number;
    regressed: number;
    inconclusive: number;
  };
  /** 本次比对所用的口径说明，避免消费方误以为在看行号级结果 */
  basis: string;
  /**
   * 引擎提供的额外证据（覆盖率、不可用文件），供上层展示「为什么不确定」。
   * 没有该类证据时为 undefined（不写空对象，便于消费方区分「无」与「空」）。
   */
  evidence?: {
    beforeScannedFiles: number;
    afterScannedFiles: number;
    beforeSkippedFiles: string[] | undefined;
    afterSkippedFiles: string[] | undefined;
  };
}

/** 覆盖率下降到该比例以下视为「扫描没真正跑起来」，不作数 */
const MIN_COVERAGE_RATIO = 0.5;

function normalizePath(file: string, projectRoot: string): string {
  const rel = file.startsWith('/') || /^[A-Za-z]:/.test(file) ? relative(projectRoot, file) : file;
  return rel.replace(/\\/g, '/');
}

/**
 * 把报告压成 `(相对文件路径, 规则) -> 条目数` 的计数表。
 *
 * 与 baseline.ts 的 `countSmellsByFileAndRule` 同构（但这里直接产出拼接键，
 * 便于当作哈希表用）；刻意不引入行列信息，理由见文件头。
 */
export function countByFileAndRule(
  report: RefactorReport,
  projectRoot: string = report.projectRoot,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const fileReport of report.files) {
    const rel = normalizePath(fileReport.filePath, projectRoot);
    for (const smell of fileReport.smells) {
      const key = `${rel}\u0000${smell.ruleId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/** 判断某文件是否「已确认被扫描过」；返回 null 表示无从判断 */
function scanEvidence(
  report: RefactorReport,
  rel: string,
  projectRoot: string,
): { scanned: boolean; why: string } | null {
  const skipped = report.skippedFiles;
  // 历史报告没有该字段：无法证明扫过，也不能反证没扫过 → 不下结论
  if (!Array.isArray(skipped)) {
    return null;
  }
  const skippedNorm = new Set(skipped.map((f) => normalizePath(f, projectRoot)));
  if (skippedNorm.has(rel)) {
    return { scanned: false, why: '文件解析失败，本次未被实际检测' };
  }
  // skippedFiles 有记录 = 引擎该报的失败都报了；不在其中即视为已检测
  // （无异味文件不进 report.files，是引擎既有行为，不能当作未扫描）
  return { scanned: true, why: '' };
}

/** 覆盖率是否可信：after 覆盖文件数相对 before 不得腰斩 */
function coverageTrustworthy(before: RefactorReport, after: RefactorReport): string | null {
  const b = before.scannedFiles;
  const a = after.scannedFiles;
  if (b <= 0) return null; // 基线本就没扫到东西，不拿它当标尺
  if (a <= 0) return '修复后扫描覆盖文件数为 0，扫描未真正执行';
  if (a / b < MIN_COVERAGE_RATIO) {
    return `修复后扫描覆盖文件数由 ${b} 降至 ${a}（低于 ${MIN_COVERAGE_RATIO * 100}%），扫描范围异常`;
  }
  return null;
}

/**
 * 比对修复前后两份重构报告，判定每个目标是否已修好。
 *
 * @param before  改动前的报告
 * @param after   改动后的报告
 * @param targets 要验收的目标列表；为空时对两份报告中出现的全部 (文件, 规则) 求解
 *               （即「整体趋势」模式，passed 语义为「没有任何一组恶化」）
 * @param projectRoot 项目根，用于归一绝对路径；缺省用 after.projectRoot
 */
/** 单个目标的判定上下文：两份计数表、根目录与「覆盖是否可信」的结论 */
interface EvalContext {
  beforeCounts: Map<string, number>;
  afterCounts: Map<string, number>;
  root: string;
  coverageIssue: string | null;
  /** 改动后的报告：用于证明目标文件是否真的被扫过 */
  after: RefactorReport;
}

/**
 * 判定单个目标是否修好。
 *
 * 判定顺序即优先级，逐条早退：
 *   1. 扫描覆盖不可信 → 任何结论都不成立；
 *   2. 目标文件没被证明扫过 → 不能反证「已修复」；
 *   3. 计数比对 —— 唯一可靠的信号。
 */
function evaluateTarget(target: AcceptanceTarget, ctx: EvalContext): AcceptanceResult {
  const rel = normalizePath(target.file, ctx.root);
  const key = `${rel}\u0000${target.ruleId}`;
  const beforeCount = ctx.beforeCounts.get(key) ?? 0;
  const afterCount = ctx.afterCounts.get(key) ?? 0;
  const base = { target, file: rel, ruleId: target.ruleId, before: beforeCount, after: afterCount };

  // 1) 扫描覆盖不可信 → 任何结论都不成立
  if (ctx.coverageIssue) {
    return { ...base, verdict: 'inconclusive', reason: ctx.coverageIssue };
  }

  // 2) 目标文件是否被证明扫过（只需在 after 中成立；before 缺失只能说明改动前就没有）
  const evidenceForFile = scanEvidence(ctx.after, rel, ctx.root);
  if (evidenceForFile === null) {
    return {
      ...base,
      verdict: 'inconclusive',
      reason: '报告未记录 skippedFiles，无法证明该文件已被扫描，拒绝判定为已修复',
    };
  }
  if (!evidenceForFile.scanned) {
    return { ...base, verdict: 'inconclusive', reason: evidenceForFile.why };
  }

  // 3) 计数比对：唯一可靠的信号
  return compareCounts(base, beforeCount, afterCount);
}

/** 计数比对的三档：归零=已修复、减少=部分改善、增加=恶化、持平=仍存在 */
function compareCounts(
  base: Omit<AcceptanceResult, 'verdict' | 'reason'>,
  beforeCount: number,
  afterCount: number,
): AcceptanceResult {
  if (beforeCount === 0 && afterCount === 0) {
    return {
      ...base,
      verdict: 'unresolved',
      reason: '改动前后均无该问题记录，目标可能已失效（文件改名/规则下线），请核对目标',
    };
  }
  if (afterCount === 0) {
    return {
      ...base,
      verdict: 'fixed',
      reason: `该规则在此文件的条目由 ${beforeCount} 降至 0`,
    };
  }
  if (afterCount < beforeCount) {
    return {
      ...base,
      verdict: 'improved',
      reason: `条目由 ${beforeCount} 降至 ${afterCount}，仍有残留`,
    };
  }
  if (afterCount > beforeCount) {
    return {
      ...base,
      verdict: 'regressed',
      reason: `条目由 ${beforeCount} 升至 ${afterCount}，改动引入了新问题`,
    };
  }
  return {
    ...base,
    verdict: 'unresolved',
    reason: `条目数仍为 ${afterCount}（行号变动不影响本判定，问题未消除）`,
  };
}

/** 未指定目标时，把两份报告里出现的全部 (文件, 规则) 作为待验目标 */
function unionTargets(
  beforeCounts: Map<string, number>,
  afterCounts: Map<string, number>,
): AcceptanceTarget[] {
  return [...new Set([...beforeCounts.keys(), ...afterCounts.keys()])]
    .map((key) => {
      const [file = '', ruleId = ''] = key.split('\u0000');
      return { file, ruleId };
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.ruleId.localeCompare(b.ruleId));
}

export function evaluateAcceptance(
  before: RefactorReport,
  after: RefactorReport,
  targets: readonly AcceptanceTarget[] = [],
  projectRoot: string = after.projectRoot,
): AcceptanceReport {
  const root = projectRoot || after.projectRoot;
  const beforeCounts = countByFileAndRule(before, root);
  const afterCounts = countByFileAndRule(after, root);
  const resolvedTargets =
    targets.length > 0 ? [...targets] : unionTargets(beforeCounts, afterCounts);

  const evidence = {
    beforeScannedFiles: before.scannedFiles,
    afterScannedFiles: after.scannedFiles,
    beforeSkippedFiles: before.skippedFiles,
    afterSkippedFiles: after.skippedFiles,
  };

  const ctx: EvalContext = {
    beforeCounts,
    afterCounts,
    root,
    coverageIssue: coverageTrustworthy(before, after),
    after,
  };
  const results = resolvedTargets.map((target) => evaluateTarget(target, ctx));

  const summary = {
    total: results.length,
    fixed: results.filter((r) => r.verdict === 'fixed').length,
    improved: results.filter((r) => r.verdict === 'improved').length,
    unresolved: results.filter((r) => r.verdict === 'unresolved').length,
    regressed: results.filter((r) => r.verdict === 'regressed').length,
    inconclusive: results.filter((r) => r.verdict === 'inconclusive').length,
  };

  // 目标模式：必须全 fixed。趋势模式（未指定目标）：允许改善，但不得恶化或不确定
  const mode: AcceptanceReport['mode'] = targets.length > 0 ? 'target' : 'trend';
  const passed =
    mode === 'target'
      ? summary.total > 0 && summary.fixed === summary.total
      : summary.regressed === 0 && summary.inconclusive === 0;

  return {
    mode,
    passed,
    results,
    summary,
    basis: '(文件, 规则) 条目计数比对，不含行列；行号位移与重复指纹不影响判定',
    ...(hasEvidence(evidence) ? { evidence } : {}),
  };
}

function hasEvidence(e: NonNullable<AcceptanceReport['evidence']>): boolean {
  return (
    e.beforeScannedFiles !== e.afterScannedFiles ||
    e.beforeSkippedFiles !== undefined ||
    e.afterSkippedFiles !== undefined
  );
}
