/**
 * 右侧「我发过的每一条」圆点导航（2026-11-25 晚）。
 *
 * 用户看着 WorkBuddy 的聊天页提的：「最右侧有一竖排横杠，悬浮显示我每次发送的内容，
 * 总共发了多少次、那次说了什么都有记录，想查直接点。给智汇码盾也加一个，
 * 但要圆点不要横杠」。
 *
 * 这里锁五件事，每一条都对应一种会让功能变味的具体失误：
 *
 * 1. 只收用户消息 —— 把 AI 发言也算进去，20 条讨论会变成 60 个点，刻度失去分辨率
 * 2. 位置是竖中线上的一小簇 —— 百分比方案会让 3 条发言就撒到整栏上下两端
 *    （用户拿 WorkBuddy 截图指出那边是「居中在右侧中间」，2026-11-25 深夜改的）
 * 3. 悬浮卡显示「第 k/N 条」—— 用户要的正是「总共发了多少次」
 * 4. 贴边的点，卡片改对齐方式 —— 否则首尾的卡片会有一半伸到消息区外被裁掉
 * 5. 少于两条不渲染 —— 一个点的「导航」没有导航价值
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageNavigator } from '../agent-chat/MessageNavigator';
import {
  NAV_MIN_DOTS,
  dotOffset,
  navAnchors,
  navStep,
  previewOf,
  tooltipAlign,
  topExpr,
} from '../agent-chat/message-nav-logic';
import type { ChatMessage } from '../agent-chat/chat-core';

function msg(over: Partial<ChatMessage> & { id: string }): ChatMessage {
  return {
    kind: 'user',
    agentKey: null,
    name: '你',
    content: '这条接口先别合并',
    failed: false,
    createdAt: new Date(2026, 10, 25, 21, 7).getTime(),
    ...over,
  };
}

const mine = (id: string, content: string, minute: number): ChatMessage =>
  msg({ id, content, createdAt: new Date(2026, 10, 25, 21, minute).getTime() });

const agent = (id: string, content: string): ChatMessage =>
  msg({ id, kind: 'agent', agentKey: 'claude', name: 'Claude', content });

describe('发言导航：锚点抽取', () => {
  it('只收用户消息，序号连续、时间取到分钟', () => {
    const anchors = navAnchors([
      mine('u1', '第一个问题', 7),
      agent('a1', 'Claude 的回答不该出现在导航里'),
      mine('u2', '第二个问题', 12),
    ]);
    expect(anchors.map((a) => a.id)).toEqual(['u1', 'u2']);
    expect(anchors.map((a) => a.ordinal)).toEqual([1, 2]);
    expect(anchors[0]?.stamp).toBe('21:07');
    expect(anchors[1]?.stamp).toBe('21:12');
  });

  it('正文折成一行并截断，空消息给占位而不是空白卡片', () => {
    expect(previewOf('第一行\n第二行\t缩进')).toBe('第一行 第二行 缩进');
    expect(previewOf('   ')).toBe('（空消息）');
    const long = previewOf('a'.repeat(200));
    expect(long.endsWith('…')).toBe(true);
    expect(long).toHaveLength(91);
  });

  it('整簇居中在竖中线上：一条在中线，三条对称、间距 12px', () => {
    // 2026-11-25 深夜改的规格：用户拿 WorkBuddy 截图指出「记录点居中在右侧中间，
    // 不是分散在上下整个页面」。旧规格（4% / 50% / 96%）正好反着来，已废弃。
    expect(dotOffset(0, 1)).toBe(0);
    expect([0, 1, 2].map((i) => dotOffset(i, 3))).toEqual([-12, 0, 12]);
    expect(navStep(3)).toBe(12);
  });

  it('条数多时压间距，但整簇高度封顶 —— 绝不铺满整栏', () => {
    const many = Array.from({ length: 80 }, (_, i) => dotOffset(i, 80));
    expect(many).toEqual([...many].sort((a, b) => a - b));
    // 80 条：480/(80-1) = 6px
    expect(navStep(80)).toBe(6);
    const span = Math.max(...many) - Math.min(...many);
    expect(span).toBeLessThanOrEqual(480);
    // 对称：首尾绝对值相等
    expect(Math.min(...many)).toBe(-Math.max(...many));
    // 间距有下限，再挤就分不清点了
    expect(navStep(5000)).toBe(3);
  });

  it('贴边判定：整簇居中时小规模全居中，超长对话的首尾才贴边', () => {
    expect(tooltipAlign(4)).toBe('top');
    expect(tooltipAlign(50)).toBe('center');
    expect(tooltipAlign(96)).toBe('bottom');

    const short = navAnchors([mine('u1', 'a', 1), mine('u2', 'b', 2), mine('u3', 'c', 3)]);
    expect(short.map((a) => a.align)).toEqual(['center', 'center', 'center']);

    const long = navAnchors(Array.from({ length: 80 }, (_, i) => mine(`x${i}`, 'q', i % 60)));
    expect(long[0]!.align).toBe('top');
    expect(long.at(-1)!.align).toBe('bottom');
  });

  it('定位表达式按符号拼，不产出 calc(50% + -12px)', () => {
    expect(topExpr(0)).toBe('calc(50%)');
    expect(topExpr(12)).toBe('calc(50% + 12px)');
    expect(topExpr(-12)).toBe('calc(50% - 12px)');
  });
});

describe('发言导航：和滚动条换位（2026-11-25 晚）', () => {
  /**
   * 用户：「把聊天绿色点和上面滚动竖条左右换一下位置」。
   * 换位后：滚动条占整栏最右缘，导航退到它左边。这条靠源码结构守 ——
   * 只要有人把导航挪回 flex 兄弟位置，滚动条就又被挤到里面去。
   */
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const area = readFileSync(join(SRC, 'agent-chat/chat-page-views.tsx'), 'utf-8');
  const nav = readFileSync(join(SRC, 'agent-chat/MessageNavigator.tsx'), 'utf-8');
  /** 注释里会写「不再用 shrink-0 mr-0.5」，不剥注释就是假红 */
  const navCode = nav.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('滚动区铺满整栏（滚动条贴最右），导航绝对定位压在它内侧', () => {
    // 旧结构是 flex 两列：`flex-1 flex min-w-0 min-h-0` + 导航当第二列
    expect(area).not.toContain('className="flex-1 flex min-w-0 min-h-0"');
    expect(area).toContain('h-full overflow-auto flex flex-col');
    expect(area).toContain('absolute inset-y-0 right-2 z-10');
    // 导航必须落在这个绝对定位的壳里面，不是滚动区的兄弟
    expect(area.indexOf('absolute inset-y-0 right-2 z-10')).toBeLessThan(
      area.indexOf('<MessageNavigator'),
    );
  });

  it('导航不再是 flex 列，且不挡消息区的文字选择', () => {
    expect(navCode).toContain('h-full w-4 pointer-events-none');
    expect(navCode).not.toContain('shrink-0 mr-0.5');
    // 可点区交给按钮自己开
    expect(navCode).toContain('pointer-events-auto flex h-4 w-4');
  });
});

describe('发言导航：渲染', () => {
  const html = renderToStaticMarkup(
    <MessageNavigator
      messages={[
        mine('u1', '把 Agent 图标改成常亮', 7),
        agent('a1', '改完了'),
        mine('u2', '再跑一遍全量测试', 12),
        mine('u3', '顺便核对 dist 产物', 20),
      ]}
    />,
  );

  it('圆点定位是居中的 calc 表达式，不是铺满整栏的百分比', () => {
    expect(html).toContain('calc(50% - 12px)');
    expect(html).toContain('calc(50%)');
    expect(html).toContain('calc(50% + 12px)');
    expect(html).not.toContain('top:4%');
    expect(html).not.toContain('top:96%');
  });

  it('每条用户发言一个圆点（AI 发言不占点）', () => {
    expect(html.match(/data-nav-dot=/g)).toHaveLength(3);
    expect(html).toContain('role="navigation"');
    expect(html).toContain('aria-label="发言导航"');
  });

  it('圆点不是横杠：6px 圆 + 悬停放大', () => {
    expect(html).toContain('h-1.5 w-1.5 rounded-full');
    expect(html).toContain('group-hover:h-2');
    expect(html).not.toContain('w-px');
    expect(html).not.toContain('h-3 w-px');
  });

  it('悬浮卡带「第 k/N 条」与时间，正是「总共发了几次、那次说了什么」', () => {
    expect(html).toContain('第 1/3 条');
    expect(html).toContain('第 2/3 条');
    expect(html).toContain('第 3/3 条');
    expect(html).toContain('21:12');
    expect(html).toContain('再跑一遍全量测试');
    // 卡片默认隐藏，hover 才出现
    expect(html).toContain('group-hover:block');
    expect(html).toContain('role="tooltip"');
  });

  it('每个点都是可点按钮，带完整可读名（含内容与序号）', () => {
    expect(html).toContain('aria-label="跳到第 2/3 条发言：再跑一遍全量测试"');
    expect(html).toContain('<button');
  });

  it('只有一条用户发言时不渲染导航', () => {
    const single = renderToStaticMarkup(
      <MessageNavigator messages={[mine('u1', '只问了一句', 7), agent('a1', '答完了')]} />,
    );
    expect(single).toBe('');
    expect(NAV_MIN_DOTS).toBe(2);
  });
});
