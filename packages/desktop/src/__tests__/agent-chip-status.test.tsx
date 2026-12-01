/**
 * 成员条按五态渲染（13 号稿 2.1 / 2.4 / 2.5）。
 *
 * 四条必须锁：
 * 1. `stalled` / `failed` 带**文字**——它们是用户要采取行动的状态，不能只靠颜色；
 * 2. 闪烁只挂 LOGO，名称静止；且带 `motion-reduce:animate-none`（无障碍）；
 * 3. **休眠不许降饱和**（2026-12-01 用户报障，推翻原先的 `idle` 灰化口径）——详见下方用例；
 * 4. `done` 用成功色细描边表达「这一轮答完了」，单向正向信号，看漏也不会误读成不可用。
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

  it('idle 用品牌原色常亮，不降饱和：休眠是常态，画成灰色会被读成「不能用」', () => {
    // 2026-12-01 用户报障：「各家的 Agent 不应该是灰色的……不然用户以为是不能用了呢？」
    const idle = bar({ claude: { state: 'idle', at: 0 }, codex: { state: 'idle', at: 0 } });
    const idleChip = idle.slice(idle.indexOf('data-agent-status="idle"'));
    expect(idleChip.slice(0, 400)).not.toContain('grayscale');
    expect(idleChip.slice(0, 400)).not.toContain('opacity-40');
    // 名称也不压成次级灰，否则同一排里仍是「灰一片」
    expect(idleChip.slice(0, 400)).not.toContain('--zh-ink-2');
  });

  it('done 用成功色细描边（正向信号），idle 不描边：两者都常亮且有区分', () => {
    const done = bar({ claude: { state: 'done', at: 0 }, codex: { state: 'idle', at: 0 } });
    const doneChip = done.slice(done.indexOf('data-agent-status="done"'));
    expect(doneChip.slice(0, 400)).toContain('ring-1 ring-emerald-400');
    expect(doneChip.slice(0, 400)).not.toContain('grayscale');
    const idleChip = done.slice(done.indexOf('data-agent-status="idle"'));
    expect(idleChip.slice(0, 400)).not.toContain('ring-1');
  });

  it('缺记录时按 idle 处理（旧状态 / 新加的成员），同样不降饱和', () => {
    const h = bar({});
    expect(h).toContain('data-agent-status="idle"');
    expect(h).not.toContain('grayscale');
  });

  it('整排都没有任何降饱和：休眠不该看起来像故障', () => {
    const h = bar({ claude: { state: 'idle', at: 0 }, codex: { state: 'idle', at: 0 } });
    expect(h).not.toContain('grayscale');
    expect(h).not.toContain('opacity-40');
  });
});
