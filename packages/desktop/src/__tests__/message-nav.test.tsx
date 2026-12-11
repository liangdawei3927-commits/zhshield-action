/**
 * 右侧「我发过的每一条」圆点导航。
 *
 * 2026-11-25 晚：用户看着 WorkBuddy 的聊天页提的「最右侧一竖排横杠，悬浮显示
 * 我每次发送的内容……给智汇码盾也加一个，但要圆点不要横杠」。
 *
 * 2026-11-27：改成风琴式 —— 平时仍是绿点、最后一个常亮；悬停原地展开成长条，
 * 里面是那次发言的正文与时间；点整条直接跳过去。
 *
 * 2026-12-07：悬停内容卡片放大（13px、最多三行）并整块可点 —— 用户反馈
 * 「卡片有点小、文字太小」「只能点圆点，点卡片跳不了」。
 *
 * 这里锁八件事，每一条都对应一种会让功能变味的具体失误：
 *
 * 1. 只收用户消息 —— 把 AI 发言也算进去，20 条讨论会变成 60 个点，刻度失去分辨率
 * 2. 位置是竖中线上的一小簇 —— 百分比方案会让 3 条发言就撒到整栏上下两端
 * 3. 平时是圆点不是横杠 —— 一字排开的横杠会像「滚动条刻度」
 * 4. 悬停展开成长条；放大的内容卡片必须紧贴长条、不留空隙（空隙会让 hover 丢失），
 *    且卡片整块可点 —— 否则用户还要先去对准 6px 的点
 * 5. 长条内容既要有正文也要有时间 —— 用户要的是「那次说了什么」
 * 6. 点整条即跳转 —— 展开不是终点，跳过去才是
 * 7. 最后一个点常亮 —— 一眼看出「我现在聊到哪儿了」，不用数点
 * 8. 卡片上的悬停索引是冻结的 —— 卡片比点间距高，不拦冒泡会被反算成相邻条
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageNavigator } from '../agent-chat/MessageNavigator';
import {
  BAR_MIN_W,
  NAV_MIN_DOTS,
  accordionWidth,
  dotOffset,
  navAnchors,
  navStep,
  previewOf,
  topExpr,
  indexAtY,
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

  it('贴边判定已随「整列展开」取消：展开层居中并自带滚动，不再需要逐点贴边', () => {
    // 第一版按点逐个贴顶/贴底；改成整列展开后，一叠横条整体居中、超高则自身滚动，
    // 逐点贴边反而会让这一叠上下错位。锚点里不该再有 align 字段。
    const anchors = navAnchors([mine('u1', 'a', 1), mine('u2', 'b', 2)]);
    expect('align' in (anchors[0] ?? {})).toBe(false);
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
  // 滚动区本体与导航外壳分居两个文件（`MessageScrollBody` 是后拆出来的），
  // 判据跨文件成立：滚动区自己铺满，导航绝对定位压在它内侧
  const scroll = readFileSync(join(SRC, 'agent-chat/MessageScrollBody.tsx'), 'utf-8');
  const area = readFileSync(join(SRC, 'agent-chat/chat-page-views.tsx'), 'utf-8');
  const nav = readFileSync(join(SRC, 'agent-chat/MessageNavigator.tsx'), 'utf-8');
  /** 注释里会写「不再用 shrink-0 mr-0.5」，不剥注释就是假红 */
  const navCode = nav.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('滚动区铺满整栏（滚动条贴最右），导航绝对定位压在它内侧', () => {
    // 旧结构是 flex 两列：`flex-1 flex min-w-0 min-h-0` + 导航当第二列
    expect(scroll).not.toContain('className="flex-1 flex min-w-0 min-h-0"');
    expect(area).not.toContain('className="flex-1 flex min-w-0 min-h-0"');
    // 2026-11-30：「管理Agent」面板移到滚动区外，滚动区从 `h-full` 改成
    // `flex-1 min-h-0`（外层变成 flex 列）—— 判据仍是「滚动区自己铺满，
    // 导航压在它内侧」，不是 flex 兄弟。
    // 2026-12-07：横滚关闭（`overflow-y-auto overflow-x-hidden`，那条压在输入框
    // 上方的「假进度条」就是它的横向滚动条拇指），判据不变、只换了滚动轴写法。
    expect(scroll).toContain('flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col');
    expect(area).toContain('absolute inset-y-0 right-2 z-10');
    // 导航必须落在这个绝对定位的壳里面，不是滚动区的兄弟
    expect(area.indexOf('absolute inset-y-0 right-2 z-10')).toBeLessThan(
      area.indexOf('<MessageNavigator'),
    );
  });

  it('导航是绝对定位的 16px 窄列，不再是会挤压滚动区的 flex 兄弟', () => {
    expect(navCode).toContain('relative h-full w-4');
    expect(navCode).not.toContain('shrink-0 mr-0.5');
    expect(navCode).toContain('pointer-events-auto flex h-4');
  });

  it('整列自己接指针事件 —— 「上下滑动」靠它，而不是每个点各自 hover', () => {
    // 点的可点区 16px、间距 12px，相邻重叠 4px；若让每个点自己 onMouseEnter，
    // 重叠带里会选错条。所以悬停判定必须在整列上按纵坐标反算。
    expect(navCode).toContain('onPointerMove');
    expect(navCode).toContain('indexAtY');
    expect(navCode).not.toContain('onMouseEnter');
    expect(navCode).not.toContain('onMouseLeave');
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

  it('平时是等宽圆点：静止态全部落在 6px 基线', () => {
    expect(html).toContain('rounded-full');
    expect(html).not.toContain('w-px');
    expect(html).not.toContain('h-3 w-px');
    // 未悬停时每条都是 6px 基线宽，视觉上就是一排等大的小圆点
    expect(html.match(/data-nav-w="6"/g)).toHaveLength(3);
  });
});

describe('发言导航：风琴阶梯（对齐 Cursor 的 conversation-minimap）', () => {
  /**
   * 用户两次说「风琴还是没有」，并要求先查 Cursor 实现。
   *
   * 从 Cursor 产物 (workbench.glass.main.css) 逆出的真实规则：
   *
   *   --minimap-distance: abs(var(--minimap-index) - var(--minimap-hover-index,-1000))
   *   width: calc(6px
   *     + 6px*clamp(0, 1 - distance, 1)
   *     + 4px*clamp(0, 2 - distance, 1)
   *     + 2px*clamp(0, 3 - distance, 1)
   *     + 2px*clamp(0, 4 - distance, 1))
   *
   * 展开成阶梯：距离 0→20、1→14、2→10、3→8、≥4→6。
   * 这是「鼠标那条最长，上下按距离递减」的扇形，既不是一次只开一条，
   * 也不是整列摊成卡片。
   */
  it('宽度阶梯与 Cursor 逐档一致', () => {
    expect(accordionWidth(5, 5)).toBe(20); // 鼠标那条
    expect(accordionWidth(4, 5)).toBe(14); // 上一条
    expect(accordionWidth(6, 5)).toBe(14); // 下一条
    expect(accordionWidth(3, 5)).toBe(10);
    expect(accordionWidth(7, 5)).toBe(10);
    expect(accordionWidth(2, 5)).toBe(8);
    expect(accordionWidth(8, 5)).toBe(8);
    expect(accordionWidth(1, 5)).toBe(6); // 4 条以外回到基线
    expect(accordionWidth(9, 5)).toBe(6);
    expect(BAR_MIN_W).toBe(6);
  });

  it('阶梯左右对称 —— 这是「扇形」而不是「单向展开」', () => {
    for (const d of [1, 2, 3, 4, 5]) {
      expect(accordionWidth(10 - d, 10)).toBe(accordionWidth(10 + d, 10));
    }
  });

  it('没有悬停时全部回到基线，不残留展开态', () => {
    const flat = Array.from({ length: 10 }, (_, i) => accordionWidth(i, undefined));
    expect(new Set(flat)).toEqual(new Set([6]));
  });
});

describe('发言导航：上下滑动的命中判定（indexAtY）', () => {
  /**
   * 用户：「上下滑动以风琴或者扇形展开」。
   *
   * 判定不能靠每个点自己的 hover —— 点的可点区 16px 高、间距 12px，
   * 相邻可点区重叠 4px，重叠带里选错条。改为整列接收 pointermove、
   * 用纵坐标反算索引。这里锁住换算本身。
   */
  // 整列 top=100、高 400 → 中线 300；5 条、步长 12 → 偏移 -24..+24
  const TOP = 100;
  const H = 400;
  const N = 5;

  it('正对某条时命中该条（中线=第 3 条）', () => {
    expect(indexAtY({ clientY: 300, rectTop: TOP, rectH: H, count: N })).toBe(2);
    expect(indexAtY({ clientY: 300 - 12, rectTop: TOP, rectH: H, count: N })).toBe(1);
    expect(indexAtY({ clientY: 300 - 24, rectTop: TOP, rectH: H, count: N })).toBe(0);
    expect(indexAtY({ clientY: 300 + 12, rectTop: TOP, rectH: H, count: N })).toBe(3);
    expect(indexAtY({ clientY: 300 + 24, rectTop: TOP, rectH: H, count: N })).toBe(4);
  });

  it('相邻可点区重叠带按中点归属，绝不两边都算给它', () => {
    // 第 2、3 条中点之间：偏上算第 2 条，偏下算第 3 条，不存在「两个都命中」
    expect(indexAtY({ clientY: 300 + 5, rectTop: TOP, rectH: H, count: N })).toBe(2);
    expect(indexAtY({ clientY: 300 + 7, rectTop: TOP, rectH: H, count: N })).toBe(3);
  });

  it('滑动时索引连续、单调，不会跳条', () => {
    const seq = [0, 1, 2, 3, 4].map((k) =>
      indexAtY({ clientY: 300 - 24 + k * 12, rectTop: TOP, rectH: H, count: N }),
    );
    expect(seq).toEqual([0, 1, 2, 3, 4]);
  });

  it('滑出整簇（含余量）后收回：返回 undefined 而非卡在首尾', () => {
    expect(indexAtY({ clientY: 300 - 24 - 30, rectTop: TOP, rectH: H, count: N })).toBeUndefined();
    expect(indexAtY({ clientY: 300 + 24 + 30, rectTop: TOP, rectH: H, count: N })).toBeUndefined();
    // 但余量之内仍然命中最近的端头，避免边缘抖动
    expect(indexAtY({ clientY: 300 - 24 - 5, rectTop: TOP, rectH: H, count: N })).toBe(0);
    expect(indexAtY({ clientY: 300 + 24 + 5, rectTop: TOP, rectH: H, count: N })).toBe(4);
  });

  it('偶数条也必须命中整数索引（曾经的 4.5 缺陷）', () => {
    /**
     * 10 条时 `(count-1)/2` 是 4.5。若先 `round(rel/step)` 再 `+4.5`，
     * 会吐出 5.5 这种非整数，`hoverIndex === idx` 永不成立，
     * 宽度按 d=0.5 算成 17px 而不是 20px —— 表现为「偶数条消息时风琴失灵」。
     * 5 条时 (count-1)/2 恰是整数 2，把这个缺陷完全掩盖了。
     */
    for (const count of [2, 4, 6, 10, 20]) {
      const step = navStep(count);
      const span = ((count - 1) / 2) * step;
      for (let i = 0; i < count; i += 1) {
        const y = 300 - span + i * step;
        const got = indexAtY({ clientY: y, rectTop: TOP, rectH: H, count });
        expect(Number.isInteger(got)).toBe(true);
        expect(got).toBe(i);
      }
    }
  });

  it('奇偶两种条数下，正对第 k 条都要命中第 k 条', () => {
    for (const count of [3, 5, 10, 11]) {
      const step = navStep(count);
      const span = ((count - 1) / 2) * step;
      const mid = Math.floor(count / 2);
      for (const k of [0, mid, count - 1]) {
        const y = 300 - span + k * step;
        expect(indexAtY({ clientY: y, rectTop: TOP, rectH: H, count })).toBe(k);
      }
    }
  });
});

describe('发言导航：静态渲染（未悬停）', () => {
  const html = renderToStaticMarkup(
    <MessageNavigator
      messages={[
        mine('u1', '把 Agent 图标改成常亮', 7),
        mine('u2', '再跑一遍全量测试', 12),
        mine('u3', '顺便核对 dist 产物', 20),
      ]}
    />,
  );

  it('未悬停时不渲染预览标签，一竖排是干净的圆点', () => {
    expect(html).not.toContain('role="tooltip"');
    // 悬停标签只在交互态出现，静态渲染里不该有
    expect(html.match(/data-nav-w="6"/g)).toHaveLength(3);
  });

  it('仍是可点按钮，带完整可读名（含内容与序号）', () => {
    expect(html).toContain('aria-label="跳到第 2/3 条发言：再跑一遍全量测试"');
    expect(html).toContain('<button');
    expect(html.match(/data-nav-dot=/g)).toHaveLength(3);
  });
});

describe('发言导航：点击直接跳过去', () => {
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const nav = readFileSync(join(SRC, 'agent-chat/MessageNavigator.tsx'), 'utf-8');
  const html = renderToStaticMarkup(
    <MessageNavigator
      messages={[mine('u1', '把 Agent 图标改成常亮', 7), mine('u2', '再跑一遍全量测试', 12)]}
    />,
  );

  it('横条宽度由阶梯算好写进 style，且带过渡（Cursor 的 width 过渡同款）', () => {
    const seg = html.split('<button').find((s) => s.includes('再跑一遍全量测试')) ?? '';
    expect(seg).not.toBe('');
    expect(seg).toContain('data-nav-w="6"');
    // 过渡必须在形状那层：没有 transition，鼠标划过时宽度是硬跳，看不出风琴
    expect(seg).toContain('transition-all duration-150 ease-out');
  });

  it('点整条即跳转，不需要先展开再找按钮', () => {
    expect(nav).toContain('onClick={() => jumpToMessage(anchor.id)}');
    expect(html).toContain('aria-label="跳到第 2/2 条发言：再跑一遍全量测试"');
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

describe('发言导航：悬停内容卡片（2026-12-07 放大 + 整块可点）', () => {
  /**
   * 用户原话：「弹出的内容卡片有点小，文字太小了，而且鼠标只能点击点才能
   * 跳转到该内容记录，无法点击聊天内容卡片跳转，点不到」。
   *
   * 旧卡片是按钮之外的装饰层：`pointer-events-none`、11px 单行、
   * 与长条之间还隔了 `mr-2` 的 8px 空档 —— 鼠标往卡片走，半路就离开命中
   * 区，卡片还没碰到就消失，所以「点不到」是结构问题，不是手速问题。
   */
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const nav = readFileSync(join(SRC, 'agent-chat/MessageNavigator.tsx'), 'utf-8');
  const navCode = nav.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  /** 卡片 JSX 段：从 `role="tooltip"` 到形状 span 之前（卡片必须在这两点之间） */
  const card = navCode.slice(
    navCode.indexOf('role="tooltip"'),
    navCode.indexOf('data-nav-shape'),
  );

  it('卡片是按钮的子元素：点卡片与点长条走同一次跳转', () => {
    const clickAt = navCode.indexOf('onClick={() => jumpToMessage(anchor.id)}');
    const cardAt = navCode.indexOf('role="tooltip"');
    const shapeAt = navCode.indexOf('data-nav-shape');
    expect(cardAt).toBeGreaterThan(clickAt);
    expect(cardAt).toBeLessThan(shapeAt);
    // 旧版装饰层：点它没有任何反应
    expect(card).not.toContain('pointer-events-none');
  });

  it('卡片放大：正文 13px、最多三行，不再是 11px 单行小药丸', () => {
    expect(card).toContain('text-[13px]');
    expect(card).toContain('line-clamp-3');
    expect(card).toContain('max-w-[340px]');
    // 单行药丸的两个旧痕迹都该消失：钉 nowrap / 单行 truncate
    expect(card).not.toContain('whitespace-nowrap');
    expect(card).not.toContain('truncate');
  });

  it('卡片紧贴长条：不许留 mr 空档（半路离开命中区 hover 会当场丢）', () => {
    expect(card).toContain('right-full');
    expect(card).not.toMatch(/right-full\s+mr-/);
  });

  it('卡片上的悬停索引冻结：pointermove 不冒泡到整列', () => {
    // 卡片比 12px 的点间距高得多，不拦冒泡会被纵坐标反算成相邻条，
    // 表现为「指针还在卡片上，卡片内容却闪换成邻居那条」
    expect(card).toContain('stopPropagation');
  });
});

describe('发言导航：最后一个点常亮', () => {
  const anchors = navAnchors([
    mine('u1', '第一条', 1),
    mine('u2', '第二条', 2),
    mine('u3', '第三条', 3),
  ]);

  it('只有最后一条 isLatest', () => {
    expect(anchors.map((a) => a.isLatest)).toEqual([false, false, true]);
  });

  it('常亮的那个点恒为实心，其余平时 40% 透明', () => {
    const html = renderToStaticMarkup(
      <MessageNavigator
        messages={[mine('u1', '第一条', 1), mine('u2', '第二条', 2), mine('u3', '第三条', 3)]}
      />,
    );
    // 最后一个：实心、不带 40% 透明
    expect(html.match(/data-nav-shape="latest"/g)).toHaveLength(1);
    expect(html.match(/data-nav-shape="past"/g)).toHaveLength(2);
    expect(html).toContain('bg-brand');
    expect(html).toContain('bg-brand/40');
    // 常亮点不该被写成「悬停才实心」——那样一竖排平时全是灰点
    expect(html.indexOf('data-nav-shape="latest"')).toBeGreaterThan(
      html.indexOf('data-nav-shape="past"'),
    );
  });
});
