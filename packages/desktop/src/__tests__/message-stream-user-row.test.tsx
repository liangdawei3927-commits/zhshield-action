/**
 * 自己说的话：署「我」、不带时间尾巴上的点（2026-11-25 晚）。
 *
 * 用户原话：「把我的聊天记录前面的你改成我，把时间后面的点也删除」。
 *
 * 用户行是 `flex-row-reverse`，那颗灰色锚点被排到最右，紧挨着「名字 + 时间」，
 * 看起来就像时间后面挂了个点 —— 所以删的是那颗点，不是时间的分隔符。
 * 这里 SSR 渲染真实组件，同时守两件事，避免以后改回去：
 *
 * 1. 用户消息署「我」；Agent 消息照旧署它的名字（不能一刀切）。
 * 2. 用户行不再有灰色锚点（`rgb(148 163 184)`），Agent 行仍有徽标。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageStream } from '../agent-chat/MessageStream';
import type { ChatMessage } from '../agent-chat/chat-core';
import type { ChatAgent } from '../agent-chat/chat-core';

const AGENTS = [
  { key: 'a1', name: '架构师', provider: 'claude', duty: '结构', systemPrompt: '' },
] as unknown as ChatAgent[];

const USER_MSG: ChatMessage = {
  id: 'm1',
  kind: 'user',
  agentKey: null,
  name: '我',
  content: '把输入框上面的分割线删了',
  failed: false,
  createdAt: new Date(2026, 10, 25, 23, 43).getTime(),
  attachments: [],
};

const AGENT_MSG: ChatMessage = {
  id: 'm2',
  kind: 'agent',
  agentKey: 'a1',
  name: '架构师',
  content: '好，已删除',
  failed: false,
  createdAt: new Date(2026, 10, 25, 23, 44).getTime(),
  attachments: [],
};

function render(messages: readonly ChatMessage[]): string {
  return renderToStaticMarkup(
    <MessageStream messages={messages} streaming={{}} thinking={null} agents={AGENTS} />,
  );
}

describe('用户发言的行头', () => {
  it('署「我」，不再署「你」', () => {
    const html = render([USER_MSG]);
    // 精确到署名那个 span：只断言「包含我」会被正文里的字蒙过
    expect(html).toMatch(/font-medium text-zh-ink">我<\/span>/);
    expect(html).not.toMatch(/font-medium text-zh-ink">你<\/span>/);
  });

  it('时间后面没有那颗灰点', () => {
    const html = render([USER_MSG]);
    expect(html).not.toContain('rgb(148 163 184)');
  });

  it('Agent 发言照旧：署名 + 保留徽标（别被顺手改掉）', () => {
    const html = render([AGENT_MSG]);
    expect(html).toContain('架构师');
    // ProviderBadge 渲染的是 svg 徽标；这里只确认还有 <svg>，且没有误删署名
    expect(html).toContain('<svg');
  });

  it('我自己说的话里出现「你」字（正文）不受影响', () => {
    const html = render([{ ...USER_MSG, content: '你觉得呢' }]);
    expect(html).toContain('你觉得呢');
  });
});
