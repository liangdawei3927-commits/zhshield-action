/**
 * A1：参谋档案正文检索（16 号稿 §7.1）。
 *
 * 这些断言钉的是「为什么选这几条」：冲突 > 同场景 > 同标签 > 时间近；
 * 条数与 token 预算是硬上限；解析必须吃得下现有档案的两种格式。
 */
import { describe, expect, it } from 'vitest';
import {
  estimateTokens,
  parseIndexEntries,
  parseLogEntries,
  queryTerms,
  selectStaffEntries,
} from '../agent-chat/staff-retrieval';

const INDEX = [
  '# 索引',
  '',
  '## 2026-11',
  '',
  '- 11-09 `responsibility-boundary` 门禁只管放行，不兼巡检 → judgment-log#2026-11-09-responsibility-boundary 【回溯】',
  '- 11-12 `self-reversal` 两天内推翻上一条 → judgment-log#2026-11-12-self-reversal 【回溯】',
  '',
  '## 2026-12',
  '',
  '- 12-01 `finish-before-pivot` 先收尾，再做新的 → judgment-log#2026-12-01-finish-before-pivot 【亲口】',
  '- 12-01 `cost-control` 会话轮次要有上限 → judgment-log#2026-12-01-cost-control 【亲口】',
].join('\n');

const LOG = [
  '# 判断日志',
  '',
  '### 2026-11-09 · 门禁该不该像哨兵一样常驻运行',
  '',
  '- 场景：门禁系统首页是「一键扫描」按钮，用户在判断它该是扫描器还是守门器',
  '- 判断：门禁应常驻运行，不是一键扫描；全仓体检是巡检的职责',
  '- 依据：类比小区门卫与楼宇门禁',
  '- 结果：常驻语义是否落实未核',
  '- 标签：responsibility-boundary',
  '- origin: retro',
  '',
  '### 2026-11-12 · 推翻上一条：合规基线改归安全中心',
  '',
  '- 场景：重新考虑 2026-11-11 的结论；也涉及先做新的还是先收尾的旧讨论',
  '- 判断：归安全中心，不归项目体检',
  '- 结果：**两天后被自己推翻**',
  '- 标签：self-reversal',
  '- superseded-by: 2026-11-12-duplicate-entry',
  '- origin: retro',
  '',
  '### 2026-12-01 · 改判断可以，但先把手上的活收尾',
  '',
  '- 场景：用户在判断「昨天定的今天觉得不对」时先做新的还是先收尾',
  '- 判断：先收尾——把旧的做完，再按新的来',
  '- 结果：当场确认，无需回填',
  '- 标签：finish-before-pivot',
  '- origin: user',
  '',
  '### 2026-12-01 · 会话轮次要不要封顶',
  '',
  '- 场景：用户在问会话三档模式的轮次上限',
  '- 判断：会话三档模式，10 轮封顶',
  '- 依据：用户明确表示不愿意为不必要的运行付费；七家常驻会持续消耗资源，轮次不封顶会让会话无限延长，最终用户要为此承担成本。',
  '- 结果：待回填',
  '- 标签：cost-control',
  '- origin: user',
].join('\n');

describe('解析现有档案格式', () => {
  it('索引行解析出日期、tag、指针与来源', () => {
    const entries = parseIndexEntries(INDEX);
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({
      entryId: '2026-11-09-responsibility-boundary',
      date: '2026-11-09',
      tag: 'responsibility-boundary',
      origin: 'retro',
    });
    expect(entries[2]).toMatchObject({
      entryId: '2026-12-01-finish-before-pivot',
      origin: 'user',
    });
  });

  it('正文按 ### 分条，字段与 ID 都能读出来', () => {
    const entries = parseLogEntries(LOG);
    expect(entries).toHaveLength(4);
    expect(entries[0].entryId).toBe('2026-11-09-responsibility-boundary');
    expect(entries[0].fields['场景']).toContain('一键扫描');
    expect(entries[1].supersededBy).toBe('2026-11-12-duplicate-entry');
    expect(entries[2].origin).toBe('user');
  });
});

describe('排序：场景相关度优先，同分时冲突 > 同标签 > 时间近', () => {
  it('相关候选里，冲突项排在同场景之前', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: '合规基线 门禁',
      maxEntries: 2,
      maxTokens: 1200,
    });
    expect(result.entries[0].entryId).toBe('2026-11-12-self-reversal');
    expect(result.entries[1].entryId).toBe('2026-11-09-responsibility-boundary');
  });

  it('相同场景分下冲突项优先', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: '先收尾 还是 先做新的',
      maxEntries: 1,
      maxTokens: 1200,
    });
    expect(result.entries[0].entryId).toBe('2026-11-12-self-reversal');
  });

  it('更高场景分压过低分冲突项', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: '昨天定的今天觉得不对，先做新的还是先收尾？',
      maxEntries: 1,
      maxTokens: 1200,
    });
    expect(result.entries[0].entryId).toBe('2026-12-01-finish-before-pivot');
  });

  it('查询命中 tag 时选中对应条目', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: 'cost-control 的轮次上限是多少',
      maxEntries: 1,
      maxTokens: 1200,
    });
    expect(result.entries[0].entryId).toBe('2026-12-01-cost-control');
  });

  it('没有查询词命中时按时间近兜底', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: '苹果香蕉',
      maxEntries: 2,
      maxTokens: 1200,
    });
    expect(result.entries.map((e) => e.entryId)).toEqual([
      '2026-12-01-finish-before-pivot',
      '2026-12-01-cost-control',
    ]);
  });
});

describe('预算与降级', () => {
  it('maxEntries 是硬上限，超出部分记 skipped', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: '苹果香蕉',
      maxEntries: 1,
      maxTokens: 1200,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.skipped).toBe(3);
  });

  it('token 预算不够时宁可不选，也不截断条目', () => {
    const result = selectStaffEntries(INDEX, LOG, {
      query: 'cost-control',
      maxEntries: 1,
      maxTokens: 100,
    });
    expect(result.entries).toHaveLength(0);
    expect(result.body).toBe('');
    expect(result.tokens).toBe(0);
    expect(result.skipped).toBeGreaterThan(0);
  });

  it('没有正文文件时只回索引，不编造正文', () => {
    const result = selectStaffEntries(INDEX, '', {
      query: '门禁',
      maxEntries: 5,
      maxTokens: 1200,
    });
    expect(result.entries).toHaveLength(0);
    expect(result.body).toBe('');
  });
});

describe('⚠ 未回填/未验证条目（index.md 头部约定）', () => {
  const WARN_INDEX = [
    '# 索引',
    '',
    '## 2026-11',
    '',
    '- 11-30 `cost-control` Agent 按需唤醒，不做七家常驻 ⚠ 未实现 → judgment-log#2026-11-30-cost-control 【回溯】',
  ].join('\n');

  const WARN_LOG = [
    '# 判断日志',
    '',
    '### 2026-11-30 · Agent 该常驻还是按需唤醒',
    '',
    '- 场景：七个 Agent 是否要一直运行',
    '- 判断：按需唤醒、无事休眠；@ 时唤醒',
    '- 结果：未实现（被更细的 @ 规则取代，休眠语义未落地）',
    '- 标签：cost-control',
    '- origin: retro',
  ].join('\n');

  it('解析出 unverified，summary 去掉 ⚠ 与它后面的尾巴', () => {
    const entries = parseIndexEntries(WARN_INDEX);
    expect(entries).toHaveLength(1);
    expect(entries[0].unverified).toBe(true);
    expect(entries[0].summary).toBe('Agent 按需唤醒，不做七家常驻');
    // 无标记的行照旧
    expect(parseIndexEntries(INDEX).every((e) => !e.unverified)).toBe(true);
  });

  it('⚠ 条目正文照常注入，但不进 conflicts（「未实现」不是活跃矛盾）', () => {
    // 「结果」含「取代」→ 词法上是冲突；但索引行带 ⚠，不得作为矛盾提示引文
    const result = selectStaffEntries(WARN_INDEX, WARN_LOG, {
      query: '按需唤醒 常驻',
      maxEntries: 5,
      maxTokens: 1200,
    });
    expect(result.entries.map((e) => e.entryId)).toContain('2026-11-30-cost-control');
    expect(result.body).toContain('休眠语义未落地');
    expect(result.conflicts).toEqual([]);
  });

  it('同一内容去掉 ⚠ 后会进 conflicts（对照组，锁住判据是标记而非内容）', () => {
    const result = selectStaffEntries(
      WARN_INDEX.replace(' ⚠ 未实现', ''),
      WARN_LOG,
      { query: '按需唤醒 常驻', maxEntries: 5, maxTokens: 1200 },
    );
    expect(result.conflicts.map((e) => e.entryId)).toEqual(['2026-11-30-cost-control']);
  });
});

describe('估算与查询词', () => {
  it('token 估算对中文按字、英文按四字符', () => {
    expect(estimateTokens('门禁')).toBeGreaterThanOrEqual(2);
    expect(estimateTokens('abcdefgh')).toBe(2);
  });

  it('中文查询切成二元组，ASCII 保留词', () => {
    const terms = queryTerms('门禁 cost-control');
    expect(terms).toContain('门禁');
    expect(terms).toContain('cost-control');
    expect(queryTerms('先做新的还是先收尾')).not.toContain('还是');
  });
});
