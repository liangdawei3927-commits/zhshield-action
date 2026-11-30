/**
 * 成员条按五态渲染（13 号稿 2.1 / 2.4 / 2.5）。
 *
 * 三条必须锁：
 * 1. `stalled` / `failed` 带**文字**——它们是用户要采取行动的状态，不能只靠颜色；
 * 2. 闪烁只挂 LOGO，名称静止；且带 `motion-reduce:animate-none`（无障碍）；
 * 3. `idle` 降饱和：`done` 与 `idle` 都是常亮，只能靠饱和度区分。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentBar } from '../agent-chat/AgentBar';
import type { AgentStatusMap } from '../agent-chat/agent-status';
import type { ChatAgent } from '../agent-chat/chat-core';

const AGENTS: ChatAgent[] = [
  { key: 'claude', name: 'Claude', provider: 'claude', duty: '', systemPrompt: '', sessionId: null },
  { key: 'codex', name: 'Codex', provider: 'codex', duty: '', systemPrompt: '', sessionId: null },
];

function bar(status: AgentStatusMap): string {
  return renderToStaticMarkup(
    <AgentBar
      title="群聊"
      agents={AGENTS}
      channels={[]}
      status={status}
      running
      roundInfo={null}
      onToggleManage={() => {}}
    />,
  );
}

describe('成员条五态', () => {
  it('working：LOGO 闪，带无障碍关闭项，不显示状态文字', () => {
    const h = bar({ claude: { state: 'working', at: 0 }, codex: { state: 'idle', at: 0 } });
    expect(h).toContain('animate-pulse motion-reduce:animate-none');
    expect(h).toContain('data-agent-status="working"');
    // 工作中时不必再写「工作中」：闪烁本身已经说明了
    expect(h).not.toContain('>工作中<');
  });

  it('stalled：不闪，显示「暂无响应」', () => {
    const h = bar({ claude: { state: 'stalled', at: 0 }, codex: { state: 'idle', at: 0 } });
    expect(h).toContain('暂无响应');
    expect(h).toContain('data-agent-status="stalled"');
    // 关键：停滞时绝不能还在闪，否则等于谎报「还在工作」
    const stalledChip = h.slice(h.indexOf('data-agent-status="stalled"'));
    expect(stalledChip.slice(0, 400)).not.toContain('animate-pulse');
  });

  it('failed：常亮红并写明「失败」', () => {
    const h = bar({ claude: { state: 'failed', at: 0 }, codex: { state: 'idle', at: 0 } });
    expect(h).toContain('data-agent-status="failed"');
    expect(h).toContain('失败');
    expect(h).toContain('ring-1 ring-red-500');
    expect(h).not.toContain('animate-pulse');
  });

  it('idle 降饱和、done 全彩：两者都常亮，只能靠饱和度区分', () => {
    const idle = bar({ claude: { state: 'idle', at: 0 }, codex: { state: 'idle', at: 0 } });
    expect(idle).toContain('opacity-40 grayscale');
    const done = bar({ claude: { state: 'done', at: 0 }, codex: { state: 'idle', at: 0 } });
    const doneChip = done.slice(done.indexOf('data-agent-status="done"'));
    expect(doneChip.slice(0, 400)).not.toContain('grayscale');
  });

  it('缺记录时按 idle 处理（旧状态 / 新加的成员）', () => {
    const h = bar({});
    expect(h).toContain('data-agent-status="idle"');
    expect(h).toContain('opacity-40 grayscale');
  });
});
