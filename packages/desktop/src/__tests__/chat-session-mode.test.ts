/**
 * 会话模式（交流 / 辩论 / 反驳）的纯逻辑用例。
 *
 * 锁的全是**确定性判据**：轮次阶段、调度推导、提示词口径。
 * 2026-12-08 起不再有轮次硬顶：讨论结束于收敛（转流水线）或用户停止，
 * 因此这里也**不再断言任何上限拦截**——上限不存在本身就是本文件的契约。
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_MODE_DEFAULT_ROUNDS,
  CHAT_SESSION_MODES,
  advanceSessionMode,
  chatModeClosingBlock,
  chatModeHint,
  chatModeLabel,
  chatModePromptBlock,
  chatModeSerial,
  countUserRounds,
  isRepairCommand,
  modeOnSessionSwitch,
  normalizeSessionMode,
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
    expect(CHAT_SESSION_MODES.map(chatModeLabel)).toEqual(['交流', '辩论', '反驳', '流水线']);
    expect(chatModeHint('pipeline')).toContain('验收');
    expect(chatModeHint('pipeline')).toContain('只有一个人在写');
    expect(chatModeHint('debate')).toContain('反例/数据');
    expect(chatModeHint('rebut')).toContain('证伪路径');
    expect(chatModeHint('exchange')).toContain('结论和下一步');
  });

  it('调度由模式推导：辩论与流水线串行', () => {
    expect(chatModeSerial('exchange')).toBe(false);
    expect(chatModeSerial('debate')).toBe(true);
    expect(chatModeSerial('rebut')).toBe(false);
    // 流水线串行不是为了看前者，而是写互斥：并发时审查者可能读到改了一半的工作区
    expect(chatModeSerial('pipeline')).toBe(true);
  });
});

describe('会话模式：递进与轮次', () => {
  it('递进只向前，末档之后返回 null（该进收束轮，不回环到交流）', () => {
    expect(advanceSessionMode('exchange')).toBe('debate');
    expect(advanceSessionMode('debate')).toBe('rebut');
    // 反驳是讨论的末档：之后进收束轮，收敛结论由流水线接手（不排队进流水线档）
    expect(advanceSessionMode('rebut')).toBeNull();
    expect(advanceSessionMode('pipeline')).toBeNull();
  });

  it('阶段只按建议轮次判：超过只进入「只补新论据」，永远不会有「到点收束」', () => {
    const { debate } = CHAT_MODE_DEFAULT_ROUNDS;
    expect(roundPhase('debate', 1)).toBe('normal');
    expect(roundPhase('debate', debate)).toBe('normal');
    expect(roundPhase('debate', debate + 1)).toBe('overdue');
    expect(roundPhase('debate', 9999)).toBe('overdue');
    expect(roundPhase('debate', 9999)).not.toBe('closing');
  });

  it('换话题时流水线降回交流，其余档原样保留', () => {
    // 流水线会顺带把权限抬到可改代码；换话题时权限被强制退回只讨论，
    // 模式若留在「流水线」，界面就成了「流水线 + 只讨论」这种自相矛盾的组合
    expect(modeOnSessionSwitch('exchange')).toBe('exchange');
    expect(modeOnSessionSwitch('debate')).toBe('debate');
    expect(modeOnSessionSwitch('rebut')).toBe('rebut');
    expect(modeOnSessionSwitch('pipeline')).toBe('exchange');
  });

  it('轮次只数用户发言：模型之间的往复不算新的一轮', () => {
    expect(
      countUserRounds([{ kind: 'user' }, { kind: 'agent' }, { kind: 'agent' }, { kind: 'user' }]),
    ).toBe(2);
    expect(countUserRounds([])).toBe(0);
  });
});

describe('会话模式：用户明确说「开始修」', () => {
  it('常见的修复祈使句都算', () => {
    for (const text of [
      '开始修',
      '开始修复',
      '开始修复吧',
      '动手修',
      '直接修',
      '去修',
      '开修',
      '修吧',
      '修复吧',
      '改吧',
      '开始改',
      '修改一下',
      '那就开始修吧',
      '好，开始修',
      '可以开始修了',
      '帮我修一下',
      '请开始修复',
      '修复这个问题',
      '开始修复这个问题吧',
      '把这个修了',
    ]) {
      expect(isRepairCommand(text), text).toBe(true);
    }
  });

  it('提问、否定与讨论不算执行授权', () => {
    for (const text of [
      '修复完了吗',
      '修复了吗',
      '需要修复吗',
      '不要修',
      '先别修',
      '这个修复方案怎么样',
      '修复方案是什么',
      '开始',
      '继续讨论',
      '你修不修',
    ]) {
      expect(isRepairCommand(text), text).toBe(false);
    }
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

  it('超额轮次只许补新论据；第 10 轮之后也不出现收束轮', () => {
    expect(chatModePromptBlock('debate', 6)).toContain('只补新论据');
    const late = chatModePromptBlock('debate', 999);
    expect(late).not.toContain('这是收束轮');
    expect(late).toContain('只补新论据');
    expect(late).not.toContain('/10 轮');
  });

  it('正常轮次带「第 N 轮」与建议轮次，且不再写分母', () => {
    const block = chatModePromptBlock('exchange', 1);
    expect(block).toContain('这是第 1 轮');
    expect(block).not.toContain('第 1/10 轮');
    expect(block).toContain(`本档建议 ${CHAT_MODE_DEFAULT_ROUNDS.exchange} 轮内收束`);
  });
});

describe('会话模式：用户提前收束', () => {
  it('用户收束仍是唯一的人为收束入口，固定产出三项', () => {
    const closing = chatModeClosingBlock('debate', 4);
    for (const piece of ['① 已收敛的结论', '② 未收敛的分歧', '③ 下一步由谁、用什么数据裁决']) {
      expect(closing).toContain(piece);
    }
    expect(closing).toContain('第 4 轮');
    expect(closing).not.toContain('第 4/10 轮');
    expect(closing).toContain('用户要求收束');
  });

  it('收束段保留当档规则，不会悄悄退化成交流', () => {
    expect(chatModeClosingBlock('rebut', 2)).toContain('不许提新方案');
  });
});

describe('流水线：不设轮数上限', () => {
  it('流水线任何轮次都不会被判成收束轮（验收结论由审查者给）', () => {
    expect(roundPhase('pipeline', 9999)).toBe('overdue');
    expect(roundPhase('pipeline', 9999)).not.toBe('closing');
  });

  it('执行步要求交接验收；验收步只读并给 VERDICT 标记', () => {
    const exec = chatModePromptBlock('pipeline', 1, 'executor');
    expect(exec).toContain('执行步');
    expect(exec).toContain('HANDOFF');
    // 提交 / 推送是仓库状态操作：执行者别自作主张，审查者也别拿它当 FAIL 理由，
    // 否则无人值守的流水线会在「未 push」上来回退（2026-12-08 现场）
    expect(exec).toContain('不要自行提交或推送');
    const review = chatModePromptBlock('pipeline', 1, 'reviewer');
    expect(review).toContain('验收步');
    expect(review).toContain('VERDICT: PASS');
    expect(review).toContain('不要改任何文件');
    expect(review).toContain('提交、推送、安装依赖等仓库状态操作不属于验收范围');
  });

  it('收束三项是「做了什么 / 验了什么 / 未通过项」，不复用讨论模板', () => {
    const closing = chatModeClosingBlock('pipeline', 3, 'reviewer');
    expect(closing).toContain('做了什么');
    expect(closing).toContain('验了什么');
    expect(closing).toContain('未通过项与下一步');
    expect(closing).not.toContain('已收敛的结论');
  });
});
