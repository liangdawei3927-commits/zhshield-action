/**
 * 「多Agent核实」的纯逻辑单测：提示词、群名、拉谁进群。
 *
 * 这一层坏掉时界面不会报错，只会让用户拿到一个「群建好了但没人说话」或
 * 「Agent 一本正经地附和」的结果 —— 都是很难从现象反推原因的问题。
 *
 * 直接用真实的 `@zh/i18n`（模块加载即初始化为 zh-Hans），不 mock：
 * 提示词由文案拼成，mock 掉文案就等于测了一个自己编的提示词，
 * 「键名写错 / 占位符漏了」这类真实事故反而测不出来。
 */
import { describe, expect, it } from 'vitest';
import {
  buildVerifyPrompt,
  isVerifiable,
  pickVerifyProviders,
  verifyGroupAnnouncement,
  verifyGroupName,
  verifyScopeLabel,
  verifyTitleFor,
} from '../agent-verify/verify-logic';

const mkIssue = (n: number) => ({
  source: '重构',
  ruleId: 'duplicated-code',
  severity: 'warning',
  file: `packages/a/file${n}.ts`,
  line: n * 10,
  message: `重复代码 #${n}`,
  suggestion: '抽取公共函数',
  domain: 'refactor',
});

const req = (issues = [mkIssue(1), mkIssue(2)], title = '重复代码') => ({
  issues,
  title,
  domainLabel: '代码重构',
});

describe('verifyScopeLabel / verifyGroupName', () => {
  it('范围标签是「分类 + 数量」，用户一眼知道这批有多少条', () => {
    expect(verifyScopeLabel(req())).toBe('重复代码 2 处');
  });

  it('群名带域名与分类：侧边栏里同名分类来自不同域时才分得清', () => {
    const name = verifyGroupName(req());
    expect(name).toContain('代码重构');
    expect(name).toContain('重复代码');
  });
});

describe('buildVerifyPrompt — 四个要求各挡一种坏输出', () => {
  const prompt = buildVerifyPrompt('/tmp/demo', req());

  it('首个要求是判定真伪，而不是直接开修（扫描结论本身不是可信判据）', () => {
    expect(prompt).toMatch(/是否属实|误报/);
  });

  it('要求给出具体修复方案，而不是「建议优化」', () => {
    expect(prompt).toMatch(/改哪个文件|怎么改/);
  });

  it('显式允许反驳：多家厂商的价值就在「另一个模型不同意」', () => {
    expect(prompt).toMatch(/不同意|错在哪/);
  });

  it('明确禁止在核实阶段改文件（此时没有任何执行授权）', () => {
    expect(prompt).toMatch(/不改文件|不允许修改/);
  });

  it('带上项目路径与每条问题的位置，否则 Agent 无处可查', () => {
    expect(prompt).toContain('/tmp/demo');
    expect(prompt).toContain('packages/a/file1.ts');
    expect(prompt).toContain('duplicated-code');
  });

  it('规则分布概览能反映出「同一类问题占了多数」', () => {
    expect(prompt).toContain('duplicated-code × 2');
  });
});

describe('buildVerifyPrompt — 超长分类的截断', () => {
  const many = Array.from({ length: 40 }, (_, i) => mkIssue(i + 1));

  it('只列前 25 条，并显式告知还剩多少条', () => {
    const prompt = buildVerifyPrompt('/tmp/demo', req(many, '重复代码'));
    expect(prompt).toContain('file25.ts');
    expect(prompt).not.toContain('file26.ts');
    // 不告知的话，模型会以为清单到此为止
    expect(prompt).toContain('15');
  });

  it('条数没超上限时不出现「未列出」的说明', () => {
    const prompt = buildVerifyPrompt('/tmp/demo', req([mkIssue(1), mkIssue(2)]));
    expect(prompt).not.toMatch(/未列出/);
  });
});

describe('verifyTitleFor — 单条核实的群名', () => {
  it('取描述首句，不用 ruleId（对用户是黑话）', () => {
    const title = verifyTitleFor({
      source: '重构',
      ruleId: 'magic-number',
      message: '魔法数字 42 应提取为常量。出现 3 次。',
    });
    expect(title).toBe('魔法数字 42 应提取为常量');
  });

  it('描述为空时回落 ruleId，绝不产出空群名', () => {
    expect(verifyTitleFor({ source: 'x', ruleId: 'r1', message: '' })).toBe('r1');
  });

  it('过长时截断：群名在侧边栏只有一行，太长会把域前缀挤掉', () => {
    const title = verifyTitleFor({ source: 'x', ruleId: 'r', message: '很长'.repeat(40) });
    expect(title.length).toBeLessThanOrEqual(25);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('pickVerifyProviders — 拉谁进群', () => {
  const ch = (provider: string, available: boolean) => ({ provider, available });

  it('优先拉探测可用的厂商（拉一个没装进来的只会得到「未给出回应」）', () => {
    const picked = pickVerifyProviders([
      ch('claude', false),
      ch('codex', true),
      ch('gemini', true),
    ]);
    expect(picked).toContain('codex');
    expect(picked).toContain('gemini');
    expect(picked).not.toContain('claude');
  });

  it('最多三家：一轮耗时等于最慢那家，拉五家只是让用户多等', () => {
    const picked = pickVerifyProviders([
      ch('claude', true),
      ch('codex', true),
      ch('gemini', true),
      ch('opencode', true),
      ch('cursor', true),
    ]);
    expect(picked).toHaveLength(3);
  });

  it('可用只有一家时补一个默认厂商：一个模型不算交叉核实', () => {
    const picked = pickVerifyProviders([ch('gemini', true)]);
    expect(picked).toHaveLength(2);
    expect(picked).toContain('gemini');
  });

  it('全都不可用 / 还没探测时回落到默认组合，而不是建一个空群', () => {
    expect(pickVerifyProviders([])).toEqual(['claude', 'codex']);
    expect(pickVerifyProviders([ch('claude', false)])).toEqual(['claude', 'codex']);
  });

  it('未知厂商 id 不进群（未经目录登记的通道跑不起来）', () => {
    const picked = pickVerifyProviders([ch('some-future-cli', true), ch('claude', true)]);
    expect(picked).not.toContain('some-future-cli');
  });

  /**
   * 2026-12-08 用户反馈：侧边栏拖成 Claude / Codex / Cursor 之后，
   * 点「多Agent核实」建出来的群仍是 Claude / Codex / Gemini。
   * 原因是这里按 `PROVIDER_CATALOG` 的静态顺序切前 3 家，没读用户那份顺序。
   */
  it('按用户的侧边栏顺序取前 N 家，而不是目录写死的顺序', () => {
    const allAvailable = [
      ch('claude', true),
      ch('codex', true),
      ch('gemini', true),
      ch('opencode', true),
      ch('cursor', true),
    ];
    const picked = pickVerifyProviders(allAvailable, [
      'claude',
      'codex',
      'cursor',
      'gemini',
      'opencode',
    ]);
    expect(picked).toEqual(['claude', 'codex', 'cursor']);
    expect(picked).not.toContain('gemini');
  });

  it('不传顺序时回落目录顺序（老调用方与既有行为不变）', () => {
    const allAvailable = [ch('claude', true), ch('codex', true), ch('gemini', true)];
    expect(pickVerifyProviders(allAvailable)).toEqual(['claude', 'codex', 'gemini']);
  });

  it('可用性优先于顺序：排在前面但没登录的会被跳过，不硬拉进来', () => {
    const picked = pickVerifyProviders(
      [ch('claude', true), ch('codex', true), ch('cursor', false), ch('gemini', true)],
      ['cursor', 'claude', 'codex', 'gemini'],
    );
    expect(picked).toEqual(['claude', 'codex', 'gemini']);
  });

  it('顺序里混了未知 / 重复 id 也不影响结果（脏 localStorage 不该漏掉厂商）', () => {
    const picked = pickVerifyProviders(
      [ch('claude', true), ch('codex', true), ch('cursor', true)],
      ['nope', 'cursor', 'cursor', 'codex', 'claude'],
    );
    expect(picked).toEqual(['cursor', 'codex', 'claude']);
  });
});

describe('isVerifiable — 不值得核实的请求', () => {
  it('没有问题就不该建群', () => {
    expect(isVerifiable(req([]))).toBe(false);
  });

  it('没有分类标题也不该建群（群名会变成空的）', () => {
    expect(isVerifiable(req([mkIssue(1)], '   '))).toBe(false);
  });

  it('null / undefined 一律不通过', () => {
    expect(isVerifiable(null)).toBe(false);
    expect(isVerifiable(undefined)).toBe(false);
  });

  it('正常请求通过', () => {
    expect(isVerifiable(req())).toBe(true);
  });
});

describe('buildVerifyPrompt：只读只限本轮', () => {
  it('第 4 条把只读约束限定在本轮，并给「转入修复」留出口', () => {
    const text = buildVerifyPrompt('/Users/me/proj', req());
    // 2026-12-08 现场：这条提示词作为用户发言留在会话上下文里，自动转流水线
    // 后执行者仍按「不改文件」办。措辞必须说清它只管核实轮，修复指令来了照改。
    expect(text).toContain('本轮只核实');
    expect(text).toContain('修复指令');
    expect(text).not.toContain('等我看过你们的结论再决定怎么动手');
  });
});

describe('verifyGroupAnnouncement', () => {
  it('公告说清来源，并给「核实后可直接修复」留出口（不把只读写死）', () => {
    const text = verifyGroupAnnouncement(req());
    expect(text).toContain('重复代码 2 处');
    // 公告每一轮都会注入 Agent 上下文，是长期约束：写死「不允许修改」会让用户
    // 核实完也永远点不动修复（2026-12-07 现场，Codex 只能重复 TASK: CONTINUE）。
    // 只读约束只随核实那一轮的提示词下发（见 buildVerifyPrompt 的第 4 条）。
    expect(text).not.toMatch(/不允许修改|不得修改|No file may be modified/);
    expect(text).toMatch(/修复指令/);
  });
});
