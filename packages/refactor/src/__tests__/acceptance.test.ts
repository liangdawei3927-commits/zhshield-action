/**
 * 修复验收单测：用「真修 / 假修 / 行号位移」三类受控场景钉死判定口径。
 *
 * 这些用例不是凭空设计的 —— 2026-11-23 在受控工程上实测发现：指纹含行号，
 * 仅在重复块上方插入 2 行 import 就会让指纹从 :2:1 变 :4:1。若按指纹集合比对，
 * 「只挪行号、缺陷仍在」会被判成已修复。本文件把当时的三类观察固化为回归。
 */
import { describe, expect, it } from 'vitest';
import { evaluateAcceptance } from '../acceptance';
import type { CodeSmell, RefactorReport } from '../types';

const ROOT = '/proj';

/** 造一条最小可用的坏味道（只需 ruleId 参与计数，其余字段占位） */
function smell(ruleId: string, line: number): CodeSmell {
  return {
    id: `${ruleId}:${line}`,
    ruleId,
    category: 'structural',
    severity: 'warning',
    message: `${ruleId} at ${line}`,
    location: { filePath: `${ROOT}/src/a.ts`, line, column: 1, endLine: line, endColumn: 9 },
    context: { metric: 'x', value: 1, threshold: 0 },
    suggestion: { type: 'refactor', description: 'd', priority: 'low', effort: 'small', autoFixable: false },
  };
}

/** 造一份报告：files 只收录有异味的文件（与 engine 行为一致） */
function report(
  files: Array<{ file: string; smells: CodeSmell[] }>,
  opts: { scannedFiles?: number; skippedFiles?: string[] } = {},
): RefactorReport {
  const totalSmells = files.reduce((n, f) => n + f.smells.length, 0);
  return {
    timestamp: '2026-11-23T00:00:00.000Z',
    projectRoot: ROOT,
    totalFiles: 10,
    scannedFiles: opts.scannedFiles ?? 10,
    totalSmells,
    byCategory: {},
    bySeverity: { error: 0, warning: 0, info: 0 },
    files: files.map((f) => ({
      filePath: `${ROOT}/${f.file}`,
      totalSmells: f.smells.length,
      smells: f.smells,
      maintainabilityScore: 100,
      refactorPriority: 'low' as const,
    })),
    ...(opts.skippedFiles === undefined ? {} : { skippedFiles: opts.skippedFiles }),
    summary: { criticalFiles: 0, needsImmediateAction: 0, suggestionsByType: {} },
  };
}

const TARGET = [{ file: 'src/a.ts', ruleId: 'duplicated-code' }];

describe('evaluateAcceptance — 三类核心场景', () => {
  it('真修：目标组计数清零 → fixed', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([], { skippedFiles: [] });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('fixed');
    expect(r.passed).toBe(true);
  });

  it('假修（只改函数名 + 加注释，重复块原样保留）→ unresolved', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    // 行号由 2 漂到 3，条目数不变 —— 这正是「看起来改了但没修」
    const after = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 3)] }], {
      skippedFiles: [],
    });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('unresolved');
    expect(r.passed).toBe(false);
  });

  it('行号位移（缺陷仍在，仅上方插入代码）→ unresolved，不得误判为已修复', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 4)] }], {
      skippedFiles: [],
    });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('unresolved');
    expect(r.results[0]?.reason).toContain('行号变动不影响本判定');
  });
});

describe('evaluateAcceptance — 计数语义', () => {
  it('部分修复：2 条降到 1 条 → improved，且整体不算通过', () => {
    const before = report([
      { file: 'src/a.ts', smells: [smell('duplicated-code', 2), smell('duplicated-code', 9)] },
    ]);
    const after = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 5)] }], {
      skippedFiles: [],
    });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('improved');
    expect(r.results[0]?.before).toBe(2);
    expect(r.results[0]?.after).toBe(1);
  });

  it('同一行号出现两条重复指纹时按条数计（实测 430 条 issue 仅 395 个唯一指纹）', () => {
    // 两条 entry 指纹相同（同 ruleId + 同文件 + 同行），旧指纹集合会塌成 1 个
    const before = report([
      { file: 'src/a.ts', smells: [smell('duplicated-code', 48), smell('duplicated-code', 48)] },
    ]);
    const after = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 48)] }], {
      skippedFiles: [],
    });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.before).toBe(2);
    expect(r.results[0]?.after).toBe(1);
    expect(r.results[0]?.verdict).toBe('improved');
  });

  it('恶化：计数上升 → regressed', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([
      { file: 'src/a.ts', smells: [smell('duplicated-code', 2), smell('duplicated-code', 30)] },
    ], { skippedFiles: [] });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('regressed');
    expect(r.passed).toBe(false);
  });

  it('不同规则互不干扰：修好 A 规则不掩盖 B 规则', () => {
    const before = report([
      {
        file: 'src/a.ts',
        smells: [smell('duplicated-code', 2), smell('long-method', 40)],
      },
    ]);
    const after = report([{ file: 'src/a.ts', smells: [smell('long-method', 40)] }], {
      skippedFiles: [],
    });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('fixed');
    expect(r.passed).toBe(true);
  });
});

describe('evaluateAcceptance — 拒绝下结论（fail-closed）', () => {
  it('报告缺 skippedFiles（历史报告）→ inconclusive，不得乐观判为 fixed', () => {
    // after 里没有该文件、也没有 skippedFiles 记录：无法证明扫过 → 不能反证已修复
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([]); // 故意不传 skippedFiles

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('inconclusive');
    expect(r.passed).toBe(false);
    expect(r.results[0]?.reason).toContain('skippedFiles');
  });

  it('目标文件解析失败（in skippedFiles）→ inconclusive', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([], { skippedFiles: ['src/a.ts'] });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('inconclusive');
    expect(r.results[0]?.reason).toContain('未被实际检测');
  });

  it('修复后扫描覆盖文件数为 0 → inconclusive（扫描没跑起来≠问题消失）', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([], { scannedFiles: 0, skippedFiles: [] });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('inconclusive');
    expect(r.results[0]?.reason).toContain('未真正执行');
  });

  it('覆盖率腰斩 → inconclusive', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([], { scannedFiles: 3, skippedFiles: [] }); // 10 → 3

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('inconclusive');
    expect(r.results[0]?.reason).toContain('扫描范围异常');
  });

  it('目标在改动前后都不存在 → unresolved（目标可能失效，不当作已修复）', () => {
    const before = report([], { skippedFiles: [] });
    const after = report([], { skippedFiles: [] });

    const r = evaluateAcceptance(before, after, TARGET, ROOT);
    expect(r.results[0]?.verdict).toBe('unresolved');
    expect(r.passed).toBe(false);
  });
});

describe('evaluateAcceptance — 路径归一', () => {  it('接受绝对路径目标并按 projectRoot 归一', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([], { skippedFiles: [] });

    const r = evaluateAcceptance(
      before,
      after,
      [{ file: `${ROOT}/src/a.ts`, ruleId: 'duplicated-code' }],
      ROOT,
    );
    expect(r.results[0]?.file).toBe('src/a.ts');
    expect(r.results[0]?.verdict).toBe('fixed');
  });

  it('目标未指定时做整体趋势比对：无恶化即通过', () => {
    const before = report([
      { file: 'src/a.ts', smells: [smell('duplicated-code', 2)] },
      { file: 'src/b.ts', smells: [smell('duplicated-code', 2)] },
    ]);
    const after = report([], { skippedFiles: [] });

    const r = evaluateAcceptance(before, after, [], ROOT);
    expect(r.mode).toBe('trend');
    expect(r.summary.total).toBe(2);
    expect(r.summary.fixed).toBe(2);
    expect(r.passed).toBe(true);
  });

  it('趋势模式的 passed 不得被误读为「已修复」—— mode 必须是 trend', () => {
    // 同一份代码前后各扫一次：什么都没修，但也没恶化
    const same = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }], {
      skippedFiles: [],
    });
    const r = evaluateAcceptance(same, same, [], ROOT);
    // passed=true 只表示「没有恶化」，unresolved 仍是 1，消费方必须看 mode 措辞
    expect(r.mode).toBe('trend');
    expect(r.passed).toBe(true);
    expect(r.summary.fixed).toBe(0);
    expect(r.summary.unresolved).toBe(1);
  });

  it('指定目标时 mode 为 target', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([], { skippedFiles: [] });
    expect(evaluateAcceptance(before, after, TARGET, ROOT).mode).toBe('target');
  });

  it('整体趋势模式下出现恶化则不通过', () => {
    const before = report([{ file: 'src/a.ts', smells: [smell('duplicated-code', 2)] }]);
    const after = report([
      { file: 'src/a.ts', smells: [smell('duplicated-code', 2), smell('long-method', 80)] },
    ], { skippedFiles: [] });

    const r = evaluateAcceptance(before, after, [], ROOT);
    expect(r.summary.regressed).toBe(1);
    expect(r.passed).toBe(false);
  });
});
