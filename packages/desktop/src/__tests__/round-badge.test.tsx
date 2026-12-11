/**
 * 栏头轮次标签。
 *
 * 两副面孔：
 * - 运行中：自动续跑的唯一可见性凭据 —— 用户没有输入，界面上只有不断冒出的
 *   发言，没有这个徽标无法区分「它在按模式自己跑」和「它卡住/在偷跑」；
 * - 空闲时：本会话打到第几轮的常驻标签（2026-12-06 用户要求把轮次数字
 *   从聊天记录下方的一排轮次卡收上来，挂在「群管理」后面）。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentBar } from '../agent-chat/AgentBar';
import type { RoundInfo } from '../agent-chat/chat-contract';

function bar(
  over: {
    running?: boolean;
    roundInfo?: RoundInfo | null;
    lastRound?: { round: number; mode: RoundInfo['mode'] } | null;
  } = {},
): string {
  return renderToStaticMarkup(
    <AgentBar
      title="群聊"
      agents={[]}
      channels={[]}
      thinkKey={null}
      streaming={{}}
      running={over.running ?? true}
      roundInfo={over.roundInfo ?? null}
      lastRound={over.lastRound ?? null}
      onToggleManage={() => {}}
    />,
  );
}

const DEBATE: RoundInfo = { round: 6, cap: 10, phase: 'overdue', mode: 'debate' };

describe('栏头轮次徽标', () => {
  it('运行中显示「第 N 轮 · 档位」，超额轮次标出只补新论据', () => {
    const h = bar({ roundInfo: DEBATE });
    expect(h).toContain('data-testid="round-badge"');
    // 2026-12-08 取消轮数上限后不再显示分母（顶部只回答「第几轮」）
    expect(h).toContain('第 6 轮 · 辩论');
    expect(h).toContain('· 只补新论据');
  });

  it('收束轮单独标出：用户要能看出这一轮不是又一轮争论', () => {
    const h = bar({ roundInfo: { ...DEBATE, round: 10, phase: 'closing' } });
    expect(h).toContain('第 10 轮 · 辩论');
    expect(h).toContain('· 收束轮');
    expect(h).not.toContain('· 只补新论据');
  });

  it('判定结论走徽标悬停，不占横向空间', () => {
    const h = bar({ roundInfo: { ...DEBATE, note: '本轮无新增：只是换了措辞' } });
    expect(h).toContain('title="本轮无新增：只是换了措辞"');
  });

  it('空闲时退化为「第 N 轮 · 档位」：不带上限与阶段词', () => {
    const h = bar({ running: false, roundInfo: DEBATE });
    expect(h).toContain('data-testid="round-badge"');
    expect(h).toContain('第 6 轮 · 辩论');
    // 停着的轮次没有阶段可言：挂着「只补新论据 / 轮次上限」会让人以为还在跑
    expect(h).not.toContain('/10 轮');
    expect(h).not.toContain('只补新论据');
  });

  it('标签排在「群管理」按钮之后（2026-12-06 用户指定位置）', () => {
    const h = bar({ running: false, roundInfo: DEBATE });
    expect(h.indexOf('群管理')).toBeGreaterThan(-1);
    expect(h.indexOf('群管理')).toBeLessThan(h.indexOf('round-badge'));
  });

  it('roundInfo 清空后（切会话 / 重启）用库里最新一轮兜底', () => {
    const h = bar({
      running: false,
      roundInfo: null,
      lastRound: { round: 10, mode: 'exchange' },
    });
    expect(h).toContain('第 10 轮 · 交流');
  });

  it('什么轮次都不知道（全新会话）时整枚标签不画', () => {
    const h = bar({ running: false, roundInfo: null });
    expect(h).not.toContain('round-badge');
  });
});

describe('栏头轮次徽标：执行档', () => {
  const EXEC: RoundInfo = { round: 7, cap: 40, phase: 'normal', mode: 'pipeline' };

  it('说「第 N 步」而不是「第 N/10 轮」：流水线没有讨论轮封顶', () => {
    const h = bar({ roundInfo: EXEC });
    expect(h).toContain('第 7 步');
    expect(h).toContain('· 流水线');
    expect(h).not.toContain('/10 轮');
  });

  it('超过建议步数时提示，而不是说「收束轮」', () => {
    const h = bar({ roundInfo: { ...EXEC, phase: 'overdue' } });
    expect(h).toContain('已超建议步数');
    expect(h).not.toContain('收束轮');
  });
});
