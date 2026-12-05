/**
 * Cursor 网关档的切换与启动参数（2026-12-05）。
 *
 * ## 锁的三件事
 *
 * 1. **默认仍是官方 CLI**：`ZH_CURSOR_MODE` 只认 `proxy`，空值 / 脏值不得生效。
 * 2. **切档发生在调用时**：`agent-env.sh` 在 `whenReady` 才注入，模块加载时
 *    读环境变量会永远停在 CLI 档（这是本功能的头号易错点）。
 * 3. **网关档真的起适配器**：`bin` 是 Electron、首个参数是适配器路径、
 *    必须带 `ELECTRON_RUN_AS_NODE` 与 9182 的缺省值。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ bin: string; args: string[]; env?: Record<string, string> }>,
}));

vi.mock('../../electron/agent-spawn', () => ({
  runChild: async (opts: { bin: string; args: string[]; env?: Record<string, string> }) => {
    hoisted.calls.push({ bin: opts.bin, args: opts.args, env: opts.env });
    return {
      code: 0,
      stdout:
        '{"type":"init","session_id":"s-1","model":"grok-4.7"}\n' +
        '{"type":"result","status":"success","session_id":"s-1","stats":{"output_tokens":3}}\n',
      stderr: '',
      timedOut: false,
    };
  },
}));

import { cursorChannel, isCursorGatewayMode } from '../../electron/agent-channels/cursor';

const ORIGINAL = { ...process.env };

beforeEach(() => {
  hoisted.calls.length = 0;
  delete process.env.ZH_CURSOR_MODE;
  delete process.env.ZH_CURSOR_GATEWAY_BIN;
  delete process.env.ZH_CURSOR_GATEWAY_AGENT_PATH;
  delete process.env.CURSOR_PROXY_BASE_URL;
  delete process.env.CURSOR_PROXY_API_KEY;
  delete process.env.CURSOR_PROXY_MODEL;
});

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe('isCursorGatewayMode：只认显式 proxy', () => {
  it('默认不是网关档', () => {
    expect(isCursorGatewayMode()).toBe(false);
  });

  it('空值 / 拼错 / 其它值都按官方 CLI', () => {
    process.env.ZH_CURSOR_MODE = '  ';
    expect(isCursorGatewayMode()).toBe(false);
    process.env.ZH_CURSOR_MODE = 'porxy';
    expect(isCursorGatewayMode()).toBe(false);
  });

  it('proxy（大小写与空白不敏感）才切档', () => {
    process.env.ZH_CURSOR_MODE = ' Proxy ';
    expect(isCursorGatewayMode()).toBe(true);
  });
});

describe('网关档真正交给子进程的命令', () => {
  const runOpts = { prompt: '你好', sessionId: null, cwd: '/tmp' } as const;

  it('起 Electron + 适配器，env 带档位与 9182 缺省值', async () => {
    process.env.ZH_CURSOR_MODE = 'proxy';
    await cursorChannel.run({ ...runOpts });

    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe(process.execPath);
    expect(call.args[0]).toContain('glm-agent.mjs');
    expect(call.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: '1',
      ZH_INSTRUCT_PROFILE: 'cursor',
      CURSOR_PROXY_BASE_URL: 'http://127.0.0.1:9182/v1',
      CURSOR_PROXY_API_KEY: 'sk-local-placeholder',
      CURSOR_PROXY_MODEL: 'grok-4.7',
    });
  });

  it('缺省值在**发言时**求值：用户显式设置优先', async () => {
    process.env.ZH_CURSOR_MODE = 'proxy';
    process.env.CURSOR_PROXY_MODEL = 'composer-2.5';
    await cursorChannel.run({ ...runOpts });
    // 子进程环境 = 继承的 process.env + 本次追加；用户值来自前者（追加里不重复写）
    const effective = { ...process.env, ...hoisted.calls.at(-1)!.env };
    expect(effective.CURSOR_PROXY_MODEL).toBe('composer-2.5');
  });

  it('探测也走适配器（不是 Electron 的版本号）', async () => {
    process.env.ZH_CURSOR_MODE = 'proxy';
    const probe = await cursorChannel.probe();
    expect(probe.available).toBe(true);
    const call = hoisted.calls.at(-1)!;
    expect(call.args).toEqual([expect.stringContaining('glm-agent.mjs'), '--version']);
  });
});
