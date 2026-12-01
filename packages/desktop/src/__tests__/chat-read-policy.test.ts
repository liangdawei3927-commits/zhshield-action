/**
 * 未读清除口径（13 号稿 §1.2，未决 2）。
 *
 * ## 这组用例守的是哪一条验收
 *
 * 稿子验收用例 1：「App 关闭期间某群产生 3 条消息 → 下次打开 App，
 * 该行必须有红点」。侧边栏按最近活跃排序，而「有新消息」恰恰会让一个群
 * 变成最近活跃的那个 —— 冷启动若习惯性地进第一行并清红点，这条验收
 * 会在**最常见的场景**下失败，且测试里还看不出问题（红点确实曾经亮过）。
 *
 * 所以冷启动的选中必须先过 `pickBootGroup`，跳过有未读的群。
 *
 * ## 为什么只测纯函数
 *
 * `vitest.config.ts` 是 `environment: 'node'`，没有 DOM，hook 装不上。
 * 判定被有意拆成不依赖 React / IPC 的纯函数，就是为了能在这里直接验证；
 * 「红点画不画」在 `group-row-wechat.test.tsx`，两处不重叠。
 */
import { describe, expect, it } from 'vitest';
import { pickBootGroup, shouldAdvanceReadPoint } from '../agent-chat/chat-read-policy';

describe('冷启动自动进入哪个群', () => {
  const groups = (...rows: [string, boolean][]) =>
    rows.map(([id, unread]) => ({ id, unread }));

  it('一个群都没有 → 不选中（调用方会去建默认群）', () => {
    expect(pickBootGroup([])).toBeNull();
    expect(pickBootGroup(groups())).toBeNull();
  });

  it('全都没有未读 → 进最近活跃的那个（列表已按活跃排序）', () => {
    expect(pickBootGroup(groups(['a', false], ['b', false]))).toBe('a');
  });

  it('第一行有未读 → 跳过它，进下一个没有未读的', () => {
    expect(pickBootGroup(groups(['a', true], ['b', false]))).toBe('b');
  });

  it('连续几个都有未读 → 继续往后找', () => {
    expect(pickBootGroup(groups(['a', true], ['b', true], ['c', false]))).toBe('c');
  });

  it('全都有未读 → 停在列表，让用户自己点（红点由用户消化）', () => {
    expect(pickBootGroup(groups(['a', true], ['b', true]))).toBeNull();
  });

  it('保持列表顺序，不自己换排序（排序是产品口径，不是这里的职责）', () => {
    expect(pickBootGroup(groups(['z', false], ['a', false]))).toBe('z');
  });
});

describe('当前群收到新消息时能否推进已读位点', () => {
  it('窗口可见 + 有当前群 → 算读到', () => {
    expect(shouldAdvanceReadPoint({ activeGroupId: 'g1', documentVisible: true })).toBe(true);
  });

  it('窗口不可见（最小化 / 切到别的应用）→ 不算', () => {
    expect(shouldAdvanceReadPoint({ activeGroupId: 'g1', documentVisible: false })).toBe(false);
  });

  it('没有当前群 → 不算（不能给「没打开的群」写已读）', () => {
    expect(shouldAdvanceReadPoint({ activeGroupId: null, documentVisible: true })).toBe(false);
    expect(shouldAdvanceReadPoint({ activeGroupId: null, documentVisible: false })).toBe(false);
  });
});
