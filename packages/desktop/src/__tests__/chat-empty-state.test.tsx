/**
 * 群聊消息区空态：文案 + 垂直居中（2026-11-25）。
 *
 * 用户要求把「群里还没有消息 / 在下方说点什么，或用 @ 指定让哪几家回答。」
 * 换成面向动作的引导语，并放到消息区正中。
 *
 * 直接 SSR 渲染 `MessageArea`（不启 Electron、不连 IPC）：断言结构与文案，
 * 滚动行为仍由 `bottomRef` 的既有实现保证。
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
};

type ViewChat = ReturnType<typeof useChat>;
type T = ReturnType<typeof useT>;

const t = ((key: string) => COPY[key] ?? key) as unknown as T;
const bottomRef = { current: null } as RefObject<HTMLDivElement>;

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

function render(chat: ViewChat, showAgents = false): string {
  return renderToStaticMarkup(
    <MessageArea
      chat={chat}
      showAgents={showAgents}
      setShowAgents={() => {}}
      onRemoveAgent={async () => true}
      onAddProvider={async () => {}}
      unusedProviders={[]}
      bottomRef={bottomRef}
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
    // 2026-11-25 晚：滚动区改成铺满整栏（`h-full`），好让滚动条占最右缘、
    // 发言导航退到它左边；居中的判据仍是「滚动区里再套一层 flex-1 的居中列」
    expect(html).toContain('h-full overflow-auto flex flex-col');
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
