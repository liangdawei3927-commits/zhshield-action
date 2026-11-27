/**
 * 写权限四档：从输入区一路到五家 CLI 的守卫（2026-11-25 晚）。
 *
 * 要防的是最恶劣的一类假功能：界面显示「已允许改代码」，底层却仍跑
 * `--mode plan` / `--agent plan` / `--sandbox read-only`，或者四档只是同一个
 * 按钮换皮。所以逐家断言「默认只读」与「三档写档真放开」两侧，并反向锁住
 * 全放开开关。
 *
 * 全部是参数与纯函数断言，不发真实请求、不需要 Electron 窗口。
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildChatPrompt, type ChatAgent } from '../agent-chat/chat-core';
import {
  DEFAULT_CHAT_PERMISSION,
  canWriteFiles,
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

const DISCUSS: ChatPermission = 'discuss';
const WRITE_MODES: readonly ChatPermission[] = ['docs', 'code', 'all'];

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
  it('默认 discuss；四个字面量原样通过，旧版 execute 一律退回只读', () => {
    expect(DEFAULT_CHAT_PERMISSION).toBe('discuss');
    for (const [input, expected] of [
      [undefined, 'discuss'],
      [null, 'discuss'],
      ['discuss', 'discuss'],
      ['docs', 'docs'],
      ['code', 'code'],
      ['all', 'all'],
      ['execute', 'discuss'],
    ] as const) {
      expect(normalizeChatPermission(input)).toBe(expected);
    }
    // chat-core 的 re-export 必须指向同一份实现
    expect(normalizeViaCore('code')).toBe('code');
    expect(normalizeViaCore('execute')).toBe('discuss');
  });

  it('脏值一律退回只读，绝不因为拼写错误把写权限放出去', () => {
    for (const bad of ['CODE', 'All', 'all ', 'bypassPermissions', 1, {}, ['all']]) {
      expect(normalizeChatPermission(bad)).toBe('discuss');
    }
  });

  it('只有非 discuss 档解除只读；升档要确认、降档不要', () => {
    expect(canWriteFiles('discuss')).toBe(false);
    for (const p of WRITE_MODES) expect(canWriteFiles(p)).toBe(true);
    expect(canWriteFiles('execute' as ChatPermission)).toBe(false);

    expect(needsPermissionConfirm('discuss', 'docs')).toBe(true);
    expect(needsPermissionConfirm('docs', 'code')).toBe(true);
    expect(needsPermissionConfirm('code', 'all')).toBe(true);
    expect(needsPermissionConfirm('all', 'discuss')).toBe(false);
    expect(needsPermissionConfirm('code', 'docs')).toBe(false);
    expect(needsPermissionConfirm('discuss', 'discuss')).toBe(false);
  });
});

describe('discuss（默认）：五家全部只读，旧行为逐字不变', () => {
  const a = argsFor(DISCUSS);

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

  it('不传档位与显式 discuss 结果一致（旧调用方不变）', () => {
    expect(argsFor(undefined)).toEqual(a);
  });
});

describe('docs / code / all：五家真的解除只读（不是 UI 摆设）', () => {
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

      it('连「全允许」也不放开安全审批开关', () => {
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

  it('三档写档的 CLI 参数彼此相同：CLI 只有两级，范围差异靠提示词 + 事后核对', () => {
    // 这条是「诚实边界」的回归锁：谁要是给 all 偷偷换成 yolo，上面会红；
    // 谁要是以为三档参数不同而在 UI 上宣称「系统强制限权」，这里会提醒他。
    expect(argsFor('docs')).toEqual(argsFor('code'));
    expect(argsFor('code')).toEqual(argsFor('all'));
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

  it('discuss 档与不传档位逐字相同（旧提示词不变）', () => {
    expect(buildChatPrompt({ ...base, permission: DISCUSS })).toBe(buildChatPrompt(base));
  });

  it('三档写档各有一段不同授权文案，且不再说「不要写文档」', () => {
    const docs = buildChatPrompt({ ...base, permission: 'docs' });
    const code = buildChatPrompt({ ...base, permission: 'code' });
    const all = buildChatPrompt({ ...base, permission: 'all' });

    expect(docs).toContain('【执行授权 · 仅文档】');
    expect(docs).toContain('严格不要修改源码');
    expect(code).toContain('【执行授权 · 文档与代码】');
    expect(code).toContain('依赖清单与锁文件');
    expect(all).toContain('【执行授权 · 全允许】');
    expect(all).toContain('构建、测试等本地命令');

    expect(new Set([docs, code, all]).size).toBe(3);
    for (const p of [docs, code, all]) {
      expect(p).not.toContain('不要写文档');
      expect(p).toContain('把这个函数改一下');
      expect(p).toContain('不要读写项目目录之外的文件');
    }
  });

  it('续聊分支也带授权；脏值 / 旧 execute 都不带', () => {
    const resumed = { ...base, firstTime: false, agent: { ...AGENT, sessionId: 'sid-1' } };
    expect(buildChatPrompt({ ...resumed, permission: 'code' })).toContain('【执行授权');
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

  it('四档逐一进入 buildArgs；缺省与脏值都归一化为 discuss', async () => {
    const calls = vi.mocked(runChild);
    const lastArgs = () => calls.mock.calls.at(-1)?.[0].args ?? [];

    for (const p of ['discuss', 'docs', 'code', 'all'] as const) {
      await stub.run({ prompt: 'hi', sessionId: null, permission: p });
      expect(lastArgs()).toContain(`perm=${p}`);
    }
    await stub.run({ prompt: 'hi', sessionId: null });
    expect(lastArgs()).toContain('perm=discuss');
    await stub.run({ prompt: 'hi', sessionId: null, permission: 'bypass' as ChatPermission });
    expect(lastArgs()).toContain('perm=discuss');
  });
});

describe('说明文案：默认只讨论档留空，写档各有各的范围警示', () => {
  const TEXTS: Record<ChatPermission, string> = {
    discuss: '',
    docs: '已允许改文档：仅文档文件。',
    code: '已允许改代码：文档与源码。',
    all: '已全允许：项目内任意文件。',
  };

  it('四档各取各的文案，缺省 / 脏值都回落到不显示', () => {
    for (const p of ['discuss', 'docs', 'code', 'all'] as const) {
      expect(pickChatDisclaimer(p, TEXTS)).toBe(TEXTS[p]);
    }
    expect(pickChatDisclaimer(undefined, TEXTS)).toBe('');
    expect(pickChatDisclaimer('execute' as ChatPermission, TEXTS)).toBe('');
  });
});

describe('调度：任何写档都强制串行，避免多家并发写互相覆盖', () => {
  it('四种组合只有「显式并发 + discuss」才是并发', () => {
    expect(shouldRunSerial(undefined, undefined)).toBe(false);
    expect(shouldRunSerial(false, DISCUSS)).toBe(false);
    expect(shouldRunSerial(true, DISCUSS)).toBe(true);
    for (const p of WRITE_MODES) expect(shouldRunSerial(false, p)).toBe(true);
  });

  it('脏档位不会意外触发串行', () => {
    expect(shouldRunSerial(false, 'bypass' as ChatPermission)).toBe(false);
    expect(shouldRunSerial(undefined, 'all')).toBe(true);
  });
});

describe('i18n：五语种的四档说明都必须存在且互不相同', () => {
  const localesDir = join(dirname(fileURLToPath(import.meta.url)), '../../../i18n/locales');

  for (const lang of ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko']) {
    it(`${lang} 有 disclaimerDocs / Code / All 三条写档文案，旧默认档文案已移除`, () => {
      const json = JSON.parse(readFileSync(join(localesDir, `${lang}.json`), 'utf8')) as {
        chat: Record<string, string>;
      };
      const values = ['disclaimerDocs', 'disclaimerCode', 'disclaimerAll'].map((k) => json.chat[k]);
      for (const v of values) expect(v?.trim().length).toBeGreaterThan(10);
      expect(new Set(values).size).toBe(3);
      // 只讨论档不再显示说明行；旧两档文案也必须清掉，避免界面取到过期口径
      expect(json.chat.disclaimer).toBeUndefined();
      expect(json.chat.disclaimerExecute).toBeUndefined();
    });
  }
});
