/**
 * 诊断载荷的裁剪与条目分类（MCP 侧的纯函数）。
 *
 * 这一组只处理「已经读到的诊断 JSON 该怎么瘦身、怎么分类」，
 * 不碰文件系统也不起子进程 —— 从 `zhshield-mcp.ts` 抽出来是为了让
 * 主文件回到门禁行数内，同时让这些口径能被单独断言。
 */
import { t } from '@zh/i18n';

/**
 * 大型项目一次体检可产生数百条条目（如 refactor 结构性异味），全量返回会
 * 占用 AI 上下文并挤掉用户自己的代码，故默认只返回 severity 最高的若干条。
 */
export const DEFAULT_ISSUE_LIMIT = 50;

const SEVERITY_RANK: Readonly<Record<string, number>> = { error: 0, warning: 1, info: 2 };

/** 未知严重度排最后，与 info 同级 */
export function severityRank(issue: Record<string, unknown>): number {
  return typeof issue.severity === 'string' ? (SEVERITY_RANK[issue.severity] ?? 3) : 3;
}

// ─── toolError 与 finding 分离 ───────────────────────────────
// 两类工具执行报错都不该混入 issues 主列表（会污染 AI 的输入信号），
// 单独归入 toolErrors 通道：
// 1. ruleId 含 `.external.`：外部工具（trivy/依赖审计等）的运行状态乃至报错原文；
// 2. issue.toolError === true：内置扫描工具执行失败（如 dep-cruiser/eslint 报错），
//    由 zh-diagnostics-normalize 打标——2026-10-28 对账实证：仅按 ruleId 过滤时
//    这类条目留在 issues 里且 toolErrors.count 恒为 0，两侧口径自相矛盾。
// 结构化分离的完整方案在 Tool Registry 落地后收口（阶段 3.3）。
export function isToolErrorEntry(issue: Record<string, unknown>): boolean {
  if (issue.toolError === true) return true;
  return typeof issue.ruleId === 'string' && issue.ruleId.includes('.external.');
}

/** 首次引导回退形态：从巡检报告包装里取出 issues 数组（非数组返回 undefined） */
export function extractReportIssues(
  report: Record<string, unknown> | undefined,
): ReadonlyArray<Record<string, unknown>> | undefined {
  const issues = report?.issues;
  return Array.isArray(issues) ? (issues as ReadonlyArray<Record<string, unknown>>) : undefined;
}

// ─── 诊断载荷裁剪 ────────────────────────────────────────────
// latest.json 的 files 段（逐文件问题计数）在 400+ 条 issue 的项目上占数百 KB，
// 而 AI 修复只消费 issues。整包返回会撑大 JSON-RPC 帧：实测 Codex 侧以
// "Incoming ACP data exceeds the configured 33554432 byte limit" 中断，
// Claude Code 侧虽能完成但会挤占大量上下文。
// 默认省略 files 段（可用 includeFiles 显式要回），超限时再按严重等级裁剪 issues。
const MAX_DIAGNOSTICS_BYTES = 512 * 1024;

/** 裁剪诊断 JSON：省略 files 段；仍超 MAX_DIAGNOSTICS_BYTES 则丢弃 info 并截断 */
export function trimDiagnostics(text: string, includeFiles: boolean): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return text;
  }
  if (includeFiles) return text;

  const { files, ...rest } = parsed;
  const omitted = Array.isArray(files) ? files.length : undefined;
  const trimmed = JSON.stringify({
    ...rest,
    ...(omitted === undefined ? {} : { _filesOmitted: omitted }),
  });
  if (Buffer.byteLength(trimmed, 'utf8') <= MAX_DIAGNOSTICS_BYTES) return trimmed;

  const all = Array.isArray(rest.issues) ? (rest.issues as Array<Record<string, unknown>>) : [];
  const kept = all.filter((issue) => issue.severity !== 'info').slice(0, 100);
  return JSON.stringify({
    ...rest,
    issues: kept,
    ...(omitted === undefined ? {} : { _filesOmitted: omitted }),
    _truncated: true,
    _totalIssues: all.length,
    hint: t('mcp.truncatedHint'),
  });
}

/** 过滤条件（工具与 resource 共用） */
export interface IssueQuery {
  severity?: string;
  category?: string;
  source?: string;
  limit?: number;
}

/**
 * 按条件过滤并排序 issues。
 *
 * 两条入口（`getIssues` 工具与 `issues-by-severity` resource）必须走同一套
 * 过滤链路：否则工具与 resource 对「同一条 issue」给出不一致的可见性，
 * AI 会在两边看到不同结论。
 */
export function applyIssueQuery(
  rawIssues: ReadonlyArray<Record<string, unknown>>,
  query: IssueQuery,
): { issues: Array<Record<string, unknown>>; toolErrors: Array<Record<string, unknown>>; total: number; truncated: boolean; capped: number } {
  // toolError 与 finding 分离：外部工具执行条目不进入 issues 主列表
  const toolErrors = rawIssues.filter(isToolErrorEntry);
  let issues = rawIssues.filter((i) => !isToolErrorEntry(i));
  if (query.severity) issues = issues.filter((i) => i.severity === query.severity);
  if (query.category) issues = issues.filter((i) => i.category === query.category);
  if (query.source) issues = issues.filter((i) => i.source === query.source);
  // error 优先、其次 warning、最后 info；toSorted 复制后排序（不改原数组），同等级保持原顺序（稳定排序）
  issues = issues.toSorted((a, b) => severityRank(a) - severityRank(b));
  const total = issues.length;
  const capped = query.limit ?? DEFAULT_ISSUE_LIMIT;
  const truncated = total > capped;
  if (truncated) issues = issues.slice(0, capped);
  return { issues, toolErrors, total, truncated, capped };
}
