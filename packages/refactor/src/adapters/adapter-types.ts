import type { IssueSeverity } from '@zh/shared';
import type { CodeSmell } from '../types';

/** makeSmell 参数对象 — 替代 12 个位置参数 */
export interface SmellParams {
  ruleId: string;
  severity: IssueSeverity;
  message: string;
  filePath: string;
  line: number;
  column: number;
  metric: string;
  value: number;
  threshold: number;
  /** 复用 CodeSmell.suggestion 的字段形状，避免第二份同形声明漂移 */
  suggestion: CodeSmell['suggestion'];
  endLine?: number;
  endColumn?: number;
}

export function makeSmell(params: SmellParams): CodeSmell {
  const {
    ruleId,
    severity,
    message,
    filePath,
    line,
    column,
    metric,
    value,
    threshold,
    suggestion,
    endLine,
    endColumn,
  } = params;

  return {
    id: `${ruleId}:${filePath}:${line}:${column}`,
    ruleId,
    severity,
    message,
    category: 'structural',
    location: {
      filePath,
      line,
      column,
      endLine: endLine ?? line,
      endColumn: endColumn ?? column,
    },
    context: { metric, value, threshold },
    suggestion,
  };
}
