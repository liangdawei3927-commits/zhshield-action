import type { IssueSeverity } from '@zh/shared';

/** 代码位置：起止行列（1-based） */
export interface CodeLocation {
  filePath: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

/** 代码坏味道：命中规则、定位、度量上下文（指标值与阈值）与重构建议 */
export interface CodeSmell {
  id: string;
  ruleId: string;
  category: string;
  severity: IssueSeverity;
  message: string;
  location: CodeLocation;
  context: {
    className?: string;
    methodName?: string;
    metric: string;
    value: number;
    threshold: number;
  };
  suggestion: {
    type: string;
    description: string;
    priority: 'high' | 'medium' | 'low';
    effort: 'small' | 'medium' | 'large';
    autoFixable: boolean;
  };
}

/** 单文件坏味道报告：文件定位、坏味道列表、可维护性评分与重构优先级 */
export interface FileSmellReport {
  filePath: string;
  totalSmells: number;
  smells: CodeSmell[];
  maintainabilityScore: number;
  refactorPriority: 'critical' | 'high' | 'medium' | 'low';
}

/** 重构报告：全量扫描的时间、范围、分类/严重级分布、逐文件明细与汇总建议 */
export interface RefactorReport {
  timestamp: string;
  projectRoot: string;
  totalFiles: number;
  scannedFiles: number;
  totalSmells: number;
  byCategory: Record<string, number>;
  bySeverity: Record<IssueSeverity, number>;
  files: FileSmellReport[];
  /**
   * 已尝试但解析失败、因而**未被实际检测**的文件（相对 projectRoot，POSIX 分隔符）。
   *
   * 为什么必须落进报告：`files` 只收录「有异味」的文件（engine 对零异味文件直接
   * return），因此「某文件不在 files 里」是二义的 —— 既可能是它已经干净了（问题被
   * 修好），也可能是它压根没被解析成功。验收/棘轮这类「以缺席反证已修复」的逻辑
   * 若无法区分这两种情况，就会把「解析失败」判成「已修复」，属于静默误导。
   * 有了本字段，缺席才可被证明：不在 files、也不在本列表 = 真的扫过且干净。
   *
   * 缺省（历史报告 / 未升级的产出方）视为「未记录」，消费方应据此降级而不是假定为空。
   */
  skippedFiles?: string[];
  summary: {
    criticalFiles: number;
    needsImmediateAction: number;
    suggestionsByType: Record<string, number>;
  };
}

/** 文本替换编辑 — 原子化的代码修改单元 */
export interface TextEdit {
  filePath: string;
  /** 1-based 行号 */
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  /** 替换后的文本 */
  replacement: string;
}

/** 自动修复建议 — 针对一个 CodeSmell 的一组编辑操作 */
export interface Fix {
  smellId: string;
  ruleId: string;
  description: string;
  edits: TextEdit[];
}

/** 修复执行结果 */
export interface FixResult {
  fixed: number;
  failed: number;
  errors: string[];
}

/**
 * 「一键应用自动修复」结果。
 *
 * 与 {@link FixResult} 的区别：这是**面向用户的一次操作**的完整回执，
 * 必须带上「改了几个文件 / 生成了几条补丁 / 备份在哪」——用户据此判断
 * 这次自动改写是否可靠、能否回滚。备份目录为空表示本次无文件被改动。
 */
export interface RefactorAutoFixResult {
  /** 是否真的改动了文件（fixed > 0） */
  applied: boolean;
  /** 生成的修复补丁条数 */
  fixCount: number;
  /** 覆盖的坏味道处数 */
  smellCount: number;
  /** 已改写文件数 */
  fixed: number;
  /** 失败文件数 */
  failed: number;
  /** 失败明细 */
  errors: string[];
  /** 备份目录（绝对路径）；无文件可备份时为 null */
  backupDir: string | null;
  /** 已备份的相对文件路径（相对被扫描项目根） */
  backedUpFiles: string[];
  /** 附加说明（如「没有可自动修复的问题」） */
  message?: string;
}

/** 重构配置：度量阈值、规则 → 严重级映射与启用的规则清单 */
export interface RefactorConfig {
  thresholds: {
    maxMethodLines: number;
    maxClassLines: number;
    maxParameters: number;
    maxNestingDepth: number;
    maxClassMethods: number;
    maxComplexity: number;
    minClassLines: number;
    featureEnvyRatio: number;
    maxFileLines: number;
    maxTopLevelExports: number;
    maxComponentLines: number;
    maxJsxNestingDepth: number;
    maxCallbackHandlers: number;
    minDuplicateLines: number;
    minDataClassFields: number;
    maxDataClassMethods: number;
    maxGodObjectMethods: number;
    maxInjectDependencies: number;
    minResponsibilities: number;
  };
  /**
   * 规则 → 严重级映射。
   *
   * 键是**开放的**字符串（用户可自定义规则），但取值必须是合法严重级 ——
   * `Record<string, IssueSeverity>` 只约束"值域"，不保证"键存在"。
   * 因此取用一律走 {@link severityOf}（缺失回落默认级），不要直接下标访问：
   * 直接下标在 noUncheckedIndexedAccess 下是 `IssueSeverity | undefined`，
   * 且「规则名拼错 → 严重级变成 undefined」正是这类开放映射最常见的静默故障。
   */
  severities: Record<string, IssueSeverity>;
  enabledRules: string[];
}

/** 规则严重级缺失时的回落值（未知规则按 warning 处理，不静默变成 undefined） */
export const DEFAULT_SEVERITY: IssueSeverity = 'warning';

/**
 * 取规则严重级；键不存在或值非法时回落 {@link DEFAULT_SEVERITY}。
 *
 * 为什么需要它：`severities` 是开放映射（用户可自定义规则），下标访问必然可能越界。
 * 集中在这里做回落，好过在 20+ 个 detector 里各写一遍 `?? 'warning'` ——
 * 更重要的是**回落语义统一**：拼错的规则名不会产出 `severity: undefined` 的坏数据。
 */
export function severityOf(config: RefactorConfig, ruleId: string): IssueSeverity {
  const severity = config.severities[ruleId];
  return severity ?? DEFAULT_SEVERITY;
}

/** 默认重构配置：内置度量阈值、规则严重级映射与全量启用规则集（调用方可整体覆盖） */
export const DEFAULT_CONFIG: RefactorConfig = {
  thresholds: {
    maxMethodLines: 80,
    maxClassLines: 300,
    maxParameters: 4,
    maxNestingDepth: 3,
    maxClassMethods: 20,
    maxComplexity: 15,
    minClassLines: 15,
    featureEnvyRatio: 0.5,
    maxFileLines: 400,
    maxTopLevelExports: 10,
    maxComponentLines: 150,
    maxJsxNestingDepth: 5,
    maxCallbackHandlers: 5,
    minDuplicateLines: 5,
    minDataClassFields: 5,
    maxDataClassMethods: 1,
    maxGodObjectMethods: 20,
    maxInjectDependencies: 7,
    minResponsibilities: 3,
  },
  severities: {
    'long-method': 'warning',
    'large-class': 'error',
    'long-parameter-list': 'warning',
    'deep-nesting': 'warning',
    'data-clumps': 'info',
    'primitive-obsession': 'info',
    'feature-envy': 'warning',
    'inappropriate-intimacy': 'error',
    'middle-man': 'info',
    'message-chains': 'warning',
    'shotgun-surgery': 'warning',
    'refused-bequest': 'warning',
    'lazy-class': 'info',
    'switch-statement': 'warning',
    'oversized-file': 'warning',
    'mixed-responsibilities': 'warning',
    'duplicated-code': 'warning',
    'callback-hell': 'warning',
    'oversized-component': 'warning',
    'god-object': 'error',
    'data-class': 'warning',
  },
  enabledRules: [
    'long-method',
    'large-class',
    'long-parameter-list',
    'deep-nesting',
    'data-clumps',
    'primitive-obsession',
    'feature-envy',
    'inappropriate-intimacy',
    'middle-man',
    'message-chains',
    'refused-bequest',
    'lazy-class',
    'switch-statement',
    'oversized-file',
    // 'mixed-responsibilities' 默认下线（2026-10-25）：其"职责数" = 注释分区数 + 空行块数
    // + try 个数（structure-detectors.ts countResponsibilities），纯字面量代理，与职责无关。
    // 实测对自家代码库 32 处命中 0 处可用（22 行的 hook 被判 4 个职责），精确率 0%。
    // 误报回归集与真阳性样本见 __tests__/mixed-responsibilities-gate.test.ts；
    // 换语义信号重写并通过该回归集后，方可恢复默认启用。
    'duplicated-code',
    'callback-hell',
    'oversized-component',
    'god-object',
    'data-class',
  ],
};
