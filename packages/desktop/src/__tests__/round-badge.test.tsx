/**
 * 栏头轮次徽标：自动续跑的唯一可见性凭据。
 *
 * 自动续跑时用户没有输入，界面上只有不断冒出的发言。没有这个徽标，
 * 用户无法区分「它在按模式自己跑」和「它卡住/在偷跑」。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentBar } from '../agent-chat/AgentBar';
import type { RoundInfo } from '../agent-chat/chat-contract';

function bar(over: { running?: boolean; roundInfo?: RoundInfo | null } = {}): string {
  return renderToStaticMarkup(
    <AgentBar
      title="群聊"
      agents={[]}
      channels={[]}
      thinkKey={null}
      streaming={{}}
      running={over.running ?? true}
      roundInfo={over.roundInfo ?? null}
      onToggleManage={() => {}}
    />,
  );
}

const DEBATE: RoundInfo = { round: 6, cap: 10, phase: 'overdue', mode: 'debate' };

describe('栏头轮次徽标', () => {
  it('运行中显示「第 N/10 轮 · 档位」，超额轮次标出只补新论据', () => {
    const h = bar({ roundInfo: DEBATE });
    expect(h).toContain('data-testid="round-badge"');
    expect(h).toContain('第 6/10 轮 · 辩论');
    expect(h).toContain('· 只补新论据');
  });

  it('收束轮单独标出：用户要能看出这一轮不是又一轮争论', () => {
    const h = bar({ roundInfo: { ...DEBATE, round: 10, phase: 'closing' } });
    expect(h).toContain('第 10/10 轮 · 辩论');
    expect(h).toContain('· 收束轮');
    expect(h).not.toContain('· 只补新论据');
  });

  it('判定结论走徽标悬停，不占横向空间', () => {
    const h = bar({ roundInfo: { ...DEBATE, note: '本轮无新增：只是换了措辞' } });
    expect(h).toContain('title="本轮无新增：只是换了措辞"');
  });

  it('不在运行时不显示：轮次结束后还挂着会让人以为还在跑', () => {
    expect(bar({ running: false, roundInfo: DEBATE })).not.toContain('round-badge');
  });
});

describe('栏头轮次徽标：执行档', () => {
  const EXEC: RoundInfo = { round: 7, cap: 40, phase: 'normal', mode: 'execute' };

  it('说「第 N 步」而不是「第 N/10 轮」：执行档没有讨论轮封顶', () => {
    const h = bar({ roundInfo: EXEC });
    expect(h).toContain('第 7 步');
    expect(h).toContain('· 执行');
    expect(h).not.toContain('/10 轮');
  });

  it('超过建议步数时提示，而不是说「收束轮」', () => {
    const h = bar({ roundInfo: { ...EXEC, phase: 'overdue' } });
    expect(h).toContain('已超建议步数');
    expect(h).not.toContain('收束轮');
  });
});
