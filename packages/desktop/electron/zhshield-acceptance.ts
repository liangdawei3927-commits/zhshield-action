/**
 * 验收闭环的服务端支撑（zhshield-acceptance.ts）。
 *
 * 把「修复 → 验收」这一步从「人肉跑两条命令」变成 Agent 可直接调用的两个工具：
 *
 *   1. beginAcceptance(targets) —— 在动手改代码**之前**记录基线快照
 *   2. verifyAcceptance()       —— 改完之后重新扫描并与基线比对，给出判定
 *
 * 为什么由服务端管快照，而不是让 AI 自己记 before/after 路径：
 *   · AI 改完代码后「回想」改动前的状态并不可靠，它会倾向于相信自己的意图而非事实；
 *   · 判定必须基于**同一份落盘证据**，否则 AI 可以挑一份好看的报告来"证明"修好了；
 *   · 快照落在 .zhshield 下，人和 CI 也能复现同一次判定（同源可审计）。
 *
 * 判定口径完全复用 @zh/refactor 的 evaluateAcceptance：(文件, 规则) 条目计数比对，
 * 不含行列。本模块只负责「取快照 + 存快照 + 比对」，不重新定义什么算修好。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * 验收相关类型：全部复用 @zh/refactor 的公开契约。
 *
 * 只做 `export type` 转发 —— 编译后完全擦除，不产生运行时依赖
 *（判定逻辑一律走 CLI 的 accept 子进程）。原先本地重声明了一份同构类型，
 * 已被重构巡检判成与引擎侧的重复区；同一份契约留两份只会随版本漂移。
 */
export type {
  AcceptanceTarget,
  AcceptanceReport,
  AcceptanceResult as AcceptanceResultLike,
} from '@zh/refactor';
import type { AcceptanceReport, AcceptanceTarget } from '@zh/refactor';

/**
 * 重构报告的最小结构。
 *
 * `skippedFiles` 是判定能否成立的前提：`files` 只收录有异味的文件，
 * 没有它就无法区分「文件干净」与「文件没被解析」。验收靠缺席反证已修复，
 * 所以这个字段不能省。
 */
export type RefactorReport = Pick<
  import('@zh/refactor').RefactorReport,
  'projectRoot' | 'scannedFiles' | 'files' | 'skippedFiles'
>;

/** 快照存放目录（相对项目根） */
const ACCEPTANCE_DIR = join('.zhshield', 'acceptance');
const SNAPSHOT_FILE = 'baseline.json';
const BASELINE_REPORT_FILE = 'baseline-report.json';
const SCAN_REPORT_FILE = 'scan.json';

/**
 * 基线快照：记录「动手前」的扫描证据与验收目标。
 *
 * 存整份 RefactorReport 而不只存计数表：判定口径（evaluateAcceptance）需要
 * scannedFiles / skippedFiles 来确认「文件确实被扫过」。只存计数会丢掉这两项证据，
 * 导致验收退化成「缺席即修好」——正是本机制要防的误判。
 */
export interface AcceptanceSnapshot {
  version: 1;
  capturedAt: string;
  /** 采集时的项目根（绝对路径）；校验时不一致即拒绝比对 */
  projectPath: string;
  targets: AcceptanceTarget[];
  report: RefactorReport;
}

/** 快照路径 */
export function snapshotPath(projectPath: string): string {
  return join(projectPath, ACCEPTANCE_DIR, SNAPSHOT_FILE);
}

/** 扫描报告落盘路径（每次比对覆盖写，供人复查「当时到底扫到了什么」） */
export function scanReportPath(projectPath: string): string {
  return join(projectPath, ACCEPTANCE_DIR, SCAN_REPORT_FILE);
}

/**
 * 写入基线快照。
 *
 * 同时写两份：`baseline.json`（完整快照，含 targets 与采集元数据，供人复查）
 * 与 `baseline-report.json`（裸 RefactorReport，供 CLI `accept --before` 直接读取）。
 * 后者是必须的：`accept` 按 RefactorReport 解析输入，喂它带包装的快照会读不到 issues，
 * 表现为 stdout 为空、退出码 1（实测踩过）。
 */
export async function writeSnapshot(
  projectPath: string,
  targets: AcceptanceTarget[],
  report: RefactorReport,
): Promise<AcceptanceSnapshot> {
  const snapshot: AcceptanceSnapshot = {
    version: 1,
    capturedAt: new Date().toISOString(),
    projectPath,
    targets,
    report,
  };
  const dir = join(projectPath, ACCEPTANCE_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(snapshotPath(projectPath), JSON.stringify(snapshot, null, 2), 'utf-8');
  await writeFile(join(dir, BASELINE_REPORT_FILE), JSON.stringify(report, null, 2), 'utf-8');
  return snapshot;
}

/** 裸基线报告路径（CLI accept --before 的输入） */
export function baselineReportPath(projectPath: string): string {
  return join(projectPath, ACCEPTANCE_DIR, BASELINE_REPORT_FILE);
}

/** 读取基线快照；不存在或不可解析时返回 null（由调用方给出可执行的引导文案） */
export async function readSnapshot(projectPath: string): Promise<AcceptanceSnapshot | null> {
  try {
    const text = await readFile(snapshotPath(projectPath), 'utf-8');
    const parsed = JSON.parse(text) as AcceptanceSnapshot;
    // 版本/结构校验：宁可让调用方重跑 beginAcceptance，也不要拿半个快照去下判定
    if (parsed?.version !== 1 || !Array.isArray(parsed.targets) || !parsed.report) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 把一次 refactor 扫描结果落盘（覆盖写），返回其绝对路径供 CLI 读取 */
export async function saveScanReport(
  projectPath: string,
  report: RefactorReport,
): Promise<string> {
  await mkdir(join(projectPath, ACCEPTANCE_DIR), { recursive: true });
  const path = scanReportPath(projectPath);
  await writeFile(path, JSON.stringify(report, null, 2), 'utf-8');
  return path;
}

/**
 * 给 AI 的下一步指令。
 *
 * 验收的价值在于「不通过时告诉它差什么」。只回一个 `passed: false` 等于让 AI
 * 靠猜重试；这里把未通过的目标整理成可直接执行的动作说明。
 */
export function buildNextAction(report: AcceptanceReport): string {
  if (report.passed) {
    return report.mode === 'target'
      ? '验收通过，目标问题已消除，可以结束本次修复。'
      : '趋势无恶化；注意这只表示本次改动没让问题变多，不代表任何问题已被修复。';
  }
  const blocking = report.results.filter(
    (r) => r.verdict === 'unresolved' || r.verdict === 'regressed' || r.verdict === 'improved',
  );
  const inconclusive = report.results.filter((r) => r.verdict === 'inconclusive');

  const parts: string[] = [];
  if (blocking.length > 0) {
    parts.push(
      `仍有 ${blocking.length} 个目标未消除：` +
        blocking.map((r) => `${r.file} [${r.ruleId}]（${r.before}→${r.after}）`).join('、') +
        '。请继续修改实际代码，注意改变行号或重命名函数不会让该项消失——只有真正消除问题才会。',
    );
  }
  if (inconclusive.length > 0) {
    parts.push(
      `有 ${inconclusive.length} 个目标证据不足，无法判定：` +
        inconclusive.map((r) => `${r.file} [${r.ruleId}]（${r.reason}）`).join('、') +
        '。这类情况不应反复重试同一处改动，需要先排除扫描本身的问题。',
    );
  }
  return parts.join(' ') || '验收未通过，请检查 results 明细。';
}
