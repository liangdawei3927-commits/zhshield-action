/**
 * 纯逻辑层单测（不涉及 vscode API）。
 *
 * 刻意直接测这三个模块而不是测 extension.ts：扩展入口依赖 vscode 运行时，
 * 只能靠手动装扩展验证；而「解析是否正确 / 合并是否毁数据 / 判定是否可信」
 * 这些真正会出错的地方都在纯函数里，必须能自动化覆盖。
 */
import { describe, expect, it } from 'vitest';
import { parseDiagnostics, groupByFile, buildIssuesForAi, severityRank } from '../diagnostics';
import { mergeMcpConfig, removeZhshieldFromConfig, hasZhshieldMcp } from '../mcp-config';
import {
  createSession,
  setDecisions,
  acceptedItems,
  countPending,
  buildAiTask,
  summarizeVerdict,
} from '../collaboration';
import type { ZhIssue } from '../diagnostics';

const issue = (over: Partial<ZhIssue> = {}): ZhIssue => ({
  ruleId: 'long-method',
  severity: 'warning',
  category: 'quality',
  message: '方法过长',
  file: '/p/src/a.ts',
  line: 10,
  column: 1,
  source: 'refactor',
  fingerprint: 'long-method:/p/src/a.ts:10',
  ...over,
});

describe('parseDiagnostics — 坏数据不能拖垮面板', () => {
  it('正常数据解析出 issues', () => {
    const d = parseDiagnostics({
      version: '1.0',
      project: { path: '/p', name: 'p' },
      generatedAt: '2026-11-24T00:00:00Z',
      summary: { total: 1, error: 0, warning: 1, info: 0 },
      issues: [issue()],
    });
    expect(d?.issues).toHaveLength(1);
    expect(d?.issues[0]!.ruleId).toBe('long-method');
  });

  it('非对象输入返回 null，不抛异常', () => {
    expect(parseDiagnostics(null)).toBeNull();
    expect(parseDiagnostics('x')).toBeNull();
    expect(parseDiagnostics(42)).toBeNull();
  });

  it('缺 file / message 的条目被丢弃（无法定位也无法展示）', () => {
    const d = parseDiagnostics({
      issues: [{ ...issue(), file: '' }, { ...issue(), message: '' }, issue()],
    });
    expect(d?.issues).toHaveLength(1);
  });

  it('非法 severity 降级为 info，不丢条目', () => {
    const d = parseDiagnostics({ issues: [{ ...issue(), severity: 'critical' }] });
    expect(d?.issues[0]!.severity).toBe('info');
  });

  it('line/column 非正数时收敛为 1（VSCode 会静默丢弃越界诊断）', () => {
    const d = parseDiagnostics({ issues: [{ ...issue(), line: 0, column: -5 }] });
    expect(d?.issues[0]!.line).toBe(1);
    expect(d?.issues[0]!.column).toBe(1);
  });

  it('issues 不是数组时不崩，返回空列表', () => {
    const d = parseDiagnostics({ issues: 'oops' });
    expect(d?.issues).toEqual([]);
  });
});

describe('severityRank', () => {
  it('映射到 VSCode 的 0/1/2 严重度', () => {
    expect(severityRank('error')).toBe(0);
    expect(severityRank('warning')).toBe(1);
    expect(severityRank('info')).toBe(2);
    expect(severityRank('nonsense')).toBe(3);
  });
});

describe('groupByFile / buildIssuesForAi', () => {
  it('同一文件的多条问题归到一组', () => {
    const d = parseDiagnostics({
      issues: [issue(), issue({ line: 20 }), issue({ file: '/p/src/b.ts' })],
    })!;
    const g = groupByFile(d);
    expect(g.get('/p/src/a.ts')).toHaveLength(2);
    expect(g.get('/p/src/b.ts')).toHaveLength(1);
  });

  it('给 AI 的文本带上验收指令（否则 AI 改完无从自查）', () => {
    const d = parseDiagnostics({ issues: [issue()] })!;
    const text = buildIssuesForAi(d);
    expect(text).toContain('zhshield accept');
    expect(text).toContain('long-method');
    expect(text).toContain(':10');
  });

  it('limit 生效，避免把上千条塞进上下文', () => {
    const many = Array.from({ length: 100 }, (_, i) => issue({ line: i + 1 }));
    const text = buildIssuesForAi(parseDiagnostics({ issues: many })!, 5);
    expect(text).toContain('前 5 条');
  });
});

describe('mergeMcpConfig — 绝不能破坏用户已有配置', () => {
  const others = {
    mcpServers: {
      github: { command: 'npx', args: ['-y', 'github-mcp'] },
    },
  };

  it('合并时保留用户已有的其他 server', () => {
    const out = mergeMcpConfig(others, '/abs/server.js');
    expect(out.mcpServers.github).toBeDefined();
    expect(out.mcpServers.zhshield).toEqual({ command: 'node', args: ['/abs/server.js'] });
  });

  it('空/非法现有配置也能生成合法结果', () => {
    for (const bad of [null, undefined, 'x', [], 5]) {
      const out = mergeMcpConfig(bad, '/s.js');
      expect(out.mcpServers.zhshield).toBeDefined();
    }
  });

  it('重复合并幂等（不会多出 zhshield2 之类）', () => {
    const once = mergeMcpConfig(others, '/a.js');
    const twice = mergeMcpConfig(once, '/b.js');
    expect(Object.keys(twice.mcpServers).sort()).toEqual(['github', 'zhshield']);
    expect(twice.mcpServers.zhshield!.args).toEqual(['/b.js']);
  });

  it('停用只摘 zhshield，别人的 server 原样留着', () => {
    const withBoth = mergeMcpConfig(others, '/s.js');
    const out = removeZhshieldFromConfig(withBoth);
    expect(out.mcpServers.zhshield).toBeUndefined();
    expect(out.mcpServers.github).toEqual({ command: 'npx', args: ['-y', 'github-mcp'] });
  });

  it('保留未知顶层字段（Claude Code 未来新增的键不该被抹掉）', () => {
    const out = mergeMcpConfig({ mcpServers: {}, futureKey: { a: 1 } }, '/s.js');
    expect((out as unknown as Record<string, unknown>).futureKey).toEqual({ a: 1 });
  });

  it('hasZhshieldMcp 判定准确', () => {
    expect(hasZhshieldMcp(mergeMcpConfig(null, '/s.js'))).toBe(true);
    expect(hasZhshieldMcp(others)).toBe(false);
    expect(hasZhshieldMcp(null)).toBe(false);
  });
});

describe('协作会话 — 真人决策优先', () => {
  const i1 = issue({ fingerprint: 'a', ruleId: 'a' });
  const i2 = issue({ fingerprint: 'b', ruleId: 'b' });
  const i3 = issue({ fingerprint: 'c', ruleId: 'c' });

  it('新建会话全部为 pending', () => {
    const s = createSession([i1, i2, i3]);
    expect(countPending(s)).toBe(3);
    expect(acceptedItems(s)).toHaveLength(0);
  });

  it('按 fingerprint 而非下标匹配决策（下标会错位到别的问题上）', () => {
    const s = createSession([i1, i2, i3]);
    const out = setDecisions(s, ['c'], 'accept');
    expect(out.items.map((i) => i.decision)).toEqual(['pending', 'pending', 'accept']);
  });

  it('跳过时记录理由', () => {
    const s = setDecisions(createSession([i1]), ['a'], 'skip', '业务上必须保留');
    expect(s.items[0]!.skipReason).toBe('业务上必须保留');
  });

  it('给 AI 的任务只含被接受的条目', () => {
    let s = createSession([i1, i2, i3]);
    s = setDecisions(s, ['a'], 'accept');
    s = setDecisions(s, ['b'], 'skip', '暂不处理');
    const task = buildAiTask(s, '/p');
    expect(task).toContain('只修复下列 1 个问题');
    expect(task).not.toContain('ruleId: b');
    expect(task).toContain('请勿修改');
  });

  it('没有任何接受项时明确拒绝，而不是给 AI 空任务乱改', () => {
    const s = setDecisions(createSession([i1]), ['a'], 'skip');
    expect(buildAiTask(s, '/p')).toContain('没有任何被接受的修复项');
  });

  it('任务说明要求 AI 自查验收（闭环的关键）', () => {
    const s = setDecisions(createSession([i1]), ['a'], 'accept');
    const task = buildAiTask(s, '/p');
    expect(task).toContain('zhshield accept');
    expect(task).toContain('不算修复');
  });
});

describe('summarizeVerdict — 新增问题必须压过已修复', () => {
  it('有 regressed 时 level=regressed，即使 fixed 更多', () => {
    const s = createSession([issue({ fingerprint: 'a' }), issue({ fingerprint: 'b' })]);
    s.items[0]!.verdict = 'fixed';
    s.items[1]!.verdict = 'regressed';
    const r = summarizeVerdict(s);
    expect(r.level).toBe('regressed');
    expect(r.fixed).toBe(1);
  });

  it('无 regressed 但有 persisting → persisting', () => {
    const s = createSession([issue({ fingerprint: 'a' })]);
    s.items[0]!.verdict = 'persisting';
    expect(summarizeVerdict(s).level).toBe('persisting');
  });

  it('全部修好 → fixed', () => {
    const s = createSession([issue({ fingerprint: 'a' })]);
    s.items[0]!.verdict = 'fixed';
    expect(summarizeVerdict(s).level).toBe('fixed');
  });

  it('尚未验证 → unverified（不能谎报成 clean）', () => {
    const s = createSession([issue({ fingerprint: 'a' })]);
    expect(summarizeVerdict(s).level).toBe('unverified');
  });
});
