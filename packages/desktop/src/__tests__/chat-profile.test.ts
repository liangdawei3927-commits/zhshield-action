/**
 * 档案提案的纯逻辑：解析、校验、格式化、结果回填。
 *
 * 这里不碰文件系统：写盘在 `staff-profile-write.ts`，由 IPC 确认后才调用。
 * 先锁纯逻辑，文件层的问题（备份、并发、部分写入）才不会被解析错误掩盖。
 */
import { describe, expect, it } from 'vitest';
import {
  applyResultToLog,
  formatIndexLine,
  formatProfileEntry,
  hasEntryId,
  insertIndexLine,
  parseProfileSignal,
  profilePromptBlock,
  profileProposalFromMessages,
  type ProfileEntryProposal,
} from '../agent-chat/chat-profile';
import {
  coldStartPromptFor,
  coldStartStateAfter,
  coldStartStateSkipped,
  isColdStartSkip,
  type ColdStartState,
} from '../agent-chat/chat-cold-start';
import type { ChatMessage } from '../agent-chat/chat-core';

const TODAY = '2026-12-04';

function profileLine(
  over: Partial<
    Record<'date' | 'scene' | 'judgment' | 'prediction' | 'evidence' | 'tag', string>
  > = {},
): string {
  const date = over.date ?? TODAY;
  const scene = over.scene ?? '要不要现在返工';
  const judgment = over.judgment ?? '先收尾，再做新的';
  const prediction = over.prediction ?? '两周内返工成本低于切换成本';
  const evidence = over.evidence ?? '用户亲口说手上的活没收完';
  const tag = over.tag ?? 'finish-first';
  return `PROFILE-PROPOSAL: ${date} | ${scene} | ${judgment} | ${prediction} | ${evidence} | ${tag}`;
}

function msg(over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: '1',
    kind: 'agent',
    agentKey: 'chief',
    name: '参谋',
    content: profileLine(),
    failed: false,
    createdAt: 1,
    attachments: [],
    ...over,
  };
}

describe('PROFILE-PROPOSAL 解析', () => {
  it('6 段齐全时生成稳定 ID', () => {
    const r = parseProfileSignal(profileLine(), { today: TODAY });
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.proposal.kind).toBe('profile');
    if (r.proposal.kind !== 'profile') return;
    expect(r.proposal.entryId).toBe('2026-12-04-finish-first');
    expect(r.proposal.prediction).toBe('两周内返工成本低于切换成本');
  });

  it('取最后一条标记：先复述格式、再给结论是常态', () => {
    const text = `格式是 PROFILE-PROPOSAL: ...\n${profileLine()}`;
    const r = parseProfileSignal(text, { today: TODAY });
    expect(r?.ok).toBe(true);
  });

  it('段数不够直接拒绝，不猜字段', () => {
    const r = parseProfileSignal('PROFILE-PROPOSAL: 2026-12-04 | 场景 | 判断', { today: TODAY });
    expect(r).toMatchObject({ ok: false });
  });

  it('未来日期拒绝：这是当时的判断，不是计划', () => {
    const r = parseProfileSignal(profileLine({ date: '2026-12-05' }), { today: TODAY });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('未来') });
  });

  it('不存在的日期拒绝', () => {
    const r = parseProfileSignal(profileLine({ date: '2026-02-30' }), { today: TODAY });
    expect(r).toMatchObject({ ok: false });
  });

  it('预测写“待回填”拒绝：事后补写等于编造', () => {
    const r = parseProfileSignal(profileLine({ prediction: '待回填' }), { today: TODAY });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('待回填') });
  });

  it('tag 不接受大写、空格和中文', () => {
    const r = parseProfileSignal(profileLine({ tag: 'Finish First' }), { today: TODAY });
    expect(r).toMatchObject({ ok: false });
  });

  it('判断里出现反引号或箭头会破坏索引行，拒绝', () => {
    const r = parseProfileSignal(profileLine({ judgment: '先看 `tag` → 再判断' }), {
      today: TODAY,
    });
    expect(r).toMatchObject({ ok: false });
  });

  it('没有标记返回 null，不把普通正文当提案', () => {
    expect(parseProfileSignal('我觉得先收尾比较好。', { today: TODAY })).toBeNull();
  });
});

describe('RESULT 解析', () => {
  it('3 段齐全时带回填目标', () => {
    const r = parseProfileSignal(
      'RESULT: 2026-12-04-finish-first | 没有返工 | 三个月后仍在用同一版',
      { today: TODAY },
    );
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.proposal.kind).toBe('result');
    if (r.proposal.kind !== 'result') return;
    expect(r.proposal.entryId).toBe('2026-12-04-finish-first');
    expect(r.proposal.result).toBe('没有返工');
  });

  it('缺证据、坏 ID、待回填都拒绝', () => {
    expect(
      parseProfileSignal('RESULT: 2026-12-04-finish-first | 没返工', { today: TODAY }),
    ).toMatchObject({
      ok: false,
    });
    expect(
      parseProfileSignal('RESULT: 2026-12-04-f | 没返工 | 证据', { today: TODAY }),
    ).toMatchObject({ ok: false });
    expect(
      parseProfileSignal('RESULT: 2026-12-04-finish-first | 待回填 | 证据', { today: TODAY }),
    ).toMatchObject({ ok: false });
  });
});

describe('从落库发言里取提案', () => {
  it('只认参谋、跳过失败占位，后者覆盖前者', () => {
    const first = msg({ id: '1', content: profileLine({ tag: 'first-tag' }) });
    const failed = msg({ id: '2', content: profileLine({ tag: 'bad-tag' }), failed: true });
    const guest = msg({ id: '3', agentKey: 'claude', content: profileLine({ tag: 'guest-tag' }) });
    const last = msg({ id: '4', content: profileLine({ tag: 'last-tag' }) });
    const proposal = profileProposalFromMessages([first, failed, guest, last], {
      staffAgentKey: 'chief',
      today: TODAY,
    });
    expect(proposal?.kind).toBe('profile');
    expect(proposal?.messageId).toBe('4');
    if (proposal?.kind === 'profile') expect(proposal.tag).toBe('last-tag');
  });
});

describe('条目与索引格式化', () => {
  const proposal: ProfileEntryProposal = {
    kind: 'profile',
    messageId: '1',
    date: TODAY,
    scene: '要不要现在返工',
    judgment: '先收尾，再做新的',
    prediction: '两周内返工成本低于切换成本',
    evidence: '用户亲口说手上的活没收完',
    tag: 'finish-first',
    entryId: '2026-12-04-finish-first',
  };

  it('条目字段与现有 judgment-log 同口径，并写显式 ID', () => {
    const entry = formatProfileEntry(proposal);
    expect(entry).toContain('### 2026-12-04 · 要不要现在返工');
    expect(entry).toContain('- 预测：两周内返工成本低于切换成本');
    expect(entry).toContain('- 结果：待回填');
    expect(entry).toContain('- ID：2026-12-04-finish-first');
    expect(entry).toContain('- origin: user');
  });

  it('索引行使用 日期-tag 指针与“亲口”来源', () => {
    expect(formatIndexLine(proposal)).toBe(
      '- 12-04 `finish-first` 先收尾，再做新的 → judgment-log#2026-12-04-finish-first 【亲口】',
    );
  });

  it('有月份就插到该月末尾，没有就新开一节', () => {
    const index =
      '# 判断日志\n\n## 2026-12\n\n- 12-01 `old` 旧条目 → judgment-log#2026-12-01-old 【回溯】\n';
    const next = insertIndexLine(index, TODAY, formatIndexLine(proposal));
    expect(next).toContain('- 12-01 `old`');
    expect(next).toContain('- 12-04 `finish-first`');
    // 旧条目仍在前面，新条目在该月末尾
    expect(next.indexOf('12-01')).toBeLessThan(next.indexOf('12-04'));

    const empty = insertIndexLine('# 判断日志\n', TODAY, formatIndexLine(proposal));
    expect(empty).toContain('## 2026-12');
    expect(empty).toContain('- 12-04 `finish-first`');
  });

  it('ID 查重只认独立字段行', () => {
    expect(hasEntryId('- ID：2026-12-04-finish-first\n', '2026-12-04-finish-first')).toBe(true);
    expect(hasEntryId('- ID：2026-12-04-finish-first-2\n', '2026-12-04-finish-first')).toBe(false);
  });
});

describe('结果回填', () => {
  const log = [
    '# 判断日志',
    '',
    '### 2026-12-04 · 要不要现在返工',
    '',
    '- 场景：要不要现在返工',
    '- 判断：先收尾，再做新的',
    '- 依据：用户亲口说手上的活没收完',
    '- 前提：待回填',
    '- 预测：两周内返工成本低于切换成本',
    '- 结果：待回填',
    '- 标签：finish-first',
    '- ID：2026-12-04-finish-first',
    '- origin: user',
    '',
    '### 2026-12-05 · 另一条',
    '',
    '- 结果：待回填',
    '- ID：2026-12-05-other-entry',
    '',
  ].join('\n');

  it('只改目标条目的结果，并补证据；不碰下一条', () => {
    const r = applyResultToLog(log, {
      kind: 'result',
      messageId: '9',
      entryId: '2026-12-04-finish-first',
      result: '没有返工，三个月后仍在用',
      evidence: '三个月后的会话记录',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.content).toContain('- 结果：没有返工，三个月后仍在用');
    expect(r.content).toContain('- 证据：三个月后的会话记录');
    expect(r.content.indexOf('2026-12-05')).toBeGreaterThan(r.content.indexOf('证据'));
  });

  it('已有结果不能覆盖：重复点击或想篡改历史都拒绝', () => {
    const once = applyResultToLog(log, {
      kind: 'result',
      messageId: '9',
      entryId: '2026-12-04-finish-first',
      result: '没有返工',
      evidence: '记录',
    });
    expect(once.ok).toBe(true);
    if (!once.ok) return;
    const twice = applyResultToLog(once.content, {
      kind: 'result',
      messageId: '9',
      entryId: '2026-12-04-finish-first',
      result: '改口了',
      evidence: '另一份记录',
    });
    expect(twice).toMatchObject({ ok: false, error: expect.stringContaining('已有结果') });
  });

  it('条目不存在时明确报错', () => {
    const r = applyResultToLog(log, {
      kind: 'result',
      messageId: '9',
      entryId: '2026-12-04-nope',
      result: '没有',
      evidence: '记录',
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('不存在') });
  });
});

describe('参谋提示词块', () => {
  it('始终包含提案与回填格式，并写明今天日期', () => {
    const block = profilePromptBlock({ emptyArchive: false, today: TODAY });
    expect(block).toContain('PROFILE-PROPOSAL: YYYY-MM-DD');
    expect(block).toContain('RESULT: 条目ID');
    expect(block).toContain(`今天是 ${TODAY}`);
    expect(block).toContain('未确认只记提案审计，不改档案');
  });

  it('只有档案为空才追冷启动四问，且允许跳过', () => {
    const empty = profilePromptBlock({ emptyArchive: true, today: TODAY });
    expect(empty).toContain('冷启动');
    expect(empty).toContain('最近一次让你犹豫的取舍');
    expect(empty).toContain('他不想聊就跳过');
    expect(profilePromptBlock({ emptyArchive: false, today: TODAY })).not.toContain('冷启动');
  });

  it('按持久化状态续问下一题，不重复上一题', () => {
    const block = profilePromptBlock({
      coldStart: { kind: 'next', question: 2 },
      today: TODAY,
    });
    expect(block).toContain('冷启动');
    expect(block).toContain('前 1 个问题已经问过');
    expect(block).toContain('当时否掉了什么');
    expect(block).not.toContain('最近一次让你犹豫的取舍');
  });

  it('off 状态逐字不出现冷启动', () => {
    expect(
      profilePromptBlock({ coldStart: { kind: 'off' }, emptyArchive: true, today: TODAY }),
    ).not.toContain('冷启动');
  });
});

describe('冷启动状态机（C6 跳过不追）', () => {
  const initial: ColdStartState = { asked: 0, skipped: false, completed: false };

  it('档案为空且未问过时只发第一问', () => {
    expect(coldStartPromptFor(initial, { archiveEmpty: true })).toEqual({ kind: 'first' });
  });

  it('问过一题后只续问第二题，不再从头问', () => {
    const afterFirst = coldStartStateAfter(initial, { kind: 'first' });
    expect(afterFirst).toMatchObject({ asked: 1, completed: false });
    expect(coldStartPromptFor(afterFirst, { archiveEmpty: true })).toEqual({
      kind: 'next',
      question: 2,
    });
  });

  it('跳过落盘后，即使用户再说“继续”也不再引导', () => {
    const skipped = coldStartStateSkipped(coldStartStateAfter(initial, { kind: 'first' }));
    expect(skipped).toMatchObject({ skipped: true, completed: true });
    expect(coldStartPromptFor(skipped, { archiveEmpty: true, userText: '继续' })).toEqual({
      kind: 'off',
    });
  });

  it('四问问完后自动收口', () => {
    let state = initial;
    for (const q of [1, 2, 3, 4] as const) {
      state = coldStartStateAfter(state, q === 1 ? { kind: 'first' } : { kind: 'next', question: q });
    }
    expect(state).toMatchObject({ asked: 4, completed: true });
    expect(coldStartPromptFor(state, { archiveEmpty: true })).toEqual({ kind: 'off' });
  });

  it('档案已有真实条目时从不引导', () => {
    expect(coldStartPromptFor(initial, { archiveEmpty: false })).toEqual({ kind: 'off' });
  });

  it('只把明确的短句命令当跳过，不误伤“不要跳过”', () => {
    for (const text of ['跳过', '跳过吧', '不想聊这个', '算了', '先不聊了']) {
      expect(isColdStartSkip(text)).toBe(true);
    }
    for (const text of ['继续', '我不想跳过问题，继续问', '聊聊别的']) {
      expect(isColdStartSkip(text)).toBe(false);
    }
  });
});
