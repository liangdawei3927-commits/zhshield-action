/**
 * Gemini 代理档改为「应用内起适配器」（2026-12-04）。
 *
 * ## 故障复盘
 *
 * 原先 Gemini 默认走 PATH 里的 `gemini-proxy` 壳。那个壳是一个手写脚本，
 * 把适配器路径硬编码成仓库外层的绝对路径。适配器随包迁进仓库之后，壳指向的
 * `tools/zh-glm-agent/zh-glm-agent.mjs` 已不存在 —— 于是每次探测都是
 *
 * ```text
 * 进程起来了 → MODULE_NOT_FOUND → 退出码 1 → available: false → 界面写「未装」
 * ```
 *
 * 用户会因此去重装一个本来就装好的 CLI。
 *
 * 现在默认与 GLM 走同一条路：应用自己定位适配器、用自带的 node 起，完全不经
 * PATH。这个文件锁的是那套判据的四条支点：起什么、带什么参数、带什么环境、
 * 怎么探测。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ bin: string; args: string[]; env?: Record<string, string> }>,
  /** 下一次探测返回什么 */
  reply: { code: 0 as number | null, stdout: '', stderr: '', timedOut: false },
}));

vi.mock('../../electron/agent-spawn', () => ({
  runChild: async (opts: { bin: string; args: string[]; env?: Record<string, string> }) => {
    hoisted.calls.push({ bin: opts.bin, args: opts.args, env: opts.env });
    return { ...hoisted.reply, spawnError: undefined };
  },
}));

import {
  geminiAgentPath,
  geminiChannel,
  geminiRunEnv,
  resolveGeminiBin,
} from '../../electron/agent-channels/gemini';

const ORIGINAL = { ...process.env };

beforeEach(() => {
  hoisted.calls.length = 0;
  hoisted.reply = { code: 0, stdout: 'Gemini · zh-instruct-agent 1.0.0\n', stderr: '', timedOut: false };
  delete process.env.ZH_GEMINI_BIN;
  delete process.env.ZH_GEMINI_USE_PROXY;
  delete process.env.ZH_GEMINI_AGENT_PATH;
  delete process.env.GEMINI_PROXY_MODEL;
});

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe('Gemini 代理档：可执行文件不再来自 PATH', () => {
  it('默认用应用自带的 node，而不是 `gemini-proxy` 这个壳', () => {
    // 这条就是本次修复：壳会随仓库移动而失效，而 process.execPath 永远在
    expect(resolveGeminiBin()).toBe(process.execPath);
  });

  it('ZH_GEMINI_USE_PROXY=0 时切回原版官方 CLI', () => {
    process.env.ZH_GEMINI_USE_PROXY = '0';
    expect(resolveGeminiBin()).toBe('gemini');
  });

  it('ZH_GEMINI_BIN 覆盖优先级最高（要能指壳、指包装脚本、指将来的官方代理 CLI）', () => {
    process.env.ZH_GEMINI_BIN = '/opt/x/gemini-wrapper';
    expect(resolveGeminiBin()).toBe('/opt/x/gemini-wrapper');
  });
});

describe('Gemini 代理档：参数', () => {
  const runOpts = { prompt: '你好', sessionId: null, cwd: '/tmp' } as const;

  it('脚本路径必须排在首位，否则 Electron 会把 -p 当成自己的参数', async () => {
    await geminiChannel.run({ ...runOpts });
    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe(process.execPath);
    expect(call.args[0]).toBe(geminiAgentPath());
    expect(call.args[0]).toContain('glm-agent.mjs');
    expect(call.args[call.args.indexOf('-p') + 1]).toBe('你好');
  });

  it('原版 CLI 档不前置任何脚本路径（契约参数原样）', async () => {
    process.env.ZH_GEMINI_USE_PROXY = '0';
    await geminiChannel.run({ ...runOpts });
    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe('gemini');
    expect(call.args[0]).toBe('-p');
    expect(call.args.some((a) => a.includes('glm-agent.mjs'))).toBe(false);
  });

  it('用户覆盖成自己的 CLI 时也不前置脚本（覆盖 = 换掉整条命令）', async () => {
    process.env.ZH_GEMINI_BIN = '/opt/x/wrapper';
    await geminiChannel.run({ ...runOpts });
    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe('/opt/x/wrapper');
    expect(call.args.some((a) => a.includes('glm-agent.mjs'))).toBe(false);
  });
});

describe('Gemini 代理档：环境变量', () => {
  it('必须带 ELECTRON_RUN_AS_NODE，否则进程跑完不退出', async () => {
    await geminiChannel.run({ prompt: 'hi', sessionId: null });
    expect(hoisted.calls.at(-1)!.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1' });
  });

  it('端点/模型缺省值由应用给出（原先住在那个壳里，壳一坏整档不可用）', () => {
    const env = geminiRunEnv();
    expect(env.ZH_INSTRUCT_PROFILE).toBe('gemini');
    expect(env.GEMINI_PROXY_BASE_URL).toBe('http://127.0.0.1:9182/v1');
    expect(env.GEMINI_PROXY_MODEL).toBe('gemini-4-carbon');
  });

  it('信任工作区开关始终保留（官方 CLI 缺它会 Fatal 并把 plan 降级）', () => {
    expect(geminiRunEnv().GEMINI_CLI_TRUST_WORKSPACE).toBe('true');
  });

  it('原版 CLI 档不带 RUN_AS_NODE（它不是 Electron 应用）', () => {
    process.env.ZH_GEMINI_USE_PROXY = '0';
    const env = geminiRunEnv();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.GEMINI_CLI_TRUST_WORKSPACE).toBe('true');
  });

  it('用户显式设的端点变量不被覆盖', () => {
    process.env.GEMINI_PROXY_MODEL = 'my-model';
    expect(geminiRunEnv().GEMINI_PROXY_MODEL).toBeUndefined();
  });
});

describe('Gemini 代理档：探测', () => {
  it('真跑一次适配器（探 Electron 的 --version 探不出适配器缺失）', async () => {
    await geminiChannel.probe();
    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe(process.execPath);
    expect(call.args[1]).toBe('--version');
    expect(call.args[0]).toContain('glm-agent.mjs');
    expect(call.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });

  it('适配器缺失时判不可用，并把 node 的原话带出来（不再谎报「未装」）', async () => {
    hoisted.reply = {
      code: 1,
      stdout: '',
      stderr: "Error: Cannot find module '/x/gone.mjs'",
      timedOut: false,
    };
    const probe = await geminiChannel.probe();
    expect(probe.available).toBe(false);
    expect(probe.error).toContain('Cannot find module');
  });

  it('原版 CLI 档走通用的 --version 口径', async () => {
    process.env.ZH_GEMINI_USE_PROXY = '0';
    hoisted.reply = { code: 0, stdout: '0.71.1\n', stderr: '', timedOut: false };
    const probe = await geminiChannel.probe();
    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe('gemini');
    expect(call.args).toEqual(['--version']);
    expect(probe.available).toBe(true);
    expect(probe.detail).toBe('0.71.1');
  });
});

describe('Gemini 代理档：指纹覆盖适配器脚本', () => {
  it('代理档算两个文件（Electron + 适配器），否则补回适配器后界面不自愈', async () => {
    const targets = await geminiChannel.binTargets?.();
    expect(targets?.[0]).toBe(process.execPath);
    expect(targets?.[1]).toContain('glm-agent.mjs');
  });

  it('原版 CLI 档只算它自己', async () => {
    process.env.ZH_GEMINI_USE_PROXY = '0';
    expect(await geminiChannel.binTargets?.()).toEqual(['gemini']);
  });
});
