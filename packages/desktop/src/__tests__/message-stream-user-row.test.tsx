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
  { key: 'a1', name: '架构师', provider: 'claude', model: null, duty: '结构', systemPrompt: '' },
  { key: 'a2', name: 'Claude', provider: 'claude', model: 'opus', duty: '推理', systemPrompt: '' },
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

/**
 * 署名后面那一格写的是「当前模型」，不是重复的厂商名（2026-12-01）。
 *
 * 用户原话：「每个厂商名字后面有用其他颜色的文字重复了一下名字，这个多余了，
 * 把后面重复的那个名字改成当前 Agent 选择的模型，这样用户一眼就知道当前用的是
 * 哪个模型」。故这里守三层：有模型写模型名、无模型（自动档）写解析到的具体模型名、
 * 用户发言没有这一格。
 */
describe('Agent 发言的行头：署名后面是模型', () => {
  const agentMsg: ChatMessage = {
    id: 'm3',
    kind: 'agent',
    agentKey: 'a2',
    name: 'Claude',
    content: '我来',
    failed: false,
    createdAt: new Date(2026, 11, 1, 12, 0).getTime(),
    attachments: [],
  };

  /** 角标取的是「该参与者当前选的模型」，故每个用例自造一份成员快照 */
  const renderWith = (model: string | null): string =>
    renderToStaticMarkup(
      <MessageStream
        messages={[agentMsg]}
        streaming={{}}
        thinking={null}
        agents={
          [
            { key: 'a2', name: 'Claude', provider: 'claude', model, duty: '推理', systemPrompt: '' },
          ] as unknown as ChatAgent[]
        }
      />,
    );

  it('写了模型的成员：角标显示模型名，不再重复厂商名', () => {
    const html = renderWith('opus');
    expect(html).toContain('data-model-badge="opus"');
    expect(html).toContain('>Opus</span>');
    expect(html).toContain('title="当前模型：Opus"');
    // 署名后面不该再出现一枚「claude」角标（那正是用户说的重复）
    expect(html).not.toContain('title="来自 claude"');
  });

  it('没指定模型的成员：角标写出自动解析到的具体模型，不再出现「默认」两个字', () => {
    const html = renderWith(null);
    expect(html).toContain('data-model-badge=""');
    // 内置兜底里 Claude 的自动档 = fable alias（永远指向最新 fable 版）
    expect(html).toContain('>Fable</span>');
    expect(html).toContain('title="自动档：当前解析为 Fable"');
    expect(html).not.toContain('默认');
  });

  it('清单外的模型名按同一套规则派生显示名，且原始值不被吞掉', () => {
    const html = renderWith('gpt-6.1-sol');
    // 显示名与菜单同源（model-vendor 的命名规则），不再是裸 id
    expect(html).toContain('>GPT 6.1 SOL</span>');
    // 但原始值必须还在：它是写进 CLI 的那串参数
    expect(html).toContain('data-model-badge="gpt-6.1-sol"');
  });

  it('本机读到的 Claude 档位写成「Opus 5.5 LOW」，不重复厂商前缀', () => {
    const html = renderWith('claude-opus-5-5-low');
    expect(html).toContain('>Opus 5.5 LOW</span>');
    expect(html).not.toContain('Claude Opus');
  });

  it('用户自己的发言没有这一格（模型只属于 Agent）', () => {
    const html = render([USER_MSG]);
    expect(html).not.toContain('data-model-badge');
  });
});

/**
 * 删除入口必须找得到（2026-12-02）。
 *
 * ## 现场
 *
 * 功能做完之后用户问：「在那删除呀？没找到啊？」
 *
 * 原因是那颗按钮从**长得**到**接线**三处都藏了起来：只有图标没有文字、
 * 无边框、默认次级色（悬停才浮出墨色）；而讨论进行中时整排按钮直接不渲染。
 * 一个动作找不着，就等于这个功能不存在 —— 所以这里把「能找到」钉死。
 */
describe('用户发言的删除入口', () => {
  function renderActions(msgs: readonly ChatMessage[], disabledReason?: string): string {
    return renderToStaticMarkup(
      <MessageStream
        messages={msgs}
        streaming={{}}
        thinking={null}
        agents={AGENTS}
        onRetractMessage={() => {}}
        actionsDisabledReason={disabledReason}
      />,
    );
  }

  it('是垃圾桶图标，不是返回箭头', () => {
    const html = renderActions([USER_MSG]);
    // undo 那颗是「撤销/撤回」，读起来不是删除；用户要的是删掉记录。
    // 悬停说明仍要交代会带走本轮 AI 的回复。
    expect(html).toContain('删除这一轮聊天记录');
    expect(html).toContain('连同本轮 AI 的回复');
    // 垃圾桶独有的横盖 + 两条竖纹；返回箭头没有横线
    expect(html).toContain('M2.6 4.3h10.8');
  });

  it('只有图标，没有文字（2026-12-02 用户要求去掉文字）', () => {
    const html = renderActions([USER_MSG]);
    // 正文之外不该再冒出「删除」「复制」「编辑」这些可见文字
    expect(html).not.toMatch(/>删除</);
    expect(html).not.toMatch(/>复制</);
    expect(html).not.toMatch(/>编辑</);
    // 但 aria-label 与 title 仍在（读屏与悬停说明靠它）
    expect(html).toContain('aria-label="删除这一轮聊天记录（连同本轮 AI 的回复）"');
  });

  it('图标默认就看得见：有边框和底色，不是透明无框', () => {
    const html = renderActions([USER_MSG]);
    // 这是「找不到」的根因所在：旧版是 bg-transparent、无 border，
    // 只有悬停才浮现。只断言「渲染了 button」抓不住这个回归。
    expect(html).toContain('border-zh-line');
    expect(html).toContain('bg-zh-panel');
  });

  it('讨论进行中变灰而不是整排消失，并把原因挂在 title 上', () => {
    const html = renderActions([USER_MSG], '等这一轮说完再改历史发言');
    // 图标还在（aria-label 能定位到它），只是不可点
    expect(html).toContain('aria-label="删除这一轮聊天记录（连同本轮 AI 的回复）"');
    expect(html).toContain('disabled');
    expect(html).toContain('等这一轮说完再改历史发言');
  });

  it('没有接线时不渲染删除（页面层没传回调就别凭空出现一颗按钮）', () => {
    const html = renderToStaticMarkup(
      <MessageStream messages={[USER_MSG]} streaming={{}} thinking={null} agents={AGENTS} />,
    );
    expect(html).not.toContain('aria-label="删除这一轮聊天记录（连同本轮 AI 的回复）"');
  });
});
