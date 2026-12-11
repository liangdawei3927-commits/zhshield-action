import { randomUUID } from 'node:crypto';
import { toRelativePath } from '@zh/shared';
import type { Issue, IssueCategory, CodeFlow, CodeFlowLocation } from '@zh/shared';

/**
 * Semgrep 输出类型统一由 `@zh/shared` 提供（单一事实源），此处仅做本包内的再导出。
 * 真实 Semgrep JSON 把 dataflow_trace 放在 result 顶层；部分包装器会嵌到 extra 下，两处都接受。
 */
import type {
  SemgrepError,
  SemgrepLocation,
  SemgrepOutput,
  SemgrepResult,
} from '@zh/shared';

export type { SemgrepError, SemgrepOutput, SemgrepResult };

/**
 * SemgrepResultMapper — 将 Semgrep JSON 输出映射为统一的 Issue 结构
 *
 * `projectRoot` 用于把 semgrep 输出的绝对路径归一成相对仓库根的路径。
 * 落盘/存储一律相对（见 `@zh/shared` 的 `domain-contract/path.ts`）：绝对路径会让
 * 前端拼出 `file:///tmp/p/tmp/p/src/a.ts` 这种双拼 URI，跳转全部 404（已实测）。
 * 不传时保持原样返回，向后兼容只读调用方.
 */
export class SemgrepResultMapper {
  mapOutput(
    output: SemgrepOutput,
    category: IssueCategory = 'security',
    projectRoot?: string,
  ): Issue[] {
    const results = output?.results;
    if (!Array.isArray(results)) return [];

    return results.map((r) => this.mapResult(r, category, projectRoot));
  }

  private mapResult(r: SemgrepResult, category: IssueCategory, projectRoot?: string): Issue {
    const ruleId = this.resolveRuleId(r);
    const fix = this.resolveFix(r);
    const loc = this.resolveLocation(r, projectRoot);

    return {
      id: randomUUID(),
      ruleId,
      severity: this.normalizeSeverity(r.extra?.severity || r.severity || 'WARNING'),
      category,
      message: this.resolveMessage(r, ruleId),
      file: loc.file,
      line: loc.line,
      column: loc.column,
      suggestion: fix,
      autoFixable: !!fix,
      source: 'inspect',
      // ⚠️ fingerprint 是**身份键**（白名单 / 豁免 / 冲突归一都按它匹配），必须保持
      // 相对化之前的口径：用 semgrep 原样的 r.path。跟着 `file` 一起相对化会让
      // 用户已有豁免条目静默失效，而且 security 侧仍用原口径，两侧键空间会分叉。
      fingerprint: this.resolveFingerprint(ruleId, {
        file: r.path || '',
        line: loc.line,
      }),
      codeFlows: this.resolveCodeFlows(r, projectRoot),
      taxonomies: this.resolveTaxonomies(r),
    };
  }

  /**
   * 将 dataflow_trace 映射为 SARIF-compatible codeFlows：
   * taint_source → intermediate_vars → taint_sink 的 locations 链
   */
  private resolveCodeFlows(r: SemgrepResult, projectRoot?: string): CodeFlow[] | undefined {
    const trace = r.dataflow_trace ?? r.extra?.dataflow_trace;
    if (!trace) return undefined;

    const collected = this.collectTraceLocations(trace);
    if (collected.length === 0) return undefined;
    // 污点链里的位置与主定位同口径：一律相对仓库根，否则跳转会拼出双拼 URI
    const locations = projectRoot
      ? collected.map((loc) => ({
          ...loc,
          location: { ...loc.location, file: this.normalizePath(loc.location.file, projectRoot) },
        }))
      : collected;
    return [{ threadFlows: [{ locations }] }];
  }

  /** 收集 taint_source → intermediate_vars → taint_sink 的 locations 链 */
  private collectTraceLocations(
    trace: NonNullable<SemgrepResult['dataflow_trace']>,
  ): CodeFlowLocation[] {
    const locations: CodeFlowLocation[] = [];
    const source = this.collectSourceLocation(trace);
    if (source) locations.push(source);
    locations.push(...this.collectIntermediateLocations(trace));
    const sink = this.collectSinkLocation(trace);
    if (sink) locations.push(sink);
    return locations;
  }

  /** 收集 taint_source 位置 */
  private collectSourceLocation(
    trace: NonNullable<SemgrepResult['dataflow_trace']>,
  ): CodeFlowLocation | undefined {
    const source = trace.taint_source?.location;
    return source ? this.toCodeFlowLocation(source, 'taint source') : undefined;
  }

  /** 收集 intermediate_vars 位置 */
  private collectIntermediateLocations(
    trace: NonNullable<SemgrepResult['dataflow_trace']>,
  ): CodeFlowLocation[] {
    const locations: CodeFlowLocation[] = [];
    for (const iv of trace.intermediate_vars ?? []) {
      if (iv?.location) {
        locations.push(
          this.toCodeFlowLocation(
            iv.location,
            iv.var_name ? `intermediate var: ${iv.var_name}` : 'intermediate var',
          ),
        );
      }
    }
    return locations;
  }

  /** 收集 taint_sink 位置 */
  private collectSinkLocation(
    trace: NonNullable<SemgrepResult['dataflow_trace']>,
  ): CodeFlowLocation | undefined {
    const sink = trace.taint_sink?.location;
    return sink ? this.toCodeFlowLocation(sink, 'taint sink') : undefined;
  }

  private toCodeFlowLocation(loc: SemgrepLocation, message: string): CodeFlowLocation {
    return {
      location: {
        file: loc.path ?? '',
        line: loc.start?.line,
        column: loc.start?.col ?? loc.start?.column,
      },
      message,
    };
  }

  /** validation_state / sca_info 映射为分类标签，防止安全核心信息静默丢失 */
  private resolveTaxonomies(r: SemgrepResult): string[] | undefined {
    const tags: string[] = [];

    const validationState = r.extra?.validation_state;
    if (validationState) tags.push(`validation:${validationState}`);

    const sca = r.extra?.sca_info;
    if (sca) {
      if (sca.reachable !== undefined)
        tags.push(sca.reachable ? 'sca:reachable' : 'sca:unreachable');
      if (sca.sca_kind) tags.push(`sca:${sca.sca_kind}`);
    }

    return tags.length > 0 ? tags : undefined;
  }

  private resolveRuleId(r: SemgrepResult): string {
    return r.check_id || r.rule?.id || 'semgrep-unknown';
  }

  private resolveFix(r: SemgrepResult): string | undefined {
    return r.extra?.fix || r.extra?.metadata?.fix || undefined;
  }

  private resolveMessage(r: SemgrepResult, ruleId: string): string {
    return r.extra?.message || r.message || `Semgrep: ${ruleId}`;
  }

  private resolveLocation(
    r: SemgrepResult,
    projectRoot?: string,
  ): { file: string; line: number; column: number } {
    return {
      file: this.normalizePath(r.path, projectRoot),
      line: r.start?.line || 0,
      column: r.start?.col || r.start?.column || 0,
    };
  }

  /** 绝对路径 → 相对仓库根（无 projectRoot 时原样返回，兼容只读调用方） */
  private normalizePath(file: string | undefined, projectRoot?: string): string {
    if (!file) return '';
    return projectRoot ? toRelativePath(projectRoot, file) : file;
  }

  private resolveFingerprint(ruleId: string, loc: { file: string; line: number }): string {
    return `semgrep:${ruleId}:${loc.file}:${loc.line}`;
  }

  private normalizeSeverity(sev: string): 'error' | 'warning' | 'info' {
    const lower = sev.toLowerCase();
    return lower === 'error' ? 'error' : lower === 'warning' ? 'warning' : 'info';
  }
}
