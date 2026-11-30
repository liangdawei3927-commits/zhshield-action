/**
 * Agent 运行模式三档：从输入区一路到五家 CLI 的守卫（2026-11-25 晚，2026-11-30 改三档）。
 *
 * 要防的是最恶劣的一类假功能：界面显示「手动模式」，底层却仍跑
 * `--mode plan` / `--agent plan` / `--sandbox read-only`，或者三档只是同一个
 * 按钮换皮。所以逐家断言「规划档只读」与「手动 / 自动真放开」两侧，并反向锁住
 * 全放开开关。
 *
 * 三档的语义（用户 2026-11-30 原话）：
 * - 规划：「意思意思出规划方案，不需要我授权」→ 只读
 * - 手动：「每一次修改文件文档都需要我手动授权」→ CLI 放开写，但提示词强制逐次申请
 * - 自动：「有 Agent 决定，必要时我授权」→ CLI 放开写，提示词授权它自行判断
 *
 * 全部是参数与纯函数断言，不发真实请求、不需要 Electron 窗口。
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildChatPrompt, type ChatAgent } from '../agent-chat/chat-core';
import {
  CHAT_PERMISSION_SPECS,
  DEFAULT_CHAT_PERMISSION,
  canWriteFiles,
  isAutoPermission,
  needsPermissionConfirm,
  normalizeChatPermission,
  pickChatDisclaimer,
  shouldRunSerial,
  type ChatPermission,
} from '../agent-chat/chat-permission';
// chat-core 仍 re-export 旧入口：老调用方不必逐个改路径
import { normalizeChatPermission as normalizeViaCore } from '../agent-chat/chat-core';
import { buildClaudeArgs } from '../../electron/agent-channels/claude';
import { buildCodexArgs } from '../../electron/agent-channels/codex';
import { buildGeminiArgs } from '../../electron/agent-channels/gemini';
import { buildOpencodeArgs } from '../../electron/agent-channels/opencode';
import { buildCursorArgs } from '../../electron/agent-channels/cursor';
import { defineAgentChannel } from '../../electron/agent-channels/types';
import { runChild } from '../../electron/agent-spawn';

// 拦住真正的 spawn：下面只关心「档位有没有传进 buildArgs」，不发任何请求
vi.mock('../../electron/agent-spawn', () => ({
  runChild: vi.fn(async () => ({ code: 0, stdout: '', stderr: '', timedOut: false })),
}));

const PLAN: ChatPermission = 'plan';
/** 解除 CLI 只读的两档：手动与自动 */
const WRITE_MODES: readonly ChatPermission[] = ['manual', 'auto'];

/** 一次拿到五家在某一档位下的参数，方便逐家比较 */
function argsFor(permission: ChatPermission | undefined) {
  return {
    claude: buildClaudeArgs({
      prompt: 'hi',
      sessionId: null,
      newSessionId: 'u',
      permission,
    }),
    codex: buildCodexArgs({ prompt: 'hi', sessionId: null, permission }),
    codexResuming: buildCodexArgs({ prompt: 'hi', sessionId: 'sid-1', permission }),
    gemini: buildGeminiArgs({
      prompt: 'hi',
      sessionId: null,
      newSessionId: 'u',
      permission,
    }),
    opencode: buildOpencodeArgs({ prompt: 'hi', sessionId: null, permission }),
    cursor: buildCursorArgs({ prompt: 'hi', sessionId: null, permission }),
  };
}

const valueAfter = (args: string[], flag: string): string | undefined => {
  const i = args.indexOf(flag);
  return i < 0 ? undefined : args[i + 1];
};

describe('档位归一化：IPC 边界不信任渲染层', () => {
  it('默认 plan；三个新字面量原样通过，旧四档按「宁可更保守」映射', () => {
    expect(DEFAULT_CHAT_PERMISSION).toBe('plan');
    for (const [input, expected] of [
      [undefined, 'plan'],
      [null, 'plan'],
      ['plan', 'plan'],
      ['manual', 'manual'],
      ['auto', 'auto'],
      // 旧四档：docs / code / all 都收进手动（仍需逐次授权），discuss 等价 plan
      ['discuss', 'plan'],
      ['docs', 'manual'],
      ['code', 'manual'],
      ['all', 'manual'],
      ['execute', 'plan'],
    ] as const) {
      expect(normalizeChatPermission(input)).toBe(expected);
    }
    // chat-core 的 re-export 必须指向同一份实现
    expect(normalizeViaCore('auto')).toBe('auto');
    expect(normalizeViaCore('execute')).toBe('plan');
  });

  it('脏值一律退回规划档，绝不因为拼写错误把写权限放出去', () => {
    for (const bad of ['Plan', 'AUTO', 'auto ', 'bypassPermissions', 1, {}, ['auto']]) {
      expect(normalizeChatPermission(bad)).toBe('plan');
    }
  });

  it('只有非规划档解除只读；升档要确认、降档不要', () => {
    expect(canWriteFiles('plan')).toBe(false);
    for (const p of WRITE_MODES) expect(canWriteFiles(p)).toBe(true);
    expect(canWriteFiles('execute' as ChatPermission)).toBe(false);

    expect(needsPermissionConfirm('plan', 'manual')).toBe(true);
    expect(needsPermissionConfirm('manual', 'auto')).toBe(true);
    expect(needsPermissionConfirm('auto', 'manual')).toBe(false);
    expect(needsPermissionConfirm('manual', 'plan')).toBe(false);
    expect(needsPermissionConfirm('plan', 'plan')).toBe(false);
  });

  it('只有自动档把判断权交给 Agent', () => {
    expect(isAutoPermission('auto')).toBe(true);
    expect(isAutoPermission('manual')).toBe(false);
    expect(isAutoPermission(undefined)).toBe(false);
  });

  it('菜单正好三档，标签是规划 / 手动 / 自动', () => {
    expect(CHAT_PERMISSION_SPECS.map((s) => s.id)).toEqual(['plan', 'manual', 'auto']);
    expect(CHAT_PERMISSION_SPECS.map((s) => s.label)).toEqual(['规划模式', '手动模式', '自动模式']);
  });
});

describe('规划档（默认）：五家全部只读，旧行为逐字不变', () => {
  const a = argsFor(PLAN);

  it('Claude 不传任何放开权限的参数', () => {
    expect(a.claude.join(' ')).not.toContain('--permission-mode');
    expect(a.claude.join(' ')).not.toContain('--allowedTools');
    expect(a.claude.join(' ')).not.toContain('bypassPermissions');
  });

  it('Codex 显式 read-only，续聊用 -c 配置覆盖', () => {
    expect(valueAfter(a.codex, '--sandbox')).toBe('read-only');
    expect(a.codexResuming).not.toContain('--sandbox');
    expect(a.codexResuming.join(' ')).toContain('sandbox_mode="read-only"');
  });

  it('Gemini plan / OpenCode plan / Cursor plan', () => {
    expect(valueAfter(a.gemini, '--approval-mode')).toBe('plan');
    expect(valueAfter(a.opencode, '--agent')).toBe('plan');
    expect(valueAfter(a.cursor, '--mode')).toBe('plan');
  });

  it('不传档位与显式 plan 结果一致（旧调用方不变）', () => {
    expect(argsFor(undefined)).toEqual(a);
  });
});

describe('手动 / 自动：五家真的解除只读（不是 UI 摆设）', () => {
  for (const mode of WRITE_MODES) {
    describe(mode, () => {
      const a = argsFor(mode);

      it('Claude → acceptEdits，Codex → workspace-write（续聊同步）', () => {
        expect(valueAfter(a.claude, '--permission-mode')).toBe('acceptEdits');
        expect(valueAfter(a.codex, '--sandbox')).toBe('workspace-write');
        expect(a.codexResuming).not.toContain('--sandbox');
        expect(a.codexResuming.join(' ')).toContain('sandbox_mode="workspace-write"');
      });

      it('Gemini → auto_edit，OpenCode → build，Cursor 去掉 plan', () => {
        expect(valueAfter(a.gemini, '--approval-mode')).toBe('auto_edit');
        expect(valueAfter(a.opencode, '--agent')).toBe('build');
        expect(a.cursor).not.toContain('--mode');
        expect(valueAfter(a.cursor, '--mode')).toBeUndefined();
      });

      it('连自动档也不放开安全审批开关', () => {
        const all = Object.values(a).flat().join(' ');
        for (const forbidden of [
          'bypassPermissions',
          'dangerously-skip-permissions',
          '--allowedTools',
          'danger-full-access',
          '--dangerously-bypass-approvals-and-sandbox',
          'yolo',
          '--auto',
          '--force',
        ]) {
          expect(all).not.toContain(forbidden);
        }
      });
    });
  }

  it('手动与自动的 CLI 参数完全相同：CLI 只有两级，差异靠提示词 + 事后核对', () => {
    // 这条是「诚实边界」的回归锁：谁要是给自动档偷偷换成 yolo，上面会红；
    // 谁要是以为两档参数不同而在 UI 上宣称「系统强制逐次批准」，这里会提醒他。
    // 真正让「手动 = 每步都问你」落地的是 permissionGrantText 那段硬指令。
    expect(argsFor('manual')).toEqual(argsFor('auto'));
  });
});

describe('提示词：档位同样要传到模型，否则参数放开了它也不敢动手', () => {
  const AGENT: ChatAgent = {
    key: 'claude',
    name: 'Claude',
    provider: 'claude',
    model: null,
    duty: '架构评审',
    systemPrompt: '',
    sessionId: null,
  };
  const base = {
    agent: AGENT,
    history: [],
    roundSoFar: [],
    userInput: '把这个函数改一下',
    firstTime: true,
  };

  it('规划档与不传档位逐字相同（旧提示词不变）', () => {
    expect(buildChatPrompt({ ...base, permission: PLAN })).toBe(buildChatPrompt(base));
  });

  it('手动档要求逐次申请并停下来等回复；自动档授权自行判断', () => {
    const manual = buildChatPrompt({ ...base, permission: 'manual' });
    const auto = buildChatPrompt({ ...base, permission: 'auto' });

    expect(manual).toContain('【执行授权 · 手动模式】');
    expect(manual).toContain('**每一次**修改文件');
    expect(manual).toContain('停下来等用户回复');
    expect(manual).toContain('依赖清单与锁文件');

    expect(auto).toContain('【执行授权 · 自动模式】');
    expect(auto).toContain('自行判断并直接执行');
    expect(auto).toContain('构建、测试等本地命令');

    expect(manual).not.toBe(auto);
    for (const p of [manual, auto]) {
      expect(p).not.toContain('不要写文档');
      expect(p).toContain('把这个函数改一下');
      expect(p).toContain('不要读写项目目录之外的文件');
    }
  });

  it('首次发言的交代也分档：手动说「逐次申请」，自动说「直接修改」', () => {
    const manual = buildChatPrompt({ ...base, permission: 'manual' });
    const auto = buildChatPrompt({ ...base, permission: 'auto' });
    expect(manual).toContain('逐次申请后再动手');
    expect(auto).toContain('直接修改文件');
  });

  it('续聊分支也带授权；脏值 / 旧 execute 都不带', () => {
    const resumed = { ...base, firstTime: false, agent: { ...AGENT, sessionId: 'sid-1' } };
    expect(buildChatPrompt({ ...resumed, permission: 'auto' })).toContain('【执行授权');
    expect(buildChatPrompt({ ...resumed, permission: 'bypass' as ChatPermission })).not.toContain(
      '【执行授权',
    );
    expect(buildChatPrompt({ ...resumed, permission: 'execute' as ChatPermission })).not.toContain(
      '【执行授权',
    );
  });
});

describe('通道工厂：档位真的传到 buildArgs（链路中间不能断）', () => {
  const stub = defineAgentChannel({
    provider: 'claude',
    label: 'Stub',
    envVar: 'ZH_STUB_BIN',
    fallbackBin: 'stub',
    buildArgs: (o) => [`perm=${o.permission}`],
    initState: () => ({}),
    consumeLine: () => {},
    readText: () => '',
    read: () => ({ text: '', sessionId: null, costUsd: 0 }),
  });

  it('三档逐一进入 buildArgs；缺省与脏值都归一化为 plan', async () => {
    const calls = vi.mocked(runChild);
    const lastArgs = () => calls.mock.calls.at(-1)?.[0].args ?? [];

    for (const p of ['plan', 'manual', 'auto'] as const) {
      await stub.run({ prompt: 'hi', sessionId: null, permission: p });
      expect(lastArgs()).toContain(`perm=${p}`);
    }
    await stub.run({ prompt: 'hi', sessionId: null });
    expect(lastArgs()).toContain('perm=plan');
    await stub.run({ prompt: 'hi', sessionId: null, permission: 'bypass' as ChatPermission });
    expect(lastArgs()).toContain('perm=plan');
  });
});

describe('说明文案：规划档留空，另两档各有各的授权方式警示', () => {
  const TEXTS: Record<ChatPermission, string> = {
    plan: '',
    manual: '手动模式：每次改文件都先问你。',
    auto: '自动模式：由 Agent 自行决定。',
  };

  it('三档各取各的文案，缺省 / 脏值都回落到不显示', () => {
    for (const p of ['plan', 'manual', 'auto'] as const) {
      expect(pickChatDisclaimer(p, TEXTS)).toBe(TEXTS[p]);
    }
    expect(pickChatDisclaimer(undefined, TEXTS)).toBe('');
    expect(pickChatDisclaimer('execute' as ChatPermission, TEXTS)).toBe('');
  });
});

describe('调度：任何可写档都强制串行，避免多家并发写互相覆盖', () => {
  it('四种组合只有「显式并发 + 规划档」才是并发', () => {
    expect(shouldRunSerial(undefined, undefined)).toBe(false);
    expect(shouldRunSerial(false, PLAN)).toBe(false);
    expect(shouldRunSerial(true, PLAN)).toBe(true);
    for (const p of WRITE_MODES) expect(shouldRunSerial(false, p)).toBe(true);
  });

  it('脏档位不会意外触发串行', () => {
    expect(shouldRunSerial(false, 'bypass' as ChatPermission)).toBe(false);
    expect(shouldRunSerial(undefined, 'auto')).toBe(true);
  });
});

describe('i18n：五语种的两条可写档说明都必须存在且互不相同', () => {
  const localesDir = join(dirname(fileURLToPath(import.meta.url)), '../../../i18n/locales');

  for (const lang of ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko']) {
    it(`${lang} 有 disclaimerManual / Auto 两条说明，旧四档文案已移除`, () => {
      const json = JSON.parse(readFileSync(join(localesDir, `${lang}.json`), 'utf8')) as {
        chat: Record<string, string>;
      };
      const values = ['disclaimerManual', 'disclaimerAuto'].map((k) => json.chat[k]);
      for (const v of values) expect(v?.trim().length).toBeGreaterThan(10);
      expect(new Set(values).size).toBe(2);
      // 规划档不显示说明行；旧四档文案必须清掉，避免界面取到过期口径
      expect(json.chat.disclaimer).toBeUndefined();
      expect(json.chat.disclaimerExecute).toBeUndefined();
      expect(json.chat.disclaimerDocs).toBeUndefined();
      expect(json.chat.disclaimerCode).toBeUndefined();
      expect(json.chat.disclaimerAll).toBeUndefined();
    });
  }
});
