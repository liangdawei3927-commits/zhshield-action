/**
 * 自带适配器的启动方式（`instruct-agent.ts`），2026-12-04。
 *
 * ## 守的是两条会「静默失效」的纪律
 *
 * 1. **必须带 `ELECTRON_RUN_AS_NODE=1`**。
 *    适配器用 `process.execPath` 起，而打包后的它是 Electron 二进制。
 *    Electron 拿到 .mjs 参数会把它当「要跑的应用」：脚本确实执行、stdout 也确实
 *    打出了版本号，但**主进程不退出**（实测：6 秒后仍活着）。后果是每个成员
 *    每轮发言都挂到超时 —— 探测 90s 判「未探准」，发言 180s 判「响应超时」。
 *
 *    这类失效最难查：日志里输出是对的，只是 `close` 事件永远不来。
 *
 * 2. **探测必须真跑适配器**，不能探 `process.execPath --version`。
 *    后者只回 Electron 的版本号：适配器被删掉也照样退出 0，成员一直是绿的，
 *    直到用户发第一句话才发现它不说话。
 *
 * 两处都被换成受控的假 `runChild` 来断言「交给子进程的是什么」，
 * 而不是断言「文件在不在」—— 存亡判定交给 spawn，那里才有真实的执行上下文。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ bin: string; args: string[]; env?: Record<string, string> }>,
  /** 下一次 runChild 返回什么：用来分别模拟成功 / 退出码非 0 / 超时 */
  reply: { code: 0 as number | null, stdout: '', stderr: '', timedOut: false },
}));

vi.mock('../../electron/agent-spawn', () => ({
  runChild: async (opts: { bin: string; args: string[]; env?: Record<string, string> }) => {
    hoisted.calls.push({ bin: opts.bin, args: opts.args, env: opts.env });
    return { ...hoisted.reply, spawnError: undefined };
  },
}));

import {
  instructAgentEnv,
  instructProfileEnv,
  probeInstructAgent,
  resolveInstructAgentPath,
} from '../../electron/agent-channels/instruct-agent';

const ORIGINAL = { ...process.env };

beforeEach(() => {
  hoisted.calls.length = 0;
  hoisted.reply = { code: 0, stdout: 'Gemini · zh-instruct-agent 1.0.0\n', stderr: '', timedOut: false };
});

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe('resolveInstructAgentPath：两种运行态都能推到适配器', () => {
  it('开发态：__dirname 是 dist-electron，适配器由构建拷到同目录', () => {
    // 这条用例原先写的是「__dirname 是 electron/agent-channels」—— 那是错的假设，
    // 运行态的 `__dirname` 是 `dist-electron`（五个入口共用它，`main.js` 也 require
    // 那里的 `main2.js`）。源码树里的 `glm-agent.mjs` 不会被 tsc / rollup 搬过去，
    // 于是 2026-12-04 的 GLM / Gemini 每次都 `MODULE_NOT_FOUND`，直到用户发出
    // 第一句话才暴露成「所有参与者均未返回结果」。
    //
    // 现在由 `vite.config.ts` 的 `copy-instruct-agent` 在构建期把脚本拷到
    // `dist-electron/glm-agent.mjs`，这里断言的正是那个落点。
    const p = resolveInstructAgentPath('/repo/packages/desktop/dist-electron', 'ZH_X_PATH');
    expect(p).toBe('/repo/packages/desktop/dist-electron/glm-agent.mjs');
  });

  it('打包态：app.asar 之后整段被换到 Contents/Resources', () => {
    const p = resolveInstructAgentPath(
      '/Applications/智汇码盾.app/Contents/Resources/app.asar/dist-electron/agent-channels',
      'ZH_X_PATH',
    );
    // extraResources 把适配器放到 Contents/Resources/glm-agent.mjs
    expect(p).toBe('/Applications/智汇码盾.app/Contents/Resources/glm-agent.mjs');
    // 不能落在 asar 内部：那会得到「文件存在但子进程无法执行」的路径
    expect(p.includes('app.asar/')).toBe(false);
  });

  it('覆盖变量可整体替换（非标准安装布局或临时排查）', () => {
    process.env.ZH_X_PATH = '/custom/agent.mjs';
    expect(resolveInstructAgentPath('/whatever', 'ZH_X_PATH')).toBe('/custom/agent.mjs');
  });

  it('覆盖变量为空白时不生效（脏值不制造假路径）', () => {
    process.env.ZH_X_PATH = '   ';
    expect(resolveInstructAgentPath('/a/b', 'ZH_X_PATH')).toBe('/a/b/glm-agent.mjs');
  });
});

describe('instructAgentEnv：Electron 必须退化成 Node', () => {
  it('带 ELECTRON_RUN_AS_NODE=1', () => {
    // 缺这一条 ⇒ 进程跑完不退出 ⇒ 每轮发言挂到超时（见文件头）
    expect(instructAgentEnv()).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });
});

describe('instructProfileEnv：端点缺省值跟着应用走，不再住在壳里', () => {
  it('gemini 档给出免 VPN 的本地代理缺省值', () => {
    const env = instructProfileEnv('gemini');
    expect(env.ZH_INSTRUCT_PROFILE).toBe('gemini');
    expect(env.GEMINI_PROXY_BASE_URL).toBe('http://127.0.0.1:9182/v1');
    expect(env.GEMINI_PROXY_MODEL).toBe('gemini-4-carbon');
  });

  it('glm 档不碰 gemini 的变量（两档互不串味）', () => {
    const env = instructProfileEnv('glm');
    expect(env.ZH_INSTRUCT_PROFILE).toBe('glm');
    expect(env.GEMINI_PROXY_BASE_URL).toBeUndefined();
  });

  it('用户显式设了环境变量就一律以用户为准', () => {
    process.env.GEMINI_PROXY_MODEL = 'gemini-custom';
    expect(instructProfileEnv('gemini').GEMINI_PROXY_MODEL).toBeUndefined();
  });
});

describe('probeInstructAgent：真跑一次适配器，而不是探 Electron', () => {
  it('交给子进程的是「Electron + 适配器路径 + --version」，且带 RUN_AS_NODE', async () => {
    await probeInstructAgent('/x/glm-agent.mjs', 'Gemini');

    const call = hoisted.calls.at(-1)!;
    expect(call.bin).toBe(process.execPath);
    expect(call.args).toEqual(['/x/glm-agent.mjs', '--version']);
    // 这条 env 是「进程跑完会不会退出」的唯一开关
    expect(call.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });

  it('成功时把版本行作为 detail（界面悬停能看到）', async () => {
    const probe = await probeInstructAgent('/x/glm-agent.mjs', 'Gemini');
    expect(probe.available).toBe(true);
    expect(probe.detail).toContain('zh-instruct-agent');
  });

  it('适配器缺失（node 退出码非 0）时判不可用，并带上 node 的原话', async () => {
    hoisted.reply = {
      code: 1,
      stdout: '',
      stderr: "Error: Cannot find module '/x/gone.mjs'\n    at Module._resolveFilename",
      timedOut: false,
    };
    const probe = await probeInstructAgent('/x/gone.mjs', 'Gemini');

    expect(probe.available).toBe(false);
    // 少了这句，用户只会看到「未装」，然后去重装一个装好的 CLI
    expect(probe.error).toContain('Cannot find module');
    expect(probe.error).toContain('/x/gone.mjs');
  });

  it('超时判「没测准」（indeterminate），不下「未装」的结论', async () => {
    hoisted.reply = { code: null, stdout: '', stderr: '', timedOut: true };
    const probe = await probeInstructAgent('/x/glm-agent.mjs', 'Gemini');

    expect(probe.available).toBe(false);
    expect(probe.indeterminate).toBe(true);
  });
});
