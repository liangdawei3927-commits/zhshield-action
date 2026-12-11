/**
 * 自动转流水线后的提示词：历史里的「只核实，不改文件」必须被显式作废。
 *
 * ## 这条锁的是什么
 *
 * 核实群的第一条用户发言是扫描核实提示词，末条要求原文为
 * 「现在只核实，不改文件。等我看过你们的结论再决定怎么动手」。
 * 讨论收敛后自动转流水线时，这条发言**仍然留在会话历史里**并被逐轮重放。
 *
 * 2026-12-08 现场：流水线跑了 14 步、102 个动作、89 条命令，执行者只写了两支
 * 分析脚本（`scripts/analysis/*.py`），一行业务代码没改，审查者连续判
 * `VERDICT: FAIL 交付物仍未进版本库`。根因就是没人告诉模型「那条只读要求已失效」。
 *
 * 所以这里不测「提示词里有没有流水线字样」，而是把**真实历史**喂进
 * `buildChatPrompt`，断言三件事同时成立：
 * 1. 只读约束被明确作废（否则模型照旧只读）；
 * 2. 自动档的执行授权确实下发（否则 CLI 侧不会放开写）；
 * 3. 提交 / 推送被排除出验收范围（否则审查者永远判 FAIL）。
 */
import { describe, expect, it } from 'vitest';
import { buildChatPrompt, type ChatAgent, type ChatMessage } from '../agent-chat/chat-core';
import { buildVerifyPrompt } from '../agent-verify/verify-logic';

const executor: ChatAgent = {
  key: 'claude',
  name: 'Claude',
  provider: 'claude',
  model: null,
  duty: '',
  systemPrompt: '你是Claude',
  sessionId: null,
  role: 'executor',
};

const reviewer: ChatAgent = {
  key: 'codex',
  name: 'Codex',
  provider: 'codex',
  model: null,
  duty: '',
  systemPrompt: '',
  sessionId: null,
  role: 'reviewer',
};

/** 真实的核实提示词（含第 4 条只读要求），作为会话里的第一条用户发言 */
function verifyHistory(): ChatMessage[] {
  const prompt = buildVerifyPrompt('/Users/me/proj', {
    issues: [
      {
        source: '重构',
        ruleId: 'duplicated-code',
        severity: 'warning',
        file: 'packages/a/x.ts',
        line: 10,
        message: '重复代码',
        suggestion: '抽公共函数',
        domain: 'refactor',
      },
    ],
    title: '重复代码',
    domainLabel: '代码重构',
  });
  return [
    {
      id: 'm1',
      kind: 'user',
      content: prompt,
      failed: false,
      createdAt: 1,
      attachments: [],
    },
  ];
}

function pipelineOpts(agent: ChatAgent, extra: Record<string, unknown> = {}) {
  return {
    agent,
    history: verifyHistory(),
    roundSoFar: [],
    userInput: '',
    mode: 'pipeline' as const,
    round: 2,
    autoTurn: true,
    permission: 'auto' as const,
    ...extra,
  };
}

describe('自动转流水线的提示词', () => {
  it('首次发言重放历史时：只读句与作废声明同时出现', () => {
    // 历史重放只发生在参与者首次发言（续聊由 CLI 会话自带上下文）
    const prompt = buildChatPrompt(pipelineOpts(executor, { firstTime: true }));
    // 前置事实：历史确实重放了核实提示词的只读要求
    expect(prompt).toContain('本轮只核实，不改文件');
    // 判据：作废声明与它同时出现，且指向「本轮按修复执行」
    expect(prompt).toContain('现在已失效');
    expect(prompt).toContain('本轮按修复执行');
  });

  it('续聊轮不重放历史，但作废声明仍必须无条件下发', () => {
    // 这条是真正的关键：续聊轮的提示词里没有历史原文，
    // 模型只靠 CLI 会话记忆里的旧指令；如果作废声明依赖历史才会出现，
    // 第 2 步之后它就不再提醒，模型又滑回只读（2026-12-08 现场跑了 14 步）
    const prompt = buildChatPrompt(pipelineOpts(executor));
    expect(prompt).not.toContain('本轮只核实，不改文件');
    expect(prompt).toContain('现在已失效');
    expect(prompt).toContain('本轮按修复执行');
  });

  it('自动档执行步拿到写授权，不会被历史里的只读要求压回去', () => {
    const prompt = buildChatPrompt(pipelineOpts(executor));
    expect(prompt).toContain('执行授权 · 自动模式');
    expect(prompt).toContain('允许修改当前项目内的任意文件');
    // 授权与作废声明都要在同一份提示词里：只给授权不作废旧约束，
    // 模型会回一句「你之前说不要改」然后原地不动（2026-12-08 现场）
    expect(prompt).toContain('执行步');
  });

  it('执行步不允许自作主张提交或推送', () => {
    const prompt = buildChatPrompt(pipelineOpts(executor));
    expect(prompt).toContain('不要自行提交或推送');
  });

  it('验收步把提交 / 推送排除出验收范围，避免无限退回', () => {
    const prompt = buildChatPrompt(pipelineOpts(reviewer));
    expect(prompt).toContain('验收步');
    expect(prompt).toContain('提交、推送、安装依赖等仓库状态操作不属于验收范围');
    // 审查者仍然只读，这条不能被上面的放宽冲掉
    expect(prompt).toContain('不要改任何文件');
  });

  it('讨论档不受影响：没有流水线的作废声明', () => {
    const prompt = buildChatPrompt({
      agent: executor,
      history: verifyHistory(),
      roundSoFar: [],
      userInput: '还有别的风险吗',
      mode: 'exchange',
      round: 1,
    });
    expect(prompt).not.toContain('现在已失效');
  });
});
