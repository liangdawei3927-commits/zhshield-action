/**
 * 群聊 / Agent 页面的文案必须有译文（2026-11-25 实测缺陷）。
 *
 * 背景：`chat-page-views.tsx` 里写着 `t('chat.emptyHint')` / `t('chat.emptyHint2')` /
 * `t('chat.disclaimerDocs')`，而 locale 目录里**根本没有 `chat` 这个分组**。i18next 找不到键时
 * 返回键名本身，于是界面上直接显示「chat.emptyHint」——不是空字符串，用户看到的是这个。
 *
 * 这类缺陷不会被「五语种键一致性」测试抓到：五语种**都缺同一个键**时，彼此依然完全一致。
 * 所以本用例反过来做：从**源码里实际用到的键**出发，逐个查译文是否存在。
 *
 * locale 直接从磁盘读（与 `packages/i18n` 的键一致性用例同一读法）：
 * 走 `@zh/i18n/locales/*` 子路径要经注入副本，多一层可能过期的东西，没必要。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCALE_DIR = resolve(SRC_DIR, '..', '..', 'i18n', 'locales');

/** 承载「多 Agent 讨论」这条产品线文案的源文件（相对 src） */
const SOURCE_FILES = [
  // 空态提示等文案已从 chat-page-views 拆进 MessageScrollBody（那次拆分为过
  // 400 行门禁）：用例若还盯着旧文件，会因为「一个 t() 都抽不到」而变红 ——
  // 那不代表文案丢了，只代表断言找错了地方
  'agent-chat/MessageScrollBody.tsx',
  // 写档账本条与权限说明：同样在这轮拆分里从旧文件搬出来的
  'agent-chat/TopicBanners.tsx',
  'agent-chat/chat-page-center.tsx',
  'components/layout/agent-workspace.tsx',
  'components/layout/workspace-switch.tsx',
  'docs/DocsSidebar.tsx',
  // 2026-11-26 多文档标签条：aria-label / title 全走 t()，缺键会直接把键名读给读屏
  'docs/DocTabs.tsx',
];

type Json = Record<string, unknown>;

function loadZhHans(): Json {
  return JSON.parse(readFileSync(resolve(LOCALE_DIR, 'zh-Hans.json'), 'utf-8')) as Json;
}

/** 按点分路径取值；缺失返回 undefined */
function lookup(obj: Json, dotted: string): unknown {
  let node: unknown = obj;
  for (const part of dotted.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Json)[part];
  }
  return node;
}

/**
 * 从源码中抽出所有 `t('xxx.yyy')` 的键名。
 *
 * 先剥注释再匹配：注释里举例写的键不是真实调用（本仓库踩过「断言命中注释」的坑）。
 */
function usedKeys(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const keys = new Set<string>();
  for (const m of stripped.matchAll(/\bt\(\s*['"]([a-zA-Z][\w.]*)['"]/g)) keys.add(m[1]!);
  return [...keys];
}

describe('多 Agent 页面文案都有译文', () => {
  const locale = loadZhHans();

  it.each(SOURCE_FILES)('%s 里用到的每个 t() 键在 zh-Hans 中都有非空译文', (file) => {
    const keys = usedKeys(readFileSync(resolve(SRC_DIR, file), 'utf-8'));
    // 抽不到键说明正则与源码写法脱节了，这条用例就退化成永远绿的空断言
    expect(keys.length, `${file} 未抽出任何 t() 键（正则失效？）`).toBeGreaterThan(0);

    const untranslated = keys.filter((k) => {
      const v = lookup(locale, k);
      return typeof v !== 'string' || v.trim() === '';
    });
    expect(untranslated, `${file} 中这些键没有译文（界面会直接显示键名）`).toEqual([]);
  });

  it('chat / agent 两个分组确实存在于 locale（历史缺陷：整个 chat 分组都缺）', () => {
    expect(locale.chat).toBeTypeOf('object');
    expect(locale.agent).toBeTypeOf('object');
  });

  it('工作区切换依赖的四个 layout 键仍然存在（标题栏按钮的唯一文案来源）', () => {
    for (const key of ['workspaceShield', 'workspaceAgent', 'switchToAgent', 'switchToShield']) {
      expect(lookup(locale, `layout.${key}`), `layout.${key}`).toBeTypeOf('string');
    }
  });
});
