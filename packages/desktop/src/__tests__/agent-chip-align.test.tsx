/**
 * 顶部成员条：官方 LOGO 与名称必须视觉居中对齐（2026-11-26 用户报障）。
 *
 * 原话：「每家的 LOGO 和后面的名称不在一个水平线，要数据对齐。而且 LOGO 有点小」。
 *
 * 根因有两个，SSR 结构都能锁住：
 * 1. 徽标外面那层原来是**普通 inline span**，在 flex 行里按「基线」对齐而非中线，
 *    LOGO 因此比文字略高 ⇒ 包裹层必须是 `inline-flex`；
 * 2. 徽标 size 14 比 12px 文字的默认行盒还小一圈 ⇒ 放大到 18，文字给固定行高
 *    让视觉中线重合。
 *
 * 真人肉眼对齐无法在 node 里测，但「包裹层 inline-flex + 字号/行高 + 徽标尺寸」
 * 这三个结构条件同时满足时视觉中线才成立，任一回退都会被这条断言拦下。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentBar } from '../agent-chat/AgentBar';
import type { ChatAgent } from '../agent-chat/chat-core';
import type { ChannelProbeInfo } from '../agent-chat/chat-contract';
import type { AgentStatusMap } from '../agent-chat/agent-status';

const AGENTS: ChatAgent[] = [
  {
    key: 'claude',
    name: 'Claude',
    provider: 'claude',
    model: null,
    duty: '长链条推理',
    systemPrompt: '',
    sessionId: null,
  },
  {
    key: 'codex',
    name: 'Codex',
    provider: 'codex',
    model: null,
    duty: '工程实现',
    systemPrompt: '',
    sessionId: null,
  },
];

function renderBar(
  /** 哪个成员在工作（busy）—— 五态化之后由 status 表表达，不再是 streaming 表 */
  working: string[] = [],
): string {
  const status: AgentStatusMap = {};
  for (const a of AGENTS) {
    status[a.key] = { state: working.includes(a.key) ? 'working' : 'idle', at: 0 };
  }
  return renderToStaticMarkup(
    <AgentBar
      title="新群聊"
      agents={AGENTS}
      channels={[] as ChannelProbeInfo[]}
      status={status}
      running={false}
      onToggleManage={() => {}}
    />,
  );
}

describe('顶部成员条：LOGO 与名称同一水平线', () => {
  it('徽标包裹层是 inline-flex（按中线对齐），不再是按基线对齐的普通 span', () => {
    const html = renderBar();
    // 每个徽标都带 data-provider；它的直接父层必须带 inline-flex
    for (const id of ['claude', 'codex']) {
      const at = html.indexOf(`data-provider="${id}"`);
      expect(at, `缺少 ${id} 官方徽标`).toBeGreaterThanOrEqual(0);
      const parentOpen = html.slice(0, html.lastIndexOf('<span', at));
      const wrapperTag = parentOpen.slice(parentOpen.lastIndexOf('<span'));
      expect(wrapperTag, `${id} 徽标包裹层必须是 inline-flex`).toContain('inline-flex');
    }
  });

  it('徽标放大到 18px，名称行高固定，避免行盒比徽标高造成视觉错位', () => {
    const html = renderBar();
    // ProviderBadge 外层 span 的 style 里写死 width/height
    expect(html).toContain('width:18px;height:18px');
    // 名称文字给固定行高 leading-5（20px），视觉中线才和 18px 圆徽标重合
    expect(html).toContain('text-[12px] leading-5');
    expect(html).not.toContain('text-[12px]"');
  });

  it('发言中的脉冲动画仍挂在徽标包裹层上，对齐结构不因 busy 变化', () => {
    const html = renderBar(['claude']);
    // 对齐那两项必须在最前：状态样式只在其后叠加，不能把对齐挤掉
    expect(html).toContain('inline-flex shrink-0 rounded-full animate-pulse');
  });
});
