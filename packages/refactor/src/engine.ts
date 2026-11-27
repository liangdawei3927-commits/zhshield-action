import * as fs from 'fs';
import { relative } from 'node:path';
import { safeJoin, safeResolve } from '@zh/shared';
import { parseFile, type ParsedFile } from './ast-helper';
import { ALL_DETECTORS, type DetectorSet } from './adapters/index';
import type { CodeSmell, FileSmellReport, RefactorReport, RefactorConfig } from './types';
import { DEFAULT_CONFIG } from './types';
import { generateFixes, applyFixes } from './auto-fix';
import { applyGeneratedFixes } from './auto-fix-run';
import { calculateMaintainability, calculatePriority } from './report-math';
import type { Fix, FixResult, RefactorAutoFixResult } from './types';

const TS_FILE_PATTERN = /\.tsx?$/;

// 测试/夹具目录不参与产品代码质量检测：
// 夹具是其他工具（如 dependency-cruiser、semgrep、本包测试）的解析样本，
// 修改它们会破坏各自测试套件。SOP 规则源已迁移至 @zh/kernel 的
// src/sop/presets/（sop-presets/sop-templates）与 test-fixtures/sop-content/。
const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.turbo',
  'build',
  'coverage',
  '__mocks__',
  '__tests__',
  'test',
  'tests',
  'fixtures',
  '__fixtures__',
  'spec',
  'e2e',
]);

/** 判断单个目录名是否属于排除名单（黑名单目录或以点开头的隐藏目录） */
function isExcludedDirName(name: string): boolean {
  return EXCLUDED_DIRS.has(name) || name.startsWith('.');
}

/**
 * 判断**显式给出的文件路径**是否落在全量扫描的范围之外（测试/夹具/构建产物目录、`.d.ts` 声明）。
 *
 * `analyzeFiles` 本身不预过滤：既有调用方（refactor 包自测、server 暂存区检查）
 * 会故意把夹具文件交给它解析。但门禁侧（`scripts/zhcheck.mjs` 的 `--staged/--file`）
 * 必须与 `analyzeDirectory` 同口径 —— 整目录扫描从不下探 `__tests__/fixtures`、
 * 也不收 `.d.ts`（`isTsSourceFile`），若暂存区模式对同一批文件计分，同一个文件会在
 * 全量门禁里隐形、在暂存门禁里突然变成 `introduced`。
 */
/** 路径分隔符（`isExcludedScanPath`）：模块级复用，避免每次调用重编译 */
const PATH_SEPARATOR_RE = /[/\\]/;

export function isExcludedScanPath(filePath: string): boolean {
  if (filePath.endsWith('.d.ts')) return true;
  return filePath
    .split(PATH_SEPARATOR_RE)
    .slice(0, -1)
    .some((dir) => dir !== '' && dir !== '.' && dir !== '..' && isExcludedDirName(dir));
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function warn(msg: string): void {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV !== 'test') {
    console.error(`[refactor] ${msg}`);
  }
}

/** 报告聚合过程中的中间状态容器 */
interface ReportState {
  fileReports: FileSmellReport[];
  totalSmells: number;
  byCategory: Record<string, number>;
  bySeverity: { error: number; warning: number; info: number };
  suggestionsByType: Record<string, number>;
}

export class RefactorEngine {
  private config: RefactorConfig;
  private detectors: DetectorSet[];

  constructor(config?: Partial<RefactorConfig>) {
    this.config = {
      ...DEFAULT_CONFIG,
      ...config,
      thresholds: { ...DEFAULT_CONFIG.thresholds, ...config?.thresholds },
    };
    this.detectors = ALL_DETECTORS.filter((d) => this.config.enabledRules.includes(d.name));
  }

  async analyzeDirectory(projectRoot: string): Promise<RefactorReport> {
    const tsFiles = this.collectTsFiles(projectRoot);
    return this.analyzeFiles(projectRoot, tsFiles);
  }

  async analyzeFiles(projectRoot: string, filePaths: string[]): Promise<RefactorReport> {
    const { parsedFiles, parseErrors } = await this.parseFiles(filePaths);
    if (parseErrors.length > 0) {
      warn(`无法解析 ${parseErrors.length} 个文件 (如: ${parseErrors[0]})`);
    }

    const { fileReports, totalSmells, byCategory, bySeverity, suggestionsByType } =
      await this.detectFileReports(parsedFiles);
    fileReports.sort((a, b) => b.maintainabilityScore - a.maintainabilityScore);

    // 解析失败的文件必须落进报告：`files` 只收录有异味的文件，若不记录失败清单，
    // 「不在 files 里」就无法与「真的干净」区分，验收会把解析失败误判成已修复。
    const skippedFiles = parseErrors
      .map((fp) => relative(projectRoot, fp).replace(/\\/g, '/'))
      .sort();

    return {
      timestamp: new Date().toISOString(),
      projectRoot,
      totalFiles: filePaths.length,
      scannedFiles: parsedFiles.length,
      totalSmells,
      byCategory,
      bySeverity,
      files: fileReports,
      skippedFiles,
      summary: this.buildSummary(fileReports, suggestionsByType),
    };
  }

  /** 汇总报告优先级统计 */
  private buildSummary(
    fileReports: FileSmellReport[],
    suggestionsByType: Record<string, number>,
  ): RefactorReport['summary'] {
    const criticalFiles = fileReports.filter((f) => f.refactorPriority === 'critical').length;
    const needsImmediateAction = fileReports.filter(
      (f) => f.refactorPriority === 'critical' || f.refactorPriority === 'high',
    ).length;

    return {
      criticalFiles,
      needsImmediateAction,
      suggestionsByType,
    };
  }

  private async parseFiles(
    filePaths: string[],
  ): Promise<{ parsedFiles: ParsedFile[]; parseErrors: string[] }> {
    const parsedFiles: ParsedFile[] = [];
    const parseErrors: string[] = [];

    for (let i = 0; i < filePaths.length; i++) {
      const fp = filePaths[i];
      // 严格索引访问下可能越界：跳过而不是把 undefined 传给 parseFile
      if (fp === undefined) continue;
      try {
        const parsed = parseFile(fp);
        parsedFiles.push(parsed);
      } catch {
        parseErrors.push(fp);
      }
      // 每处理 10 个文件让出事件循环，避免阻塞 IPC 等主进程任务
      if (i > 0 && i % 10 === 0) {
        // eslint-disable-next-line perf/perf-no-serial-await -- 有意的协作式让出事件循环，非可删除的串行依赖
        await yieldToEventLoop();
      }
    }

    return { parsedFiles, parseErrors };
  }

  private async detectFileReports(parsedFiles: ParsedFile[]): Promise<ReportState> {
    const state = this.initReportState();

    for (let i = 0; i < parsedFiles.length; i++) {
      const parsed = parsedFiles[i];
      if (parsed === undefined) continue;
      this.processFileReport(parsed, parsedFiles, state);
      // 每检测 5 个文件让出事件循环（每个文件跑 20 个检测器，比解析更耗时）
      if (i > 0 && i % 5 === 0) {
        // eslint-disable-next-line perf/perf-no-serial-await -- 有意的协作式让出事件循环，非可删除的串行依赖
        await yieldToEventLoop();
      }
    }

    return state;
  }

  /** 初始化报告聚合状态容器 */
  private initReportState(): ReportState {
    return {
      fileReports: [],
      totalSmells: 0,
      byCategory: { structural: 0, coupling: 0, inheritance: 0 },
      bySeverity: { error: 0, warning: 0, info: 0 },
      suggestionsByType: {},
    };
  }

  /** 检测单个文件的代码异味并聚合到报告状态 */
  private processFileReport(
    parsed: ParsedFile,
    parsedFiles: ParsedFile[],
    state: ReportState,
  ): void {
    const fileSmells = this.detectAllSmells(parsed, parsedFiles);
    if (fileSmells.length === 0) return;

    const maintainabilityScore = calculateMaintainability(fileSmells);
    const priority = calculatePriority(fileSmells);
    state.fileReports.push({
      filePath: parsed.filePath,
      totalSmells: fileSmells.length,
      smells: fileSmells,
      maintainabilityScore,
      refactorPriority: priority,
    });

    state.totalSmells += fileSmells.length;
    for (const s of fileSmells) {
      state.byCategory[s.category] = (state.byCategory[s.category] || 0) + 1;
      state.bySeverity[s.severity as keyof typeof state.bySeverity]++;
      const type = s.suggestion.type;
      state.suggestionsByType[type] = (state.suggestionsByType[type] || 0) + 1;
    }
  }

  async analyzeStagedFiles(projectRoot: string): Promise<RefactorReport> {
    const { execSync } = await import('child_process');
    try {
      const output = execSync('git diff --cached --name-only --diff-filter=ACM', {
        cwd: projectRoot,
        encoding: 'utf-8',
      });
      const stagedFiles = output
        .split('\n')
        .filter((f) => f.trim() && (f.endsWith('.ts') || f.endsWith('.tsx')))
        .map((f) => safeResolve(projectRoot, f));
      return this.analyzeFiles(projectRoot, stagedFiles);
    } catch (e) {
      warn(`Git diff 失败: ${e}`);
      return this.analyzeFiles(projectRoot, []);
    }
  }

  private detectAllSmells(parsed: ParsedFile, allFiles: ParsedFile[]): CodeSmell[] {
    const allSmells: CodeSmell[] = [];
    for (const detector of this.detectors) {
      try {
        const found = detector.detect(parsed, allFiles, this.config);
        allSmells.push(...found);
      } catch (e) {
        warn(`检测器 ${detector.name} 执行失败: ${e}`);
      }
    }
    return allSmells;
  }

  /** 为指定代码异味生成自动修复建议 */
  async generateFixes(projectRoot: string, smells?: CodeSmell[]): Promise<Fix[]> {
    if (smells) {
      return generateFixes(smells, projectRoot);
    }
    // 若无指定，先扫描再生成
    const report = await this.analyzeDirectory(projectRoot);
    const allSmells = report.files.flatMap((f) => f.smells);
    return generateFixes(allSmells, projectRoot);
  }

  /** 应用修复编辑 */
  applyFixes(fixes: Fix[]): FixResult {
    return applyFixes(fixes);
  }

  /**
   * 一键应用自动修复：扫描 → 生成补丁 → **备份目标文件** → 应用。
   *
   * 只应用 `suggestion.autoFixable === true` 且存在修复生成器的坏味道
   * （inappropriate-intimacy / callback-hell）。
   * 写盘前必然先备份到 `.zhshield/backups/refactor-autofix-<时间戳>/`，
   * 整个目录可原样回滚 —— 这是「承诺了动作」的能力对用户的安全底线。
   *
   * 说明：会重新全量扫描一次（在子进程里跑，不阻塞 UI），据此生成的编辑
   * 与当前磁盘状态一致，避免用「上一次扫描的行号」去改「已经变过的文件」。
   */
  async applyAutoFixes(projectRoot: string): Promise<RefactorAutoFixResult> {
    const report = await this.analyzeDirectory(projectRoot);
    const allSmells = report.files.flatMap((f) => f.smells);
    const fixes = generateFixes(allSmells, projectRoot);
    // 落盘编排（越界过滤 / 备份 / 编译校验 / 回滚）下沉到 auto-fix-run，保持引擎类精简。
    return applyGeneratedFixes(fixes, projectRoot);
  }

  private collectTsFiles(dir: string): string[] {
    const files: string[] = [];
    this.walkTsFiles(dir, files);
    return files;
  }

  /** 递归遍历目录收集 TypeScript 源文件 */
  private walkTsFiles(current: string, files: string[]): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (e) {
      warn(`无法访问目录 ${current}: ${e}`);
      return;
    }

    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..') continue;
      const fullPath = safeJoin(current, entry.name);
      if (entry.isDirectory()) {
        if (isExcludedDirName(entry.name)) continue;
        this.walkTsFiles(fullPath, files);
        continue;
      }
      if (entry.isFile() && this.isTsSourceFile(entry.name)) {
        files.push(fullPath);
      }
    }
  }

  /** 判断是否为可检测的 TypeScript 源文件（排除 .d.ts 声明文件） */
  private isTsSourceFile(name: string): boolean {
    return TS_FILE_PATTERN.test(name) && !name.endsWith('.d.ts');
  }
}
