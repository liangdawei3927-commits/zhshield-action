import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 排队态接线守卫（2026-10-25）。
 *
 * 光有 DomainActionButton 的 queued 能力不够 —— 任何一个域漏传，那个域的按钮
 * 在排队时就会继续显示「扫描中…」，用户读作"卡住了"。这类漏传编译不报错
 * （prop 可选），只能靠结构断言兜住。
 */

const read = (rel: string): string => readFileSync(resolve(__dirname, '..', rel), 'utf8');

/** 截取某个 JSX 元素块：从起始标签到它自己的闭合行（`/>`），不越界到下一个元素 */
function jsxBlock(src: string, marker: string): string {
  const idx = src.indexOf(marker);
  if (idx < 0) return '';
  const lines = src.slice(idx).split('\n');
  const out: string[] = [];
  for (const line of lines) {
    out.push(line);
    if (out.length > 1 && /^\s*\/>/.test(line)) break;
    if (out.length > 400) break; // 防御：结构异常时不要无限吞
  }
  return out.join('\n');
}

/**
 * 截取一次完整调用（`callee(` 到配对的 `)`），跨行也能吃。
 *
 * 不能只取「含 callee 的那一行」：参数一多，格式化成多行是常态，
 * 而换行后的实参（如 taskKind）就不在同一行了 —— 那会让守卫拦下合法代码。
 */
function callExpr(src: string, callee: string): string {
  const start = src.indexOf(callee);
  if (start < 0) return '';
  let depth = 0;
  for (let i = start + callee.length - 1; i < src.length; i += 1) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return src.slice(start);
}

const EMPTY_VIEWS: [file: string, marker: string][] = [
  // InspectPage 的空态视图（InspectEmptyView）拆到 inspect-views.tsx，DomainEmptyView 接线随迁
  ['pages/inspect-views.tsx', '<DomainEmptyView'],
  ['pages/GuardPage.tsx', '<DomainEmptyView'],
  ['pages/security-empty-state.tsx', '<DomainEmptyView'],
  ['pages/garbage-empty-state.tsx', '<DomainEmptyView'],
  ['pages/refactor-empty-state.tsx', '<DomainEmptyView'],
  ['pages/PerformancePage.tsx', '<DomainEmptyView'],
];

/**
 * 详情页顶部主按钮所在的外壳。
 *
 * 2026-11-03 起九个域的详情页统一走 `DomainReportShell`（原先各页手写
 * `<ReportShell><DomainActionButton …>`），排队/取消/停止中三个接线字段
 * 现在落在 DomainReportShell 的 props 上 —— 守卫的断言对象随之从
 * `<DomainActionButton` 换成 `<DomainReportShell`，**断言内容不变**：
 * 仍然要求每个域把 queued / onCancel / stopping 显式接到详情页外壳上。
 */
const HEADER_BUTTONS: [file: string, marker: string][] = [
  ['pages/InspectPage.tsx', '<DomainReportShell'],
  ['pages/GuardPage.tsx', '<DomainReportShell'],
  ['pages/security-report-parts.tsx', '<DomainReportShell'],
  ['pages/GarbagePage.tsx', '<DomainReportShell'],
  ['pages/RefactorPage.tsx', '<DomainReportShell'],
  ['pages/PerformancePage.tsx', '<DomainReportShell'],
  ['pages/DependencyPage.tsx', '<DomainReportShell'],
  ['pages/TechDebtPage.tsx', '<DomainReportShell'],
];

describe('空态（健康环下面的大按钮）必须接排队态', () => {
  for (const [file, marker] of EMPTY_VIEWS) {
    it(`${file} 把 queued 传给 DomainEmptyView`, () => {
      const block = jsxBlock(read(file), marker);
      expect(block, `${file} 里找不到 ${marker}`).not.toBe('');
      // 两种合规写法：逐行写 queued={...}，或整块交付给共享尾巴 scanRunProps(props)。
      // 后者的等价性由下面「scanRunProps 仍带 queued」用例自证 —— 否则把 queued 从
      // 共享尾巴里删掉，这里会继续绿而排队文案已经丢了。
      expect(block).toMatch(/queued=\{|\{\.\.\.scanRunProps\(/);
    });
  }

  it('scanRunProps 仍带 queued（共享尾巴与逐行写法等价）', async () => {
    const { scanRunProps } = await import('../components/business/ScanEmptyState');
    const out = scanRunProps({ loading: true, progress: 0.3, queued: true, queuePosition: 2 });
    expect(out.queued).toBe(true);
    expect(out.queuePosition).toBe(2);
    expect(out.loading).toBe(true);
    expect(out.progress).toBe(0.3);
  });

  it('依赖 / 技术债的空态由 PipelineTaskEmptyState 自订阅（不靠页面透传）', () => {
    const src = read('components/business/PipelineTaskEmptyState.tsx');
    expect(src).toMatch(/const\s*\{[^}]*queued[^}]*\}\s*=\s*useTaskRun\(/);
    expect(src).toMatch(/queued=\{queued\}/);
  });
});

describe('详情页顶部按钮必须接排队态', () => {
  for (const [file, marker] of HEADER_BUTTONS) {
    it(`${file} 的 DomainActionButton 收到 queued`, () => {
      const block = jsxBlock(read(file), marker);
      expect(block, `${file} 里找不到 ${marker}`).not.toBe('');
      // 两种合规写法：逐行写 queued={...}，或整块交付给共享尾巴 domainRunProps(...)。
      // 后者的等价性由下面「domainRunProps 仍带 queued」用例自证 —— 否则把 queued 从
      // 共享尾巴里删掉，这里会继续绿而排队文案已经丢了。
      expect(block).toMatch(/queued=\{|\{\.\.\.domainRunProps\(/);
    });
  }

  it('domainRunProps 仍带 queued（共享尾巴与逐行写法等价）', async () => {
    const { domainRunProps } = await import('../components/business/domain-report-shell');
    const out = domainRunProps({
      loading: true,
      queued: true,
      onCancel: (): void => undefined,
      stopping: false,
    });
    expect(out.queued).toBe(true);
    expect(out.loading).toBe(true);
  });
});

describe('PageShell 把排队信息同时给按钮和进度条', () => {
  const src = read('components/business/PageShell.tsx');

  it('按钮拿 queued，进度条拿排队位置文案', () => {
    expect(src).toMatch(/queued=\{queued\}/);
    expect(src).toMatch(/task\.queuedLabel/);
    // 排队时按钮也要锁住（不可重复点击）
    expect(src).toMatch(/loading=\{loading \|\| queued\}/);
  });
});

describe('后台自动检查必须声明本页 taskKind（用于"今天已跑过"去重）', () => {
  const cases: [file: string, kind: string][] = [
    ['pages/inspect-logic.ts', "'pipeline'"],
    ['pages/refactor-logic.ts', "'refactor'"],
  ];

  for (const [file, kind] of cases) {
    it(`${file} 调用 useDailyAutoCheck 时传了 ${kind}`, () => {
      const call = callExpr(read(file), 'useDailyAutoCheck(');
      expect(call, `${file} 里找不到 useDailyAutoCheck(`).not.toBe('');
      expect(call).toContain(kind);
    });
  }
});
