/**
 * 随包发布的适配器（`glm-agent.mjs`）的定位、环境与探测。
 *
 * ## 为什么要单独成文件
 *
 * 这份适配器一份实现跑两个成员（GLM 与 Gemini 的代理档），按
 * `ZH_INSTRUCT_PROFILE` 选身份。原先它归 `glm.ts` 独有，Gemini 那边则要求
 * PATH 里有一个手写的 `gemini-proxy` 壳 —— 两个成员事实上共用同一个脚本，
 * 却只有一家知道它在哪。
 *
 * 后果在 2026-12-04 真发生了一次：适配器随包迁进仓库时，`glm` 壳跟着改了，
 * `gemini-proxy` 壳的绝对路径留在了已删除的 `tools/zh-glm-agent/` 上。于是
 * Gemini 每次探测都是「进程起来了 → MODULE_NOT_FOUND → 退出码 1」，界面上
 * 显示「未装」—— 用户会去重装一个本来就装好的 CLI。
 *
 * ## 关键的一条：必须带 `ELECTRON_RUN_AS_NODE=1`
 *
 * 适配器用 `process.execPath` 起，而打包后的 `process.execPath` 是 **Electron 二进制**。
 * Electron 拿到一个 .mjs 参数会把它当「要跑的应用」：脚本确实执行、stdout 也确实
 * 打出了版本号，但**主进程不退出**（它在等窗口事件循环）。实测（2026-12-04）：
 *
 * | 方式 | 输出 | 6 秒后进程 |
 * |---|---|---|
 * | `Electron agent.mjs --version` | 有 | 仍活着 |
 * | `ELECTRON_RUN_AS_NODE=1 Electron agent.mjs --version` | 有 | 已退出（退出码 0） |
 *
 * 前者的后果是**每个成员每次发言都会挂到超时**：探测挂到 90s（判成「未探准」），
 * 发言挂到 180s（判成「响应超时」）。而 stdio 里早有正确的输出，只是 `close`
 * 事件永远不来 —— 这类「有输出但永不结束」的失效最难查，因为日志看起来是好的。
 */
import { runChild } from '../agent-spawn';
import { describeProbeFailure, PROBE_TIMEOUT_MS } from './types';
import type { ChannelProbe } from './types';

/** 适配器支持的档位（与 `glm-agent.mjs` 里的 `PROFILES` 键一一对应） */
export type InstructProfile = 'glm' | 'gemini' | 'cursor';

/**
 * 适配器脚本的绝对路径。
 *
 * 与 `resolveMcpServerPath` 同一套范式：纯字符串推导、**不读盘**。
 * 「先 existsSync 再决定路径」看起来更稳，实际有两个问题：主进程禁止同步 IO
 * （`no-fs-sync` 门禁），而且判存亡会把「这台机器有没有这个文件」变成一次
 * 文件系统探测 —— 探测结论该由 spawn 失败来给，那里才有真实的可执行上下文。
 *
 * 打包后 `__dirname` 指向 `app.asar/dist-electron/agent-channels`，而
 * `extraResources` 把适配器解到 `Contents/Resources/glm-agent.mjs`。
 * `from` 在 electron-builder 里相对 `packages/desktop/`，`to` 相对
 * `Contents/Resources/`，所以两种运行态的落点不同，必须显式分支：
 *
 * | 形态 | 适配器位置 |
 * |---|---|
 * | `pnpm dev` / 单测 | `electron/agent-channels/glm-agent.mjs` |
 * | 打包 | `Contents/Resources/glm-agent.mjs` |
 *
 * @param overrideEnv 覆盖用的环境变量名（两家各有一个，便于临时换脚本排查）
 */
export function resolveInstructAgentPath(dirname: string, overrideEnv: string): string {
  const override = process.env[overrideEnv]?.trim();
  if (override) return override;

  if (dirname.includes('app.asar')) {
    // .../ app.asar / dist-electron / agent-channels → .../ Resources / glm-agent.mjs
    const resources = dirname.replace(/app\.asar.*$/, '');
    return `${resources}glm-agent.mjs`;
  }
  return `${dirname}/glm-agent.mjs`;
}

/**
 * 起适配器时必需的环境（见文件头那张表）。
 *
 * 只加这一个变量：它是「Electron 退化成 Node」的开关，缺了就直接挂到超时。
 * 别把 `GEMINI_CLI_TRUST_WORKSPACE` 之类的别名塞进来 —— 适配器不是官方 CLI，
 * 它不认那些变量，混在一起会让「谁需要什么」变得说不清。
 */
export function instructAgentEnv(): Record<string, string> {
  return { ELECTRON_RUN_AS_NODE: '1' };
}

/**
 * 各档位的端点/模型缺省值，写成环境变量交给适配器。
 *
 * ## 为什么这份缺省值要住在应用里，而不是那个壳里
 *
 * 壳（`~/.local/bin/gemini-proxy`）原先既负责「设默认端点」又负责「找到脚本」。
 * 前者是**成员语义**（Gemini 这一档默认免 VPN 走本地代理），后者是**机器布局**。
 * 合在壳里意味着：用户换台机器、或壳被误删，Gemini 就不只是没有默认值，
 * 而是根本起不来 —— 2026-12-04 的故障正是后者。
 *
 * 现在默认值跟着应用走，壳只剩「终端里手动跑一次」这一件事，
 * 由 `scripts/install-agent-shims.mjs` 从仓库模板生成。
 *
 * 用户显式设了环境变量时一律以用户为准（不覆盖）。
 */
export function instructProfileEnv(profile: InstructProfile): Record<string, string> {
  const out: Record<string, string> = { ZH_INSTRUCT_PROFILE: profile };
  const put = (key: string, value: string): void => {
    if (!process.env[key]?.trim()) out[key] = value;
  };
  if (profile === 'gemini') {
    // 默认走本地代理（9182），免 VPN —— 与 `glm-agent.mjs` 里 PROFILES.gemini 同值。
    // 这里再写一遍是有意的：适配器那份是「没有环境变量时的兜底」，这份是
    // 「应用替用户选的默认」，两者一致但职责不同，合并会让任一侧改值时静默漂移。
    put('GEMINI_PROXY_BASE_URL', 'http://127.0.0.1:9182/v1');
    put('GEMINI_PROXY_API_KEY', 'sk-local-placeholder');
    put('GEMINI_PROXY_MODEL', 'gemini-4-carbon');
  }
  if (profile === 'cursor') {
    // Cursor 的网关档只在 `ZH_CURSOR_MODE=proxy` 时启用（见 cursor-gateway.ts）。
    // 本机 9182 网关上有 Cursor 自家的模型（grok-4.7 / composer-2.5），
    // 官方 CLI 因账户余额不可用时，这条仍能发言。
    put('CURSOR_PROXY_BASE_URL', 'http://127.0.0.1:9182/v1');
    put('CURSOR_PROXY_API_KEY', 'sk-local-placeholder');
    put('CURSOR_PROXY_MODEL', 'grok-4.7');
  }
  return out;
}

/**
 * 两份 spec 钩子的共用部分（两家共用同一个适配器脚本，本该只有一份）。
 *
 * ## 为什么必须收进这里
 *
 * `gemini.ts` 与 `glm.ts` 各自写过一遍「怎么起适配器、指纹算哪些文件」。
 * 这不是风格问题：两份一旦分叉，就会出现「两个成员行为不同却没人知道」——
 * 而这正是 12-04 事故的形状（Gemini 走壳、GLM 不走，于是壳坏掉只坏一家）。
 * 重构门禁实测到两处重复块，那就是分叉的开始。
 *
 * @param bundled 只有「应用自己起适配器」时才需要脚本路径参与
 * @param bin 实际要被起的可执行文件（自带档是 Electron）
 * @param rest 覆盖模式下只剩用户给的那条命令
 */
export function adapterBinTargets(
  bundled: boolean,
  bin: string,
  adapterPath: string,
  rest: readonly string[],
): string[] {
  return bundled ? [bin, adapterPath] : [...rest];
}

/**
 * 构造适配器那一档的参数：**脚本路径必须排在首位**。
 *
 * 否则 Electron 会把 `-p` 当成它自己的参数（实测直接起不来）。覆盖模式
 * （用户给了自己的 CLI）不前置任何东西 —— 覆盖的语义是「换掉整条命令」。
 */
export function adapterArgs(
  bundled: boolean,
  adapterPath: string,
  contractArgs: readonly string[],
): string[] {
  return bundled ? [adapterPath, ...contractArgs] : [...contractArgs];
}

/**
 * 探测「适配器本机能跑吗」——**真的起一次进程**，不是判文件在不在。
 *
 * ## 为什么不能像别家那样探 `process.execPath --version`
 *
 * 那条命令只有 node 自己参与，输出是 Electron 的版本号：既不能证明适配器
 * 存在，也不能证明它能解析。实测踩的就是这个空子 —— 适配器被删掉之后，
 * 直接探 `process.execPath` 仍然退出 0，界面上那个成员一直是绿的，
 * 直到用户发第一句话才发现它不说话。
 *
 * 适配器的 `--version` 是不发网络请求的快速分支（见脚本里那行判断），
 * 所以这次进程开销可以接受；换来的是「装坏了」在**悬停就能看见**。
 */
export async function probeInstructAgent(
  adapterPath: string,
  label: string,
): Promise<ChannelProbe> {
  const raw = await runChild({
    bin: process.execPath,
    args: [adapterPath, '--version'],
    timeoutMs: PROBE_TIMEOUT_MS,
    env: instructAgentEnv(),
  });
  if (raw.spawnError) {
    return { available: false, error: `找不到 ${process.execPath}：${raw.spawnError.message}` };
  }
  if (raw.timedOut) return { available: false, indeterminate: true, error: `${label} 探测超时` };
  // 退出码非 0 几乎只会是「适配器不在那个路径」：把 node 的原话带出来，
  // 用户一眼能看到是哪个路径缺了什么（见 describeProbeFailure）
  if (raw.code !== 0) {
    return {
      available: false,
      error: describeProbeFailure(
        `${process.execPath} ${adapterPath}`,
        raw.code,
        raw.stderr,
        raw.stdout,
      ),
    };
  }
  const detail = raw.stdout.trim().split('\n')[0] ?? '';
  return { available: true, detail };
}
