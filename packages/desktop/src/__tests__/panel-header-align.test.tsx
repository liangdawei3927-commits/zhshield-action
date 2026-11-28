/**
 * 四栏栏头必须等高（2026-11-25 晚修）。
 *
 * 用户报障：「聊天页面顶部的四条分割线为啥不在一条水平线呢」。
 * 根因是四栏各画各的 `border-b`，高度各写一套：`py-2.5`+24px 内容 = 44、
 * `py-2.5`+28px 工具按钮 = 48、`h-10` = 40 —— 差 4/8px 肉眼一看就歪。
 *
 * 修法是把高度收敛到 `agent-chat/panel-header.ts` 的两个常量。这里守的是
 * 「别再各写一套」：栏头行必须引常量，且**不许**自带私有高度类。
 * 只断言具体数值（44）反而弱 —— 以后统一改成 40 也该过，只要四栏一致。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 同一顶行里的四个（五个，阅读区与主区互斥）栏头 */
const HEADER_FILES = [
  'agent-chat/ProviderRail.tsx',
  'agent-chat/GroupSidebar.tsx',
  'agent-chat/AgentBar.tsx', // TopicHeader 里的栏头实体（2026-11 从 ChatViews 拆出）
  'docs/DocsSidebar.tsx',
  'docs/DocReader.tsx',
];

/** 会改变栏头高度的类：自带任何一个就与别的栏不同高 */
const PRIVATE_HEIGHT = /\b(py-\d|h-\d+|h-\[)/;

function lines(f: string): string[] {
  return readFileSync(join(SRC, f), 'utf-8').split('\n');
}

describe('聊天页栏头等高', () => {
  it('每个栏头都用 panel-header 的常量，不自己写高度', () => {
    const offenders: string[] = [];
    for (const file of HEADER_FILES) {
      const hits = lines(file).filter((l) => l.includes('PANEL_HEADER'));
      // 至少一处使用（import 那行也会命中，所以只要求非空）
      if (hits.length === 0) offenders.push(`${file}: 没有引用 PANEL_HEADER`);
      for (const l of hits) {
        if (l.includes('import')) continue;
        // 去掉常量本身再查私有高度：模板串里 `${PANEL_HEADER}` 不含 py-/h-
        if (PRIVATE_HEIGHT.test(l)) offenders.push(`${file}: 自带高度 → ${l.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * 2026-11-26 起 panel-header.ts 还导出 `PANEL_GUTTER` / `VIEW_SLOT`（横向内边距与
   * 视图切换位，用于让聊天 ⇄ 文档那枚图标切换时不左右跳）。断言因此改成
   * 「**高度**只能出现在两个常量里」：多出来的常量若偷偷带 h-/py-，照样会把栏头顶高。
   */
  it('高度只存在于两个常量里：一个定高 + 一个可换行的 min-h 变体', () => {
    const src = readFileSync(join(SRC, 'agent-chat/panel-header.ts'), 'utf-8');
    const consts = [...src.matchAll(/export const ([A-Z_]+) =\s*'([^']+)'/g)].map((m) => ({
      name: m[1]!,
      cls: m[2]!,
    }));
    const sized = consts.filter((c) => /\bh-\d+\b|\bmin-h-/.test(c.cls));
    expect(sized.map((c) => c.name)).toEqual(['PANEL_HEADER', 'PANEL_HEADER_WRAP']);
    // 定高那份必须是固定高度，不是 min-h（否则内容一变又不同高）
    expect(sized[0]!.cls).toMatch(/\bh-\d+\b/);
    expect(sized[0]!.cls).not.toMatch(/\bmin-h-/);
    // 可换行那份用 min-h 兜下限，单行时与定高一致
    expect(sized[1]!.cls).toMatch(/\bmin-h-/);
    expect(sized[1]!.cls).toContain('py-');
    // 其余常量（gutter / 视图切换位）不许带高度类，否则栏头又会被它们顶高
    for (const other of consts.filter((c) => !sized.includes(c))) {
      expect(other.cls, other.name).not.toMatch(/\bh-\d+\b|\bmin-h-|\bpy-\d/);
    }
  });

  it('四栏的栏头都画 border-b（否则不是「四条线」而是三条）', () => {
    const missing = HEADER_FILES.filter(
      (f) => !readFileSync(join(SRC, f), 'utf-8').includes('PANEL_HEADER'),
    );
    expect(missing).toEqual([]);
    const constSrc = readFileSync(join(SRC, 'agent-chat/panel-header.ts'), 'utf-8');
    // 两条边框都写在常量里，四栏共享同一份，不可能只有部分有边框
    expect(constSrc.match(/border-b border-zh-line/g)?.length).toBe(2);
  });
});
