/**
 * 会话模式（交流 / 辩论 / 反驳）的纯逻辑用例。
 *
 * 锁的全是**确定性判据**：轮次上限、阶段推进、调度推导、提示词口径。
 * 至于「模型这一轮是否真的提出了达标漏洞」，那是收敛判定的事，
 * 不在本文件的断言范围 —— 这里不能也不需要起 DB 或 IPC。
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_EXECUTE_MAX_STEPS,
  CHAT_MODE_DEFAULT_ROUNDS,
  CHAT_MAX_ROUNDS,
  CHAT_SESSION_MODES,
  advanceSessionMode,
  chatModeClosingBlock,
  chatModeHint,
  chatModeLabel,
  chatModePromptBlock,
  chatModeSerial,
  countUserRounds,
  isRoundCapReached,
  modeOnSessionSwitch,
  normalizeSessionMode,
  roundBudgetRejection,
  roundPhase,
} from '../agent-chat/chat-session-mode';

describe('会话模式：归一化与文案', () => {
  it('脏值一律回落到交流，绝不猜成辩论或反驳', () => {
    expect(normalizeSessionMode('debate')).toBe('debate');
    expect(normalizeSessionMode('rebut')).toBe('rebut');
    expect(normalizeSessionMode('exchenge')).toBe('exchange');
    expect(normalizeSessionMode(undefined)).toBe('exchange');
    expect(normalizeSessionMode(3)).toBe('exchange');
  });

  it('四档显示名与悬停说明一一对应', () => {
    expect(CHAT_SESSION_MODES.map(chatModeLabel)).toEqual(['交流', '辩论', '反驳', '执行']);
    expect(chatModeHint('debate')).toContain('反例/数据');
    expect(chatModeHint('rebut')).toContain('证伪路径');
    expect(chatModeHint('exchange')).toContain('结论和下一步');
    // 执行档必须写清「会改文件、其他人不发言」，否则用户以为它还是在讨论
    expect(chatModeHint('execute')).toContain('改文件');
    expect(chatModeHint('execute')).toContain('其他人默认不发言');
  });

  it('调度由模式推导：只有辩论串行', () => {
    expect(chatModeSerial('exchange')).toBe(false);
    expect(chatModeSerial('debate')).toBe(true);
    expect(chatModeSerial('rebut')).toBe(false);
  });
});

describe('会话模式：递进与轮次', () => {
  it('递进只向前，末档之后返回 null（该进收束轮，不回环到交流）', () => {
    expect(advanceSessionMode('exchange')).toBe('debate');
    expect(advanceSessionMode('debate')).toBe('rebut');
    expect(advanceSessionMode('rebut')).toBe('execute');
    expect(advanceSessionMode('execute')).toBeNull();
  });

  it('阶段按「建议轮次」与「硬顶」分开判：建议不硬停，硬顶才收束', () => {
    const { debate } = CHAT_MODE_DEFAULT_ROUNDS;
    expect(roundPhase('debate', 1)).toBe('normal');
    expect(roundPhase('debate', debate)).toBe('normal');
    expect(roundPhase('debate', debate + 1)).toBe('overdue');
    expect(roundPhase('debate', CHAT_MAX_ROUNDS - 1)).toBe('overdue');
    expect(roundPhase('debate', CHAT_MAX_ROUNDS)).toBe('closing');
  });

  it('轮次上限是总轮次：第 10 轮是收束轮，第 11 轮直接拒绝', () => {
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS - 1)).toBeNull();
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS)).toContain('不再接收新发言');
    expect(isRoundCapReached(CHAT_MAX_ROUNDS)).toBe(true);
  });

  it('换话题时执行档降回交流，其余档原样保留', () => {
    // 执行档会顺带把权限抬到可改代码；换话题时权限被强制退回只讨论，
    // 模式若留在「执行」，界面就成了「执行 + 只讨论」这种自相矛盾的组合
    expect(modeOnSessionSwitch('execute')).toBe('exchange');
    expect(modeOnSessionSwitch('exchange')).toBe('exchange');
    expect(modeOnSessionSwitch('debate')).toBe('debate');
    expect(modeOnSessionSwitch('rebut')).toBe('rebut');
  });

  it('轮次只数用户发言：模型之间的往复不算新的一轮', () => {
    expect(
      countUserRounds([{ kind: 'user' }, { kind: 'agent' }, { kind: 'agent' }, { kind: 'user' }]),
    ).toBe(2);
    expect(countUserRounds([])).toBe(0);
  });
});

describe('会话模式：提示词口径', () => {
  it('辩论要求三要素；反驳禁止新方案，讲不清就明说无法证伪', () => {
    const debate = chatModePromptBlock('debate', 1);
    expect(debate).toContain('① 点名被反驳的主张');
    expect(debate).toContain('③ 给出可复现触发');
    expect(chatModePromptBlock('rebut', 1)).toContain('不许提新方案');
    expect(chatModePromptBlock('rebut', 1)).toContain('无法证伪');
  });

  it('超额轮次只许补新论据；收束轮固定产出三项', () => {
    expect(chatModePromptBlock('debate', CHAT_MAX_ROUNDS - 1)).toContain('只补新论据');
    const closing = chatModePromptBlock('debate', CHAT_MAX_ROUNDS);
    expect(closing).toContain('收束轮');
    expect(closing).toContain('① 已收敛的结论');
    expect(closing).toContain('③ 下一步由谁、用什么数据裁决');
  });

  it('正常轮次带上「第 N/10 轮」与本档建议轮次', () => {
    expect(chatModePromptBlock('exchange', 1)).toContain('第 1/10 轮');
    expect(chatModePromptBlock('exchange', 1)).toContain(
      `本档建议 ${CHAT_MODE_DEFAULT_ROUNDS.exchange} 轮内收束`,
    );
  });
});

describe('会话模式：用户提前收束', () => {
  it('收束段与到上限共用同一份三项产出措辞', () => {
    const closing = chatModeClosingBlock('debate', 4);
    const capped = chatModePromptBlock('debate', CHAT_MAX_ROUNDS);
    for (const piece of ['① 已收敛的结论', '② 未收敛的分歧', '③ 下一步由谁、用什么数据裁决']) {
      expect(closing).toContain(piece);
      expect(capped).toContain(piece);
    }
    // 用户收束要带上本轮序号：收在第几轮是复盘时的关键信息
    expect(closing).toContain('第 4/10 轮');
    expect(closing).toContain('用户要求收束');
  });

  it('收束段保留当档规则，不会悄悄退化成交流', () => {
    expect(chatModeClosingBlock('rebut', 2)).toContain('不许提新方案');
  });
});

describe('执行档：没有收束轮，另有步数预算', () => {
  it('执行档任何轮次都不会被判成收束轮（任务不能半途收束）', () => {
    expect(roundPhase('execute', 10)).not.toBe('closing');
    expect(roundPhase('execute', CHAT_MAX_ROUNDS + 5)).not.toBe('closing');
  });

  it('执行档的预算按「步」算，10 轮封顶不适用', () => {
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'execute')).toBeNull();
    expect(roundBudgetRejection(CHAT_EXECUTE_MAX_STEPS, 'execute')).toContain('40 步');
  });

  it('讨论档仍按轮次封顶', () => {
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'debate')).toContain('10 轮上限');
  });
});
