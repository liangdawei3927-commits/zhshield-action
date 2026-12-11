/**
 * 群聊消息区空态：文案 + 垂直居中（2026-11-25）。
 *
 * 用户要求把「群里还没有消息 / 在下方说点什么，或用 @ 指定让哪几家回答。」
 * 换成面向动作的引导语，并放到消息区正中。
 *
 * 直接 SSR 渲染 `MessageArea`（不启 Electron、不连 IPC）：断言结构与文案，
 * 滚动行为由 `chat-scroll.ts` 的策略单测覆盖（不在这里断言）。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RefObject } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageArea } from '../agent-chat/chat-page-views';
import type { useChat } from '../agent-chat/chat-logic';
import type { ChatMessage } from '../agent-chat/chat-core';
import type { useT } from '../i18n';

const COPY: Record<string, string> = {
  'chat.emptyHint': '开始第一轮讨论',
  'chat.emptyHint2': '在下方输入，或用 @ 指定由哪些 Agent 回答',
  'chat.staffEmptyHint': '我是您的个人参谋',
  'chat.staffEmptyHint2': '有什么需要可以直接和我交流呀。',
};

type ViewChat = ReturnType<typeof useChat>;
type T = ReturnType<typeof useT>;

const t = ((key: string) => COPY[key] ?? key) as unknown as T;
const scrollRef = { current: null } as RefObject<HTMLDivElement | null>;

/**
 * 滚动容器（`MessageScrollBody`）那一行的 class。
 *
 * 两个 describe 都要用它：空态居中要证明「滚动区里还套了一层居中列」，
 * 成员面板要证明「面板与滚动区是兄弟」。写死成一份是为了面板挪走时
 * 只改一处，而不是让两条判据各自漂移。
 *
 * `overflow-y-auto` + `overflow-x-hidden`：只许竖向滚。横向溢出会在输入框
 * 上方凭空长出一条横条（2026-12-07 用户报障），所以两个方向都要显式写死。
 */
const SCROLL_BODY = 'flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col';

function chatWith(messages: readonly ChatMessage[] = [], running = false): ViewChat {
  return {
    messages,
    running,
    agents: [],
    channels: [],
    streaming: {},
    thinking: null,
    saveAgent: async () => true,
  } as unknown as ViewChat;
}

function render(chat: ViewChat, showAgents = false, solo = false): string {
  return renderToStaticMarkup(
    <MessageArea
      chat={chat}
      showAgents={showAgents}
      setShowAgents={() => {}}
      solo={solo}
      onRemoveAgent={async () => true}
      onAddProvider={async () => {}}
      unusedProviders={[]}
      scrollRef={scrollRef}
      t={t}
    />,
  );
}

const ONE_MESSAGE = {
  id: 'm1',
  kind: 'user',
  name: '我',
  content: '你好',
  failed: false,
  createdAt: Date.now(),
  agentKey: null,
  attachments: [],
} as unknown as ChatMessage;

describe('群聊空态提示', () => {
  it('换成面向动作的引导语，旧说法不再出现', () => {
    const html = render(chatWith());
    expect(html).toContain('开始第一轮讨论');
    expect(html).toContain('在下方输入，或用 @ 指定由哪些 Agent 回答');
    expect(html).not.toContain('群里还没有消息');
    expect(html).not.toContain('哪几家');
  });

  it('在消息区水平 + 垂直居中，而不是顶部垫一段 padding', () => {
    const html = render(chatWith());
    // 2026-11-25 晚：滚动区改成铺满整栏，好让滚动条占最右缘、发言导航退到它左边；
    // 居中的判据仍是「滚动区里再套一层 flex-1 的居中列」
    expect(html).toContain(SCROLL_BODY);
    expect(html).toContain('flex-1 flex flex-col items-center justify-center text-center');
    expect(html).not.toContain('text-center py-12');
  });

  it('打开成员编辑面板时提示留在面板下方，不抢中间', () => {
    const html = render(chatWith(), true);
    expect(html).toContain('text-center py-12');
    expect(html).not.toContain('flex-1 flex flex-col items-center justify-center text-center');
  });

  it('有消息后空态消失', () => {
    expect(render(chatWith([ONE_MESSAGE]))).not.toContain('开始第一轮讨论');
  });
});

describe('参谋单聊空态提示', () => {
  it('换成个人参谋的引导语，不出现群聊的「用 @ 指定 Agent」', () => {
    const html = render(chatWith(), false, true);
    expect(html).toContain('我是您的个人参谋');
    expect(html).toContain('有什么需要可以直接和我交流呀。');
    expect(html).not.toContain('开始第一轮讨论');
    expect(html).not.toContain('在下方输入，或用 @ 指定由哪些 Agent 回答');
  });

  /**
   * 2026-12-04 用户要求「按两行展示，不要挤在一行」。
   *
   * 判据是**两个段落**而不是一个段落里带 \n：换行由布局负责，翻译侧
   * 不用管断行位置，窄屏也不会因为写死换行而多折一行。
   */
  it('拆成两个 <p>，不是一句话挤在一行', () => {
    const html = render(chatWith(), false, true);
    const first = html.indexOf('我是您的个人参谋');
    const second = html.indexOf('有什么需要可以直接和我交流呀。');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    // 两行之间必须有段落边界（</p> + <p）
    const between = html.slice(first, second);
    expect(between).toMatch(/<\/p>/);
    expect(between).toMatch(/<p[ >]/);
  });

  it('有消息后参谋空态同样消失', () => {
    expect(render(chatWith([ONE_MESSAGE]), false, true)).not.toContain('我是您的个人参谋');
  });
});

describe('「管理Agent」面板必须钉在滚动区之外', () => {
  /**
   * 用户报：「有聊天记录的群，点『管理Agent』没反应；没聊天的新群就能打开」。
   *
   * 面板原本是滚动流的第一个子元素，而进会话时会 `scrollIntoView` 滚到底 ——
   * 有历史的群滚动位置在底部，面板被插在视口上方几千像素处，看上去就是
   * 「点了没反应」；空群停在顶部，所以那里一直正常。
   *
   * 判据：面板的标记必须出现在滚动容器**之前**，即二者是兄弟而不是父子。
   * 只要有人把面板挪回 `<div className="...overflow-auto...">` 内部，这条就红。
   *
   * 2026-11-30 用户又报：面板只展开半个（`max-h-[45%]` 把 6 个成员截成 4 个），
   * 要求铺满整个消息区、一直到底部贴着输入框。壳改成绝对定位覆盖层：
   * `absolute inset-0` + 不透明背景 + 自带滚动，`z-20` 压住 `z-10` 的发言导航。
   * 消息流仍在下面挂载，关闭面板后滚动位置不会丢。
   */
  const SCROLL = SCROLL_BODY;

  it('面板与滚动区是兄弟：面板在前，滚动区在后', () => {
    const html = render(chatWith([ONE_MESSAGE]), true);
    const panel = html.indexOf('群成员（');
    const scroll = html.indexOf(SCROLL);
    expect(panel).toBeGreaterThan(-1);
    expect(scroll).toBeGreaterThan(-1);
    expect(panel).toBeLessThan(scroll);
  });

  it('面板的壳铺满消息区到底部：absolute inset-0 + 自带滚动 + 不透明底', () => {
    const html = render(chatWith([ONE_MESSAGE]), true);
    // 壳自己带上 `data-testid`：靠「往前找最近的 <div>」只会切到面板内部的表头行
    const at = html.indexOf('data-testid="agent-editor-slot"');
    expect(at).toBeGreaterThan(-1);
    const shell = html.slice(at, html.indexOf('>', at));
    // 覆盖层的四边都钉在消息区上：从栏头下方一直到输入框上沿
    expect(shell).toContain('absolute inset-0');
    // 不再限高截断成员行，超出部分由面板自己滚
    expect(shell).not.toContain('max-h-');
    expect(shell).toContain('overflow-y-auto');
    // 不透明背景：否则下面的消息会从面板缝隙里透出来
    expect(shell).toContain('bg-zh-bg');
    // 压住右侧发言导航（导航是 z-10）
    expect(shell).toContain('z-20');
    // 且这个壳整体在滚动区之前（兄弟关系，不是嵌在里面）
    expect(at).toBeLessThan(html.indexOf(SCROLL));
  });

  it('有历史消息时面板同样渲染（不再是「只有空群能打开」）', () => {
    expect(render(chatWith([ONE_MESSAGE]), true)).toContain('群成员（');
  });
});

describe('五语种空态文案同步', () => {
  const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const LOCALE_DIR = resolve(SRC_DIR, '..', '..', 'i18n', 'locales');

  it.each(['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko'])('%s 用的是新引导语', (lang) => {
    const json = JSON.parse(readFileSync(resolve(LOCALE_DIR, `${lang}.json`), 'utf-8')) as {
      chat: { emptyHint: string; emptyHint2: string };
    };
    expect(json.chat.emptyHint.trim()).not.toBe('');
    expect(json.chat.emptyHint2).toMatch(/Agent/);
    expect(json.chat.emptyHint2).not.toMatch(
      /哪几家|哪幾家|which agents answer|どのエージェントに答えてほしい|어떤 에이전트가 답할지/,
    );
  });
});
