import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { createRuleMetricsProvider, readDeclaredMetricKeys } from '../rule-metrics';
import type { SopRule } from '@zh/kernel';
import { composeRuleContext } from '../pipeline-runner-phase-helpers';

/**
 * 度量提供者：把「规则声明要什么」翻译成真实测量值。
 *
 * 这一层的职责边界：只回答「测到什么」，不回答「算不算通过」（那是 evalThreshold 的事）。
 * 因此每个用例都在守同一条铁律 —— **测不到就给不出，绝不拿近似值顶替**。
 */
describe('createRuleMetricsProvider', () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(tmpdir(), 'rule-metrics-provider-'));
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const rule = (overrides: Partial<SopRule> & { id: string }): SopRule =>
    ({
      name: overrides.id,
      domain: 'inspect',
      action: 'scan',
      source: 'official',
      description: '',
      status: 'active',
      executionMode: 'sync',
      severity: 'warning',
      applicableEngines: ['inspect'],
      tags: [],
      falsePositiveCount: 0,
      truePositiveCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      content: {},
      ...overrides,
    }) as SopRule;

  const writeSource = (relPath: string, content: string) => {
    const full = path.join(repoRoot, relPath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf-8');
  };

  describe('复杂度', () => {
    it('GIVEN 存在深层嵌套函数 WHEN 采集 THEN 五项指标均为真实测量值', () => {
      writeSource(
        'src/messy.ts',
        [
          'export function messy(a: number, b: number, c: number, d: number, e: number, f: number) {',
          '  if (a) {',
          '    for (let i = 0; i < b; i++) {',
          '      while (c) {',
          '        if (d) {',
          '          if (e) {',
          '            return f;',
          '          }',
          '        }',
          '      }',
          '    }',
          '  }',
          '  return 0;',
          '}',
        ].join('\n'),
      );

      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: {
            thresholds: {
              cyclomaticComplexity: 10,
              functionLength: 50,
              fileLength: 300,
              nestingDepth: 4,
              parameterCount: 5,
            },
          },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number> };

      expect(result.metrics).toBeDefined();
      const m = result.metrics!;
      // 五个指标必须都在：少一个就会被判「整条未执行」
      expect(Object.keys(m).sort()).toEqual([
        'cyclomaticComplexity',
        'fileLength',
        'functionLength',
        'nestingDepth',
        'parameterCount',
      ]);
      expect(m.parameterCount).toBe(6);
      expect(m.nestingDepth).toBeGreaterThanOrEqual(4);
      expect(m.cyclomaticComplexity).toBeGreaterThanOrEqual(5);
      expect(m.functionLength).toBeGreaterThan(10);
      expect(m.fileLength).toBe(14);
    });

    it('GIVEN 仓库里同时有源码与 node_modules WHEN 采集 THEN 只统计源码', () => {
      writeSource('src/ok.ts', 'export function small() {\n  return 1;\n}\n');
      writeSource(
        'node_modules/pkg/index.ts',
        'export function huge(a,b,c,d,e,f,g,h) {\n' +
          '  if (a) { if (b) { if (c) { if (d) { return 1 } } } }\n'.repeat(3) +
          '}\n',
      );

      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { parameterCount: 5 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number> };

      // 若把 node_modules 算进来，parameterCount 会是 8
      expect(result.metrics!.parameterCount).toBe(0);
    });

    it('GIVEN 源文件数超过上限 WHEN 采集 THEN 不给指标并说明原因', () => {
      writeSource('a.ts', 'export const a = 1;\n');
      writeSource('b.ts', 'export const b = 1;\n');

      const provider = createRuleMetricsProvider(repoRoot, { maxScanFiles: 1 });
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { fileLength: 300 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number>; unavailableReason?: string };

      expect(result.metrics).toBeUndefined();
      expect(result.unavailableReason).toContain('上限');
    });

    it('GIVEN 无任何源文件 WHEN 采集 THEN 不给指标', () => {
      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { fileLength: 300 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number>; unavailableReason?: string };

      expect(result.metrics).toBeUndefined();
      expect(result.unavailableReason).toContain('未找到可分析的源文件');
    });

    it('GIVEN 生成物目录（dist-electron）与打包产物 WHEN 采集 THEN 不算源码', () => {
      // 2026-10-29 实测：只匹配精确名 `dist` 时，desktop/dist-electron 下 12 个 800KB
      // 的 esbuild 产物被当成源码 ⇒ 耗时 250s、fileLength 虚高到 22435 行
      writeSource('src/ok.ts', 'export function small() {\n  return 1;\n}\n');
      writeSource(
        'packages/desktop/dist-electron/main-abc.js',
        'var a=1;' + 'function f(){if(a){while(a){return 1}}}'.repeat(500),
      );
      writeSource('src/legacy/thing.min.js', 'var x=1;'.repeat(1000));

      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { parameterCount: 5 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number> };

      expect(result.metrics!.parameterCount).toBe(0);
      expect(result.metrics!.nestingDepth).toBe(0);
    });

    it('GIVEN 测试资产（__tests__ 与 fixtures）WHEN 采集 THEN 不算产品代码', () => {
      // 2026-10-30 实测：遗漏这两个目录名时，fileLength 峰值取到 875 行的测试文件、
      // nestingDepth / parameterCount 取到故意构造的 fixture —— 规则报出的告警指向
      // 测试资产而不是待修的产品代码。口径与 @zh/refactor 的 isTestFixture 保持一致。
      writeSource('src/ok.ts', 'export function small() {\n  return 1;\n}\n');
      writeSource(
        'src/__tests__/huge.test.ts',
        'export function longFixture(a,b,c,d,e,f) {\n' +
          '  if (a) { if (b) { if (c) { if (d) { return 1 } } } }\n'.repeat(60) +
          '}\n',
      );
      writeSource(
        'src/__tests__/fixtures/deep.ts',
        'export function deep(a,b,c,d,e,f) {\n  if (a) { if (b) { if (c) { if (d) { if (e) { return 1 } } } } }\n}\n',
      );

      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { parameterCount: 5 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number> };

      // 若把测试资产算进来，parameterCount 会是 6
      expect(result.metrics!.parameterCount).toBe(0);
      expect(result.metrics!.nestingDepth).toBe(0);
    });

    it('GIVEN 目标根下嵌着另一个仓库 WHEN 采集 THEN 不统计该仓库的源码', () => {
      // 2026-11-10 实测：外层文档仓扫描报出 cyclomaticComplexity=15 /
      // functionLength=80 / fileLength=530，峰值全部来自被 .gitignore 排除的
      // 内层 monorepo —— 项目级指标跨了仓库边界，告警挂错了项目。
      writeSource('src/own.ts', 'export function small() {\n  return 1;\n}\n');
      writeSource('nested/.git/HEAD', 'ref: refs/heads/main\n');
      writeSource(
        'nested/src/messy.ts',
        'export function messy(a,b,c,d,e,f,g,h) {\n' +
          '  if (a) { if (b) { if (c) { if (d) { return 1 } } } }\n'.repeat(3) +
          '}\n',
      );

      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { parameterCount: 5 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number> };

      // 若把嵌套仓库算进来，parameterCount 会是 8，fileLength 会取 3+10 行
      expect(result.metrics!.parameterCount).toBe(0);
      expect(result.metrics!.fileLength).toBe(3);
    });

    it('GIVEN 存在超大源文件 WHEN 采集 THEN 整体放弃而非静默跳过', () => {
      writeSource('src/ok.ts', 'export function small() {\n  return 1;\n}\n');
      writeSource(
        'src/generated-blob.ts',
        'export const blob = "' + 'x'.repeat(600 * 1024) + '";\n',
      );

      const provider = createRuleMetricsProvider(repoRoot);
      const result = provider(
        rule({
          id: 'inspect.scan.official.complexity',
          content: { thresholds: { fileLength: 300 } },
        }),
        { repoRoot },
      ) as { metrics?: Record<string, number>; unavailableReason?: string };

      // 跳过该文件会让 fileLength 偏低 —— 那正是规则要抓的东西，不能悄悄漏掉
      expect(result.metrics).toBeUndefined();
      expect(result.unavailableReason).toContain('generated-blob.ts');
    });

    it('GIVEN 同一实例重复请求 WHEN 采集 THEN 复用同一份统计结果', () => {
      writeSource('src/a.ts', 'export function f() {\n  return 1;\n}\n');
      const provider = createRuleMetricsProvider(repoRoot);
      const r = rule({
        id: 'inspect.scan.official.complexity',
        content: { thresholds: { functionLength: 50 } },
      });

      expect(provider(r, { repoRoot })).toBe(provider(r, { repoRoot }));
    });
  });

  describe('readDeclaredMetricKeys — 与解释器同一口径', () => {
    it('复数 thresholds 取键名，单数 threshold 折叠为 value', () => {
      expect(
        readDeclaredMetricKeys(rule({ id: 'x', content: { thresholds: { a: 1, b: 2 } } })),
      ).toEqual(['a', 'b']);
      expect(readDeclaredMetricKeys(rule({ id: 'x', content: { threshold: 70 } }))).toEqual([
        'value',
      ]);
    });

    it('嵌套 schema（check 段）与扁平 schema 都能识别', () => {
      expect(
        readDeclaredMetricKeys(
          rule({ id: 'x', content: { check: { thresholds: { nestingDepth: 4 } } } }),
        ),
      ).toEqual(['nestingDepth']);
    });

    it('没有阈值声明时返回空数组（交给引擎判未执行，不算提供者出错）', () => {
      const provider = createRuleMetricsProvider(repoRoot);
      expect(readDeclaredMetricKeys(rule({ id: 'x', content: { patterns: ['a'] } }))).toEqual([]);
      expect(provider(rule({ id: 'x', content: {} }), { repoRoot })).toEqual({ metrics: {} });
    });
  });
});

describe('composeRuleContext 指标基线', () => {
  it('GIVEN 扫描的是仓库子目录 WHEN 仓库根有基线 THEN 继承仓库根的棘轮值', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'metric-baseline-'));
    try {
      mkdirSync(path.join(root, '.git'));
      writeFileSync(
        path.join(root, '.metric-baseline.json'),
        JSON.stringify({
          metrics: { 'inspect.scan.official.complexity': { functionLength: 80 } },
        }),
        'utf-8',
      );
      const sub = path.join(root, 'packages', 'desktop');
      mkdirSync(sub, { recursive: true });
      writeFileSync(path.join(sub, 'package.json'), '{}', 'utf-8');
      const context = composeRuleContext(sub, 'inspect');
      expect(context.extra?.metricBaseline).toEqual({
        'inspect.scan.official.complexity': { functionLength: 80 },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
