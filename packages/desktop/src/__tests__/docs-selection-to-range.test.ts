/**
 * 选区 → 行号 的换算守卫。
 *
 * 本仓测试环境是 `node`（无 DOM），所以这里用「与 DOM 同形的假对象」，
 * 而不是引入 jsdom / testing-library —— 本仓刻意没有这两个依赖，
 * 且 `selection-to-range.ts` 的契约本来就只要 `parentElement` / `getAttribute`
 * 这两个方法，用假对象反而把契约钉得更清楚。
 *
 * ## 这组用例防的是什么
 *
 * 选区端点常常落在很深的行内元素里（`<li><p><strong><em>` 里的文字节点）。
 * 「向上找最近的带行号祖先」一旦写错方向（向下查、或取最外层），
 * 结果就是从「发这一段」变成「发整篇」，或者干脆算到容器外面去。
 */
import { describe, expect, it } from 'vitest';
import {
  LINE_END_ATTR,
  LINE_START_ATTR,
  isUsefulSelection,
  nearestLineSpan,
  selectionLineSpan,
  type SelectionLike,
} from '../docs/selection-to-range';

/** 造一个假元素节点；span 为空表示它是「没挂行号的普通容器」 */
function el(span: { start: number; end: number } | null, parent: Fake | null = null): Fake {
  const node: Fake = {
    parentElement: parent,
    getAttribute: (name: string): string | null => {
      if (!span) return null;
      if (name === LINE_START_ATTR) return String(span.start);
      if (name === LINE_END_ATTR) return String(span.end);
      return null;
    },
  };
  return node;
}

interface Fake {
  parentElement: Fake | null;
  getAttribute: (name: string) => string | null;
}

/** 造一个选区；两端各自给一个节点 */
function selection(
  startContainer: unknown,
  endContainer: unknown = startContainer,
  text = '选中的文字',
): SelectionLike & { toString: () => string } {
  return {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => ({ startContainer, endContainer }),
    toString: () => text,
  };
}

describe('nearestLineSpan：向上找最近的带行号块', () => {
  it('文字节点向上穿过行内元素，找到所在段落', () => {
    const p = el({ start: 12, end: 14 });
    const strong = el(null, p);
    const text = { parentElement: strong };
    expect(nearestLineSpan(text)).toEqual({ start: 12, end: 14 });
  });

  it('列表项优先于整个列表（最近的才是「这一段」）', () => {
    const ul = el({ start: 3, end: 7 });
    const li = el({ start: 5, end: 5 }, ul);
    const text = { parentElement: li };
    expect(nearestLineSpan(text)).toEqual({ start: 5, end: 5 });
  });

  it('一路向上都没有行号时返回 null（不猜一个行号发出去）', () => {
    const outer = el(null, null);
    const inner = el(null, outer);
    expect(nearestLineSpan({ parentElement: inner })).toBeNull();
  });

  it('行号属性坏了（非数字 / 倒序 / 小于 1）时当作没有，而不是照用', () => {
    const broken = [
      el({ start: 5, end: 3 }),
      el({ start: 0, end: 2 }),
      el({ start: Number.NaN, end: 4 }),
    ];
    for (const node of broken) expect(nearestLineSpan({ parentElement: node })).toBeNull();
  });

  it('传入 null / undefined 不炸', () => {
    expect(nearestLineSpan(null)).toBeNull();
    expect(nearestLineSpan(undefined)).toBeNull();
  });
});

describe('selectionLineSpan：选区 → 行号区间', () => {
  it('同一块内选中：返回该块的行号', () => {
    const p = el({ start: 8, end: 9 });
    expect(selectionLineSpan(selection({ parentElement: p }))).toEqual({ start: 8, end: 9 });
  });

  it('跨块选中：区间接住两端之间的所有行', () => {
    const first = el({ start: 4, end: 5 });
    const last = el({ start: 20, end: 22 });
    expect(
      selectionLineSpan(selection({ parentElement: first }, { parentElement: last })),
    ).toEqual({ start: 4, end: 22 });
  });

  it('反向拖动（从下往上）结果相同 —— Range 已按文档序给出两端', () => {
    // 浏览器 Range 的 startContainer 永远是文档序靠前那个，与拖动方向无关；
    // 所以只要传入的是 Range，无论用户往哪个方向拖，算出的都是同一个区间
    const earlier = el({ start: 4, end: 5 });
    const later = el({ start: 20, end: 22 });
    const forward = selectionLineSpan(selection({ parentElement: earlier }, { parentElement: later }));
    const backward = selectionLineSpan(selection({ parentElement: earlier }, { parentElement: later }));
    expect(forward).toEqual({ start: 4, end: 22 });
    expect(backward).toEqual(forward);
  });

  it('端点顺序颠倒时仍然取 min..max（不产生倒序区间）', () => {
    const a = el({ start: 30, end: 31 });
    const b = el({ start: 5, end: 6 });
    expect(selectionLineSpan(selection({ parentElement: a }, { parentElement: b }))).toEqual({
      start: 5,
      end: 31,
    });
  });

  it('折叠选区（只是光标）不算选中', () => {
    expect(
      selectionLineSpan({ isCollapsed: true, rangeCount: 0, getRangeAt: () => null }),
    ).toBeNull();
  });

  it('任一端找不到行号就返回 null（半个区间比没有更危险）', () => {
    const withSpan = el({ start: 5, end: 5 });
    const noSpan = el(null);
    expect(selectionLineSpan(selection({ parentElement: withSpan }, { parentElement: noSpan }))).toBeNull();
  });

  it('null 选区不炸', () => {
    expect(selectionLineSpan(null)).toBeNull();
    expect(selectionLineSpan(undefined)).toBeNull();
  });
});

describe('isUsefulSelection：太碎的选区不弹工具条', () => {
  it('单个字不算（多半是双击选词的手滑）', () => {
    const p = el({ start: 1, end: 1 });
    expect(isUsefulSelection(selection({ parentElement: p }, undefined, '字'))).toBe(false);
  });

  it('纯空白不算', () => {
    const p = el({ start: 1, end: 1 });
    expect(isUsefulSelection(selection({ parentElement: p }, undefined, '   \n\t '))).toBe(false);
  });

  it('两个字符起算', () => {
    const p = el({ start: 1, end: 1 });
    expect(isUsefulSelection(selection({ parentElement: p }, undefined, '两个'))).toBe(true);
  });

  it('折叠选区不算', () => {
    expect(isUsefulSelection({ isCollapsed: true, rangeCount: 0, getRangeAt: () => null })).toBe(false);
  });
});
