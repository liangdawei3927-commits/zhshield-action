/**
 * 会话模式（交流 / 辩论 / 反驳）的纯逻辑用例。
 *
 * 锁的全是**确定性判据**：轮次上限、阶段推进、调度推导、提示词口径。
 * 至于「模型这一轮是否真的提出了达标漏洞」，那是收敛判定的事，
 * 不在本文件的断言范围 —— 这里不能也不需要起 DB 或 IPC。
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_MODE_DEFAULT_ROUNDS,
  CHAT_MAX_ROUNDS,
  CHAT_ROUND_EXTEND_STEP,
  CHAT_SESSION_MODES,
  advanceSessionMode,
  chatModeClosingBlock,
  chatModeHint,
  chatModeLabel,
  chatModePromptBlock,
  chatModeSerial,
  countUserRounds,
  effectiveRoundCap,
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

  it('五档显示名与悬停说明一一对应', () => {
    expect(CHAT_SESSION_MODES.map(chatModeLabel)).toEqual([
      '交流',
      '辩论',
      '反驳',
      '执行',
      '流水线',
    ]);
    expect(chatModeHint('pipeline')).toContain('验收');
    expect(chatModeHint('pipeline')).toContain('只有一个人在写');
    expect(chatModeHint('debate')).toContain('反例/数据');
    expect(chatModeHint('rebut')).toContain('证伪路径');
    expect(chatModeHint('exchange')).toContain('结论和下一步');
    // 执行档必须写清「会改文件、其他人不发言」，否则用户以为它还是在讨论
    expect(chatModeHint('execute')).toContain('改文件');
    expect(chatModeHint('execute')).toContain('其他人默认不发言');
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

  it('参谋会话不受讨论轮次硬顶约束（2026-12-03 用户报障）', () => {
    // 参谋是永久单会话（参谋群不可删、一个群 = 一个会话），没有「新开话题」这条出路。
    // 用户实测聊到第 16 句就被拦住，点过一次「再续 10 轮」后又在 20 轮卡住。
    // 10 轮封顶挡的是多模型辩论停不下来地烧钱，不该继承到 1 对 1 顾问身上。
    const staff = true;
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'exchange', CHAT_MAX_ROUNDS, staff)).toBeNull();
    expect(roundBudgetRejection(200, 'exchange', CHAT_MAX_ROUNDS, staff)).toBeNull();
    // 即使误传了执行档，参谋也应先被豁免
    expect(roundBudgetRejection(9999, 'execute', CHAT_MAX_ROUNDS, staff)).toBeNull();
    // 群聊一侧不受影响：缺省参数逐字维持旧行为
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'exchange', CHAT_MAX_ROUNDS, false)).toContain(
      '不再接收新发言',
    );
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'exchange')).toContain('不再接收新发言');
  });

  it('换话题时执行档降回交流，其余档原样保留', () => {
    // 执行档会顺带把权限抬到可改代码；换话题时权限被强制退回只讨论，
    // 模式若留在「执行」，界面就成了「执行 + 只讨论」这种自相矛盾的组合
    expect(modeOnSessionSwitch('execute')).toBe('exchange');
    expect(modeOnSessionSwitch('exchange')).toBe('exchange');
    expect(modeOnSessionSwitch('debate')).toBe('debate');
    expect(modeOnSessionSwitch('rebut')).toBe('rebut');
    // 流水线同执行档：它也会把权限抬到手动，换话题时不能留下「流水线 + 规划」
    expect(modeOnSessionSwitch('pipeline')).toBe('exchange');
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

describe('执行档：没有收束轮，不设轮数上限', () => {
  it('执行档任何轮次都不会被判成收束轮（任务不能半途收束）', () => {
    expect(roundPhase('execute', 10)).not.toBe('closing');
    expect(roundPhase('execute', CHAT_MAX_ROUNDS + 5)).not.toBe('closing');
  });

  it('执行档不按轮数拦：跑过 10 轮、跑过旧的 40 步上限都放行（2026-12-06）', () => {
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'execute')).toBeNull();
    expect(roundBudgetRejection(40, 'execute')).toBeNull();
    expect(roundBudgetRejection(9999, 'execute')).toBeNull();
  });

  it('讨论档仍按轮次封顶', () => {
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'debate')).toContain('10 轮上限');
    // 交流与反驳同属讨论三档，同一条硬顶
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'exchange')).toContain('10 轮上限');
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'rebut')).toContain('10 轮上限');
  });
});

describe('流水线：结束于验收通过', () => {
  it('不设收束轮：验收结论由审查者给，不该被系统总结顶掉', () => {
    expect(roundPhase('pipeline', CHAT_MAX_ROUNDS)).toBe('overdue');
  });

  it('不按步数拦：跑过 10 轮、跑过旧的 40 步上限都放行', () => {
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'pipeline')).toBeNull();
    expect(roundBudgetRejection(40, 'pipeline')).toBeNull();
    expect(roundBudgetRejection(9999, 'pipeline')).toBeNull();
  });

  it('执行步要求交接验收；验收步只读并给 VERDICT 标记', () => {
    const exec = chatModePromptBlock('pipeline', 1, 'executor');
    expect(exec).toContain('执行步');
    expect(exec).toContain('HANDOFF');
    const review = chatModePromptBlock('pipeline', 1, 'reviewer');
    expect(review).toContain('验收步');
    expect(review).toContain('VERDICT: PASS');
    expect(review).toContain('不要改任何文件');
  });

  it('收束三项是「做了什么 / 验了什么 / 未通过项」，不复用讨论模板', () => {
    const closing = chatModeClosingBlock('pipeline', 3, 'reviewer');
    expect(closing).toContain('做了什么');
    expect(closing).toContain('验了什么');
    expect(closing).toContain('未通过项与下一步');
    expect(closing).not.toContain('已收敛的结论');
  });
});

describe('手动解除轮次上限（迁移 026）', () => {
  it('有效上限 = 硬顶 + 额外额度，脏值一律归零而不是把上限改小', () => {
    expect(effectiveRoundCap(0)).toBe(CHAT_MAX_ROUNDS);
    expect(effectiveRoundCap(undefined)).toBe(CHAT_MAX_ROUNDS);
    expect(effectiveRoundCap(null)).toBe(CHAT_MAX_ROUNDS);
    expect(effectiveRoundCap(CHAT_ROUND_EXTEND_STEP)).toBe(
      CHAT_MAX_ROUNDS + CHAT_ROUND_EXTEND_STEP,
    );
    // 负数 / NaN / 小数来自脏库与旧文件；算错方向是「正常话题在第 10 轮之后寸步难行」
    expect(effectiveRoundCap(-5)).toBe(CHAT_MAX_ROUNDS);
    expect(effectiveRoundCap(Number.NaN)).toBe(CHAT_MAX_ROUNDS);
    expect(effectiveRoundCap(3.7)).toBe(CHAT_MAX_ROUNDS + 3);
  });

  it('解除之后第 11 轮放行；到新上限仍然拦，并且文案给出「再续」这条出路', () => {
    const cap = effectiveRoundCap(CHAT_ROUND_EXTEND_STEP);
    expect(roundBudgetRejection(CHAT_MAX_ROUNDS, 'debate', cap)).toBeNull();
    expect(roundBudgetRejection(cap, 'debate', cap)).toContain(`已达 ${cap} 轮上限`);
    // 只说「请新开话题」等于逼用户把背景重讲一遍，解除入口必须出现在文案里
    expect(roundBudgetRejection(cap, 'debate', cap)).toContain(
      `再续 ${CHAT_ROUND_EXTEND_STEP} 轮`,
    );
  });

  it('阶段跟着新上限走：解除之后第 11 轮不再是收束轮', () => {
    const cap = effectiveRoundCap(CHAT_ROUND_EXTEND_STEP);
    expect(isRoundCapReached(CHAT_MAX_ROUNDS, cap)).toBe(false);
    expect(roundPhase('debate', CHAT_MAX_ROUNDS, cap)).toBe('overdue');
    // 新上限那一轮才是收束轮
    expect(roundPhase('debate', cap, cap)).toBe('closing');
  });

  it('提示词的分母用有效上限：写「第 12/10 轮」会让模型按收束轮自我收尾', () => {
    const cap = effectiveRoundCap(CHAT_ROUND_EXTEND_STEP);
    const block = chatModePromptBlock('debate', 12, undefined, cap);
    expect(block).toContain(`第 12/${cap} 轮`);
    expect(block).not.toContain(`第 12/${CHAT_MAX_ROUNDS} 轮`);
    // 到新上限时仍然要说清「这是收束轮」
    expect(chatModePromptBlock('debate', cap, undefined, cap)).toContain('已到上限');
  });

  it('不收额外上限时逐字保持旧文案（旧调用方行为不变）', () => {
    expect(chatModePromptBlock('debate', 3)).toContain(`第 3/${CHAT_MAX_ROUNDS} 轮`);
    expect(chatModeClosingBlock('debate', 3)).toContain(`第 3/${CHAT_MAX_ROUNDS} 轮`);
  });
});
