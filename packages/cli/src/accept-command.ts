/**
 * `zhshield accept`：修复验收命令。
 *
 * 用法：zhshield accept --before <改动前报告> --after <改动后报告> [--target <file:ruleId>,...] [--dir <root>]
 *
 * 存在理由：AI 改完代码后，「是否真修好」目前靠人肉复查。本命令把
 * @zh/refactor 的 evaluateAcceptance 暴露给人和 Agent，给出可断言的判定：
 *   · exit 0 — 全部目标 fixed（或趋势模式无恶化）
 *   · exit 1 — 存在 unresolved / regressed / improved / inconclusive
 *
 * 两个刻意为之的设计：
 *  1. **inconclusive 一律按失败处理**。验收的价值在于「说修好就真修好」，
 *     证据不足时放行，等于把误判风险转嫁给用户。
 *  2. **退出码与 JSON 同时给出**。人看 reason，CI/Agent 读 verdict，两者同源，
 *     不会出现「命令行说通过、报告说没通过」的口径分裂。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateAcceptance } from '@zh/refactor';
import type { AcceptanceReport, AcceptanceTarget, RefactorReport } from '@zh/refactor';
import type { CLIOptions } from './cli-options';

/** 解析 `--target src/a.ts:duplicated-code` 形式的单个目标 */
function parseTarget(raw: string): AcceptanceTarget {
  const idx = raw.lastIndexOf(':');
  if (idx <= 0 || idx === raw.length - 1) {
    console.error(`[CLI] 非法 --target: ${raw}（期望 <file>:<ruleId>，如 src/a.ts:duplicated-code）`);
    process.exit(2);
  }
  return { file: raw.slice(0, idx), ruleId: raw.slice(idx + 1) };
}

function readReport(path: string, label: string): RefactorReport {
  const abs = resolve(path);
  try {
    return JSON.parse(readFileSync(abs, 'utf8')) as RefactorReport;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[CLI] 无法读取${label}报告 ${abs}: ${msg}`);
    process.exit(2);
  }
}

/** 文本形态：给人和 Agent 的对话式输出 */
function formatText(report: AcceptanceReport): string {
  const lines: string[] = [];
  // 两种模式的通过语义不同，措辞必须区分 —— 趋势模式下「无恶化」不等于「修好了」
  const head =
    report.mode === 'target'
      ? report.passed
        ? '✓ 验收通过：目标问题已消除'
        : '✗ 验收未通过'
      : report.passed
        ? '✓ 趋势无恶化（注意：仅表示本次改动没让问题变多，不代表已修复）'
        : '✗ 趋势出现恶化或证据不足';
  lines.push(`[CLI] ${head}`);
  lines.push(`  判定口径: ${report.basis}`);
  lines.push(
    `  汇总: 目标 ${report.summary.total} / 已修复 ${report.summary.fixed} / 部分 ${report.summary.improved} / ` +
      `未消除 ${report.summary.unresolved} / 恶化 ${report.summary.regressed} / 证据不足 ${report.summary.inconclusive}`,
  );
  for (const r of report.results) {
    lines.push(`  · [${r.verdict}] ${r.file} ${r.ruleId}  ${r.before} → ${r.after}  ${r.reason}`);
  }
  if (report.evidence) {
    lines.push(
      `  证据: 扫描文件 ${report.evidence.beforeScannedFiles} → ${report.evidence.afterScannedFiles}`,
    );
  }
  return lines.join('\n');
}

/**
 * 执行验收。`--before` / `--after` 缺一不可 —— 缺任一侧都无法做前后比对，
 * 这里不提供「拿当前状态猜基线」的退化路径：猜出来的基线比没有基线更危险。
 */
export function runAcceptCommand(opts: CLIOptions): void {
  if (!opts.acceptBefore || !opts.acceptAfter) {
    console.error('[CLI] accept 需要 --before <改动前报告.json> 与 --after <改动后报告.json>');
    process.exit(2);
  }

  const before = readReport(opts.acceptBefore, '改动前');
  const after = readReport(opts.acceptAfter, '改动后');
  const targets = (opts.acceptTargets ?? []).map(parseTarget);
  const root = resolve(opts.dir || after.projectRoot || process.cwd());

  const result = evaluateAcceptance(before, after, targets, root);

  if (opts.format === 'json') {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatText(result));
  }

  // inconclusive / unresolved / regressed / improved 一律视为未通过
  if (!result.passed) process.exitCode = 1;}
