/**
 * 诊断数据的读取与转换（diagnostics.ts）。
 *
 * 与 `extension.ts` 分离的原因：这里全是**纯函数**，不 import `vscode`，
 * 于是能在普通 node 环境里被单测覆盖。上一轮「修复验收」卡片的教训是
 * 逻辑埋在组件里就只能靠肉眼看界面验证，最后三层条件把功能整个挡住了还没人发现。
 *
 * 数据来源与桌面端/MCP 完全同源：`<项目>/.zhshield/diagnostics/latest.json`，
 * 由 CLI `zhshield pipeline` 或桌面端扫描写入。
 */

/** 单条问题。字段与 `latest.json` 的 issues 项一一对应（不要臆造）。 */
export interface ZhIssue {
  ruleId: string;
  severity: 'error' | 'warning' | 'info';
  category: string;
  message: string;
  /** 绝对路径 */
  file: string;
  /** 1-based */
  line: number;
  /** 1-based */
  column: number;
  suggestion?: string;
  autoFixable?: boolean;
  source: string;
  fingerprint: string;
}

export interface ZhDiagnostics {
  version: string;
  project: { path: string; name: string };
  generatedAt: string;
  summary: { total: number; error: number; warning: number; info: number };
  issues: ZhIssue[];
}

/** 严重度 → VSCode DiagnosticSeverity 的数值（0=Error 1=Warning 2=Information 3=Hint） */
const SEVERITY_RANK: Record<ZhIssue['severity'], number> = {
  error: 0,
  warning: 1,
  info: 2,
};

export function severityRank(s: string): number {
  return SEVERITY_RANK[s as ZhIssue['severity']] ?? 3;
}

/**
 * 校验并规范化一份 latest.json。
 *
 * 为什么不用 `as ZhDiagnostics` 硬转：磁盘上的文件可能来自旧版本 CLI、
 * 可能是被截断的半截写入、也可能根本是别的 JSON。硬转会把这些情况
 * 变成运行时的 `undefined.map` 崩溃，用户只看到扩展「没反应」。
 * 这里逐条过滤，坏数据丢掉而不是让整个面板挂掉。
 */
/** 读字符串字段，缺失或类型不符时回落到默认值 */
function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

/** 读正数字段（行号 / 列号），非正数按 1 处理 */
function positiveInt(v: unknown, fallback = 1): number {
  return typeof v === 'number' && v > 0 ? v : fallback;
}

/** 读数字字段（计数类），非数字回落到默认值 */
function num(v: unknown, fallback: number): number {
  return typeof v === 'number' ? v : fallback;
}

/** 严重度只认三个合法值，其余一律按 info */
function severityOf(v: unknown): ZhIssue['severity'] {
  return v === 'error' || v === 'warning' || v === 'info' ? v : 'info';
}

/**
 * 把一条原始 issue 规范化；无法定位的条目返回 null。
 *
 * 没有文件或消息的条目既定位不了也展示不了，留着只会污染问题面板。
 */
function parseIssue(item: unknown): ZhIssue | null {
  if (!item || typeof item !== 'object') return null;
  const it = item as Record<string, unknown>;
  const file = str(it.file);
  const message = str(it.message);
  if (!file || !message) return null;
  return {
    ruleId: str(it.ruleId, 'unknown'),
    severity: severityOf(it.severity),
    category: str(it.category, 'unknown'),
    message,
    file,
    line: positiveInt(it.line),
    column: positiveInt(it.column),
    suggestion: typeof it.suggestion === 'string' ? it.suggestion : undefined,
    autoFixable: it.autoFixable === true,
    source: str(it.source, 'unknown'),
    fingerprint: str(it.fingerprint),
  };
}

/** 校验并规范化一份 latest.json。 */
export function parseDiagnostics(raw: unknown): ZhDiagnostics | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const issuesRaw = Array.isArray(o.issues) ? o.issues : [];

  const issues: ZhIssue[] = [];
  for (const item of issuesRaw) {
    const parsed = parseIssue(item);
    if (parsed) issues.push(parsed);
  }

  const project = (o.project ?? {}) as Record<string, unknown>;
  const summary = (o.summary ?? {}) as Record<string, unknown>;

  return {
    version: str(o.version, '1.0'),
    project: { path: str(project.path), name: str(project.name) },
    generatedAt: str(o.generatedAt),
    summary: {
      total: num(summary.total, issues.length),
      error: num(summary.error, 0),
      warning: num(summary.warning, 0),
      info: num(summary.info, 0),
    },
    issues,
  };
}

/**
 * 复制给 AI 的文本。
 *
 * 刻意带上「验收」指令：只贴问题清单的话，AI 改完不知道自己有没有真修好。
 * 这段提示让 Claude Code 改完后调用 `verifyAcceptance` MCP 工具自查，
 * 形成「发现问题 → 修 → 验证」的闭环 —— 这正是桌面端验收卡片在做的事。
 */
export function buildIssuesForAi(diag: ZhDiagnostics, limit = 30): string {
  const picked = diag.issues.slice(0, limit);
  const lines = picked.map(
    (i) => `- [${i.severity}] ${i.ruleId} @ ${i.file}:${i.line}\n  ${i.message}`,
  );
  const header =
    `来自智汇码盾的扫描结果（共 ${diag.summary.total} 条，下面列出前 ${picked.length} 条）。` +
    `请逐条修复，然后运行 \`zhshield accept\` 或在智汇码盾里查看「修复验收」确认是否真的消除：\n`;
  return `${header}\n${lines.join('\n')}`;
}

/**
 * 按文件分组，供诊断注册使用。
 *
 * 返回 Map 而非数组：注册时每个打开的文件只查一次自己的条目，
 * 430 条问题逐个遍历全部文件是 O(n×m)，项目大时会明显卡。
 */
export function groupByFile(diag: ZhDiagnostics): Map<string, ZhIssue[]> {
  const map = new Map<string, ZhIssue[]>();
  for (const issue of diag.issues) {
    const list = map.get(issue.file);
    if (list) list.push(issue);
    else map.set(issue.file, [issue]);
  }
  return map;
}
