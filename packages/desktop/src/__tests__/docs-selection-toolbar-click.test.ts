/**
 * 「点选区工具条上的『复制这几行』没反应」的回归测试。
 *
 * ## 症状
 *
 * 用户 2026-06-16 报：选中正文后工具条能正常弹出、行号也对（截图里显示
 * 「第 14–26 行」），但点按钮**完全没有反应**；而顶部栏的「复制路径」一直好用。
 *
 * ## 根因
 *
 * 工具条必须跟着选区走，只能挂在正文滚动容器**内部**（见组件注释）。而那个容器
 * 上挂着一个原生 `mousedown` 监听，用来在「开始拖新选区」时清掉旧状态 ——
 * 这是必要的，否则拖选过程中旧工具条会停在半空。
 *
 * 但按钮也是那个容器的后代：按下去的瞬间 `mousedown` 冒泡到容器 →
 * `setSpan(null)` → 组件 `if (!span || !pos) return null` → 按钮在 `click`
 * 触发之前就被卸载了。浏览器不会给一个已经被移除的元素派发 click，
 * 于是"点了没反应"。
 *
 * 顶部「复制路径」在 `ReaderHeader` 里、不是这个容器的后代，所以它不受影响 ——
 * 这个**不对称**是关键线索：能复制说明行号换算与剪贴板链路都是好的。
 *
 * ## 为什么这里测的是判定函数而不是整组件
 *
 * 本仓测试全跑在 `environment: 'node'`（无 DOM，也没有 jsdom 依赖），
 * 挂载组件这条路走不通。而这类缺陷的分界点其实只有一个布尔判断：
 * 「这次 mousedown 是不是落在工具条自己身上」。把它提成纯函数之后，
 * 这一条就是那个判断的可测替身 —— 它若被改回 `false`（例如以后有人图省事
 * 删掉这个 return 让逻辑"更简洁"），本文件的用例会红。
 */
import { describe, expect, it } from 'vitest';
import { isToolbarEvent } from '../docs/SelectionToolbar';

/** 同形假节点：只实现 `contains`，与组件里对 `barRef.current` 的用法一致 */
function fakeBar(own: unknown[]): { contains(node: never): boolean } {
  return { contains: (node: never) => own.includes(node) };
}

describe('选区工具条：按在自己身上不算「开始拖选」', () => {
  const button = { tag: 'button' };
  const bar = fakeBar([button]);

  it('按在工具条按钮上 → 是工具条事件（不放行清空，按钮才能活到 click）', () => {
    expect(isToolbarEvent(button, bar)).toBe(true);
  });

  it('按在正文别处 → 不是工具条事件（照常清空，开始拖新选区）', () => {
    expect(isToolbarEvent({ tag: 'p' }, bar)).toBe(false);
  });

  it('工具条还没挂载（ref 为 null）→ 不误判', () => {
    // 尚未完成第一次渲染时 `barRef.current` 是 null；此时任何 mousedown
    // 都该按「正文里的按下」处理，不能因为判不出就吞掉拖选
    expect(isToolbarEvent(button, null)).toBe(false);
  });

  it('事件没有 target（合成事件兜底）→ 不误判', () => {
    expect(isToolbarEvent(null, bar)).toBe(false);
    expect(isToolbarEvent(undefined, bar)).toBe(false);
  });
});
