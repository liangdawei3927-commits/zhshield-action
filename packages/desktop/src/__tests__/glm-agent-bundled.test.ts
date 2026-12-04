/**
 * GLM 通道自带适配器的定位与启动（2026-12-04）。
 *
 * ## 锁的是什么
 *
 * `glm.ts` 原先假设 PATH 里有一个 `glm` 壳，而那个壳把适配器路径硬编码成某台
 * 机器的绝对路径。换机器、或用户装的是打包版，GLM 成员就**静默变灰**——探测
 * 跑不出一句可用的 `--version`，错误还指向一个用户根本不认识的路径。
 *
 * 这类失效最难查：它不崩溃、不报错，只是那个成员从此不说话。
 *
 * ## 为什么断言的是 `run()` 而不是 `buildArgs`
 *
 * `buildArgs` 不是 `AgentChannel` 的公开面（只存在于工厂内部那个 spec 里）。
 * 对着内部函数测，测的是「我这么写」而不是「子进程真收到什么」——两者一旦
 * 分叉（工厂改了拼装顺序、加了前置参数），测试照样绿。所以这里拦 `runChild`，
 * 断言真正交给子进程的 `bin` 与 `args`。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ bin: string; args: string[]; env?: Record<string, string> }>,
}));

vi.mock('../../electron/agent-spawn', () => ({
  runChild: async (opts: { bin: string; args: string[]; env?: Record<string, string> }) => {
    hoisted.calls.push({ bin: opts.bin, args: opts.args, env: opts.env });
    // 一行 init + 一行 result：够工厂读出「说完了、没报错」
    return {
      code: 0,
      stdout:
        '{"type":"init","session_id":"s-1","model":"glm-4.6"}\n' +
        '{"type":"result","status":"success","session_id":"s-1","stats":{"output_tokens":5}}\n',
      stderr: '',
      timedOut: false,
    };
  },
}));

import { glmChannel, resolveGlmAgentPath, resolveGlmBin } from '../../electron/agent-channels/glm';

const ORIGINAL = { ...process.env };

beforeEach(() => {
  hoisted.calls.length = 0;
  delete process.env.ZH_GLM_BIN;
  delete process.env.ZH_GLM_AGENT_PATH;
});

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe('resolveGlmAgentPath：两种运行态都能推到适配器', () => {
  it('开发态：__dirname 是 electron/agent-channels，适配器就在同目录', () => {
    const p = resolveGlmAgentPath('/repo/packages/desktop/electron/agent-channels');
    expect(p).toBe('/repo/packages/desktop/electron/agent-channels/glm-agent.mjs');
  });

  it('打包态：app.asar 之后整段被换到 Contents/Resources', () => {
    const p = resolveGlmAgentPath(
      '/Applications/智汇码盾.app/Contents/Resources/app.asar/dist-electron/agent-channels',
    );
    // extraResources 把适配器放到 Contents/Resources/glm-agent.mjs
    expect(p).toBe('/Applications/智汇码盾.app/Contents/Resources/glm-agent.mjs');
  });

  it('打包态不能落到 asar 内部：那会得到「文件存在但子进程无法执行」的路径', () => {
    // 这正是 MCP server 路径解析里记录过的坑
    const p = resolveGlmAgentPath('/x/Contents/Resources/app.asar/dist-electron/agent-channels');
    expect(p.includes('app.asar/')).toBe(false);
  });

  it('ZH_GLM_AGENT_PATH 可整体覆盖（非标准安装布局或排查用）', () => {
    process.env.ZH_GLM_AGENT_PATH = '/custom/agent.mjs';
    expect(resolveGlmAgentPath('/whatever')).toBe('/custom/agent.mjs');
  });
});

describe('resolveGlmBin：不再依赖 PATH 里的 glm 壳', () => {
  it('默认用 Electron 自带的 node', () => {
    // 用 process.execPath 而不是 'node'：打包后的机器上未必有可用的 node，
    // 而 Electron 自己一定在
    expect(resolveGlmBin()).toBe(process.execPath);
  });

  it('ZH_GLM_BIN 覆盖时以它为准（例如指向将来官方的智谱 CLI）', () => {
    process.env.ZH_GLM_BIN = '/opt/glm/bin/glm';
    expect(resolveGlmBin()).toBe('/opt/glm/bin/glm');
  });

  it('空白覆盖值不生效，回落自带适配器（脏值不制造假命令）', () => {
    process.env.ZH_GLM_BIN = '   ';
    expect(resolveGlmBin()).toBe(process.execPath);
  });
});

describe('真正交给子进程的命令（拦 runChild 断言）', () => {
  const runOpts = { prompt: '你好', sessionId: null, cwd: '/tmp' } as const;

  it('自带模式：bin 是 Electron，首个参数是适配器绝对路径', async () => {
    await glmChannel.run({ ...runOpts });

    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe(process.execPath);
    expect(call.args[0]).toContain('glm-agent.mjs');
    // 契约参数必须原样在（适配器按 gemini 那套解析）
    expect(call.args).toContain('-p');
    expect(call.args[call.args.indexOf('-p') + 1]).toBe('你好');
  });

  it('自带模式必须带 ELECTRON_RUN_AS_NODE：缺了进程跑完不退出，每轮发言挂到超时', async () => {
    // 实测（2026-12-04）：Electron 拿到 .mjs 会当「要跑的应用」，版本号照打，
    // 但主进程停在事件循环里。stdout 看起来完全正常，只有 close 事件永远不来。
    await glmChannel.run({ ...runOpts });
    expect(hoisted.calls.at(-1)!.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1' });
  });

  it('覆盖模式：bin 是用户给的 CLI，且不前置脚本路径', async () => {
    process.env.ZH_GLM_BIN = '/opt/glm/bin/glm';
    await glmChannel.run({ ...runOpts });

    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe('/opt/glm/bin/glm');
    // 被覆盖的那个 CLI 不认 glm-agent.mjs 这个参数
    expect(call.args.some((a) => a.includes('glm-agent.mjs'))).toBe(false);
    expect(call.args).toContain('-p');
  });

  it('两种模式的契约参数完全一致（差异只在是否前置脚本）', async () => {
    // 固定 sessionId：首轮会各自生成 uuid，不固定的话两次运行必然不同，
    // 比出来的差异是测试自己造的，不是实现差异
    const fixed = { ...runOpts, sessionId: 'sess-fixed' };

    await glmChannel.run({ ...fixed });
    const bundled = hoisted.calls.at(-1)!.args;

    process.env.ZH_GLM_BIN = '/opt/glm/bin/glm';
    await glmChannel.run({ ...fixed });
    const overridden = hoisted.calls.at(-1)!.args;

    // 去掉前置的脚本路径后应逐字相等：否则「换实现」会静默改变通道语义
    expect(bundled.slice(1)).toEqual(overridden);
  });
});

describe('binTargets：指纹要覆盖实际被起的每一个文件', () => {
  it('默认指向 Electron + 适配器脚本（两者缺一都不算「装好了」）', async () => {
    // 为什么不能只算 Electron：适配器缺失时结论是「不可用」，而明确的结论
    // 不随 TTL 失效（见 registry.ts）。只算 Electron 的话，用户补回适配器
    // 之后界面永远停在红灯 —— 只能重启应用。把脚本也算进指纹才能自愈。
    const targets = await glmChannel.binTargets?.();
    expect(targets?.[0]).toBe(process.execPath);
    expect(targets?.[1]).toContain('glm-agent.mjs');
  });

  it('覆盖时只指向用户给的 CLI（那时适配器根本不参与）', async () => {
    process.env.ZH_GLM_BIN = '/opt/glm/bin/glm';
    expect(await glmChannel.binTargets?.()).toEqual(['/opt/glm/bin/glm']);
  });
});
