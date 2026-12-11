/**
 * 消息区「装载 vs 追加 vs 跟随」滚动策略（2026-12 报障的回归锁）。
 *
 * ## 用户原话
 *
 * 「点 Agent 这个页面，不管是哪个群组的聊天页面，只要有聊天记录，都会从上往下
 *  滚动一下，像是人在查看聊天记录一样。点进来不该正常显示最后一段吗？」
 *
 * ## 根因
 *
 * 旧实现只有一行，且「换会话装载历史」与「讨论中长出新消息」共用它：
 *
 * ```ts
 * useEffect(() => {
 *   bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
 * }, [chat.messages, chat.streaming, chat.thinking]);
 * ```
 *
 * 打开一个群 = `loadSessionData` 把整段历史一次性塞进 `messages`。同一个
 * effect 在换会话时也跑，且用 `smooth` —— 内容把滚动高度一下撑到几千像素，
 * 浏览器从当前位置（顶部）一路动画到底部，肉眼看到的正是「有人在替你翻记录」。
 *
 * ## 这个文件锁三件事
 *
 * 1. 判据：装载不带动画，只有「多了一句新消息」才平滑（纯函数，不碰 DOM）；
 * 2. 细节：流式增量不能每帧重启动画（那会让滚动一直追不上光标）；
 * 3. 接线：全仓不再有 `scrollIntoView` 承担「滚到底」，滚动容器挂的是策略 ref，
 *    且用 `useLayoutEffect` 先于绘制落位（否则会先画出顶部那一帧再跳）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STICK_THRESHOLD_PX,
  planScroll,
  signatureOf,
  type ScrollSignature,
} from '../agent-chat/chat-scroll';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 剥注释：注释里引用的旧代码不该被结构断言当成真实实现 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const msg = (id: string): { id: string } => ({ id });

/** 一段历史装载完之后的签名（20 条，会话 A） */
function loadedHistory(): ScrollSignature {
  return signatureOf('session-a', Array.from({ length: 20 }, (_, i) => msg(`m${i}`)));
}

/** 「用户正看着最底部」 */
const AT_BOTTOM = 0;
/** 「用户往上翻了几屏在读历史」 */
const READING_HISTORY = 3000;

describe('签名：只取三样便宜且稳定的字段', () => {
  it('空列表时 firstId 为 null（不是 undefined，便于判等）', () => {
    expect(signatureOf('s1', [])).toEqual({ sessionId: 's1', count: 0, firstId: null });
  });

  it('追加一条：count 变、firstId 不变', () => {
    const before = signatureOf('s1', [msg('a'), msg('b')]);
    const after = signatureOf('s1', [msg('a'), msg('b'), msg('c')]);
    expect(after.count).toBe(3);
    expect(after.firstId).toBe(before.firstId);
  });

  it('整段替换：firstId 变（这是与「追加」的唯一区分点）', () => {
    const before = signatureOf('s1', [msg('a'), msg('b')]);
    const after = signatureOf('s1', [msg('x'), msg('y')]);
    expect(after.firstId).not.toBe(before.firstId);
  });
});

describe('装载：立刻落位，绝不动画（报障的核心场景）', () => {
  it('首次渲染无历史 → 跟着走，但不要动画', () => {
    expect(planScroll({ prev: null, next: loadedHistory(), distanceFromBottom: READING_HISTORY })).toEqual(
      { follow: true, animate: false },
    );
  });

  it('换会话（2 条 → 20 条）→ 跟着走且不要动画；动画就是「自动翻阅」', () => {
    const fromB = signatureOf('session-b', [msg('n0'), msg('n1')]);
    expect(planScroll({ prev: fromB, next: loadedHistory(), distanceFromBottom: AT_BOTTOM })).toEqual({
      follow: true,
      animate: false,
    });
  });

  it('装载时不看滚动位置：即使用户停在底部附近也不该平滑', () => {
    const fromB = signatureOf('session-b', [msg('n0')]);
    expect(planScroll({ prev: fromB, next: loadedHistory(), distanceFromBottom: AT_BOTTOM })).toEqual({
      follow: true,
      animate: false,
    });
  });

  it('同一会话整段重载（重试 / 回到该群）→ 也算装载', () => {
    const before = signatureOf('session-a', [msg('old1'), msg('old2')]);
    const after = signatureOf('session-a', [msg('m0'), msg('m1')]);
    expect(planScroll({ prev: before, next: after, distanceFromBottom: AT_BOTTOM }).animate).toBe(
      false,
    );
  });
});

describe('追加：只有「多了一句新消息」才平滑', () => {
  const before = signatureOf('session-a', [msg('a'), msg('b')]);
  const appended = signatureOf('session-a', [msg('a'), msg('b'), msg('c')]);

  it('在底部附近追加 → 平滑滚过去，让用户看见新长出来的字', () => {
    expect(planScroll({ prev: before, next: appended, distanceFromBottom: AT_BOTTOM })).toEqual({
      follow: true,
      animate: true,
    });
  });

  it('用户往上翻着读历史时追加 → 不动他的视角', () => {
    expect(
      planScroll({ prev: before, next: appended, distanceFromBottom: READING_HISTORY }),
    ).toEqual({ follow: false, animate: false });
  });
});

describe('跟随：内容在动但没多出新消息', () => {
  const before = signatureOf('session-a', [msg('a'), msg('b')]);

  it('流式增量（条数不变，最后一条在长）→ 跟着走但不要动画', () => {
    // 每帧重启动画会让滚动永远落在光标后面，看上去是「卡着往下蹭」
    expect(planScroll({ prev: before, next: before, distanceFromBottom: AT_BOTTOM })).toEqual({
      follow: true,
      animate: false,
    });
  });

  it('思考态出现（条数不变）→ 同样不要动画', () => {
    expect(planScroll({ prev: before, next: before, distanceFromBottom: AT_BOTTOM }).animate).toBe(
      false,
    );
  });

  it('撤回（条数变少、首条不变）→ 跟随但不要动画', () => {
    const after = signatureOf('session-a', [msg('a')]);
    expect(planScroll({ prev: before, next: after, distanceFromBottom: AT_BOTTOM })).toEqual({
      follow: true,
      animate: false,
    });
  });

  it('撤回首条（firstId 变了）→ 判成整段替换，仍然跟着走', () => {
    const after = signatureOf('session-a', [msg('b')]);
    expect(planScroll({ prev: before, next: after, distanceFromBottom: READING_HISTORY })).toEqual({
      follow: true,
      animate: false,
    });
  });
});

describe('阈值：一行半左右，不是半屏', () => {
  it('80px 意味「最多往上挪了一句半」就仍然跟着滚', () => {
    expect(STICK_THRESHOLD_PX).toBe(80);
  });

  it('刚好等于阈值仍算「在看最新」', () => {
    const before = signatureOf('session-a', [msg('a')]);
    const appended = signatureOf('session-a', [msg('a'), msg('b')]);
    expect(
      planScroll({ prev: before, next: appended, distanceFromBottom: STICK_THRESHOLD_PX }).follow,
    ).toBe(true);
  });

  it('越过阈值一点就不再抢视角', () => {
    const before = signatureOf('session-a', [msg('a')]);
    const appended = signatureOf('session-a', [msg('a'), msg('b')]);
    expect(
      planScroll({ prev: before, next: appended, distanceFromBottom: STICK_THRESHOLD_PX + 1 })
        .follow,
    ).toBe(false);
  });
});

describe('接线：滚到底只有一处实现，且先于绘制', () => {
  const SCROLL = stripComments(readFileSync(join(SRC_DIR, 'agent-chat/chat-scroll.ts'), 'utf-8'));
  const BODY = stripComments(
    readFileSync(join(SRC_DIR, 'agent-chat/MessageScrollBody.tsx'), 'utf-8'),
  );
  const HOOKS = stripComments(
    readFileSync(join(SRC_DIR, 'agent-chat/chat-page-hooks.ts'), 'utf-8'),
  );

  it('策略用 useLayoutEffect（useEffect 会先画出顶部那一帧再跳）', () => {
    expect(SCROLL).toContain('useLayoutEffect');
    expect(SCROLL).not.toMatch(/\buseEffect\b/);
  });

  it('不走 scrollIntoView（它会连带滚动外层布局与窗口）', () => {
    expect(SCROLL).not.toContain('scrollIntoView');
  });

  it('非动画路径用 scrollTop 同步赋值', () => {
    expect(SCROLL).toContain('el.scrollTop = el.scrollHeight');
  });

  it('滚动容器真的挂上了策略 ref（不是空 div 占位），且只许竖向滚', () => {
    expect(BODY).toMatch(/<div ref=\{scrollRef\} className="flex-1 min-h-0 overflow-y-auto/);
    // 横向溢出会凭空长出一条压在输入框上方的横条（2026-12-07 用户报障），
    // 所以容器必须显式禁横滚，而不是交给 `overflow-auto` 两个方向都放开
    expect(BODY).toContain('overflow-x-hidden');
    expect(BODY).not.toMatch(/className="[^"]*\boverflow-auto\b[^"]*"/);
  });

  it('页面层不再自己写 scrollIntoView 滚到底（判据只剩一处）', () => {
    expect(HOOKS).not.toContain('scrollIntoView');
    expect(HOOKS).toContain('useChatScroll');
  });
});
