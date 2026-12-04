/**
 * R8 C5 纯逻辑测试：索引稳定 ID 迁移。
 *
 * 用 Node 内置 test runner（无新依赖）：
 *   node --test scripts/lib/staff-index-ids.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrateIndexText, slugTag } from './staff-index-ids.mjs';

const line = (date, tag, text) =>
  `- ${date.slice(5)} ${tag ? `\`${tag}\` ` : ''}${text} → judgment-log#${date} 【回溯】`;

test('同日多条用各自的 tag 生成唯一 ID', () => {
  const text = [
    '# 索引',
    line('2026-11-10', 'fake-pass-sensitive', '未检测项不得让人误以为满分'),
    line('2026-11-10', 'explainability', '评分解释必须与数据同处'),
  ].join('\n');

  const { text: after, changes } = migrateIndexText(text);

  assert.equal(changes.length, 2);
  assert.match(after, /judgment-log#2026-11-10-fake-pass-sensitive/);
  assert.match(after, /judgment-log#2026-11-10-explainability/);
});

test('重复执行是空操作（幂等）', () => {
  const once = migrateIndexText(line('2026-11-09', 'responsibility-boundary', '门禁只管放行'));
  const twice = migrateIndexText(once.text);

  assert.equal(twice.changes.length, 0);
  assert.equal(twice.text, once.text);
});

test('tag 缺失时退回同日序号', () => {
  const text = [
    line('2026-11-12', '', '第一条无标签'),
    line('2026-11-12', '', '第二条无标签'),
  ].join('\n');

  const { text: after } = migrateIndexText(text);

  assert.match(after, /judgment-log#2026-11-12-1/);
  assert.match(after, /judgment-log#2026-11-12-2/);
});

test('同日同 tag 重复时追加序号，保证全文唯一', () => {
  const text = [
    line('2026-12-01', 'cost-control', '第一条'),
    line('2026-12-01', 'cost-control', '第二条'),
  ].join('\n');

  const { text: after } = migrateIndexText(text);

  assert.match(after, /judgment-log#2026-12-01-cost-control\s/);
  assert.match(after, /judgment-log#2026-12-01-cost-control-2/);
});

test('非 judgment-log 指针与已迁移行原样保留', () => {
  const text = [
    '- 别的指针 → docs/16-号稿#3.2',
    '- 已迁移 → judgment-log#2026-11-10-fake-pass-sensitive 【回溯】',
    '- 未迁移 → judgment-log#2026-11-10 【回溯】',
  ].join('\n');

  const { text: after, changes } = migrateIndexText(text);

  assert.match(after, /docs\/16-号稿#3\.2/);
  assert.match(after, /judgment-log#2026-11-10-fake-pass-sensitive/);
  assert.equal(changes.length, 1);
});

test('slugTag 收敛大小写、空白与标点', () => {
  assert.equal(slugTag('  Cost Control! '), 'cost-control');
  assert.equal(slugTag('already-slug'), 'already-slug');
});
