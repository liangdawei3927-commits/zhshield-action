/**
 * 码盾 MCP 接入群聊的三层守卫（档位裁剪 / 参数拼装 / 配置落盘）。
 *
 * 每条断言都对着一个**写错会静默失效**的点 —— 这类错误不会有任何报错，
 * 只会表现成「Agent 好像知道点什么，但数字对不上」或者「讨论能跑，但工具全是假的」：
 *
 * 1. **档位变量必须进 env**：MCP server 是 CLI 的孙进程，它只读自己的 env。
 *    只在参数里写档位（不同步 env）时，服务端会回落到默认的 `all` 档，
 *    裁剪彻底失效 —— 而界面上「只讨论」四个字照旧显示。
 * 2. **未实测的家一律不注入**：注入失败的表现是「Agent 以为有工具、调用后报错」，
 *    比「没有工具」更糟：模型会把时间浪费在无效重试上，错误信息还会混进讨论正文。
 * 3. **`configPath` 为 null 时不得生成任何 MCP 参数**：半截配置会让 Codex
 *    把一个不存在的 server 注册进去，启动即失败。
 * 4. **Codex 的 `args` 必须是 JSON 数组字面量**：`-c` 按 TOML 解析，
 *    写成字符串会让它把整个数组当成一个参数名。
 * 5. **asar 路径必须保持在 asar 内**：换 `app.asar.unpacked` 会让服务器
 *    找不到 `@zh/i18n`，启动即失败
 *    的 asar 内部路径，子进程 spawn 失败。
 *
 * 全程不发真实请求，只断言参数与配置文件内容。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowedMcpTools,
  claudeAllowedToolIds,
  MCP_TIER_ENV,
  normalizeMcpTier,
  tierAllows,
  MCP_TOOL_MIN_TIER,
} from '../../electron/mcp-tier';
import {
  buildMcpConfigContent,
  canInjectMcp,
  mcpArgs,
  mcpEnvFor,
  mcpPromptNote,
  opencodeConfigContent,
  resolveMcpServerPath,
} from '../../electron/agent-channels/mcp-injection';
import { mcpConfigPathFor, prepareMcpConfigs } from '../../electron/mcp-prepare';

// ───────────────────────────── 档位 ─────────────────────────────

describe('mcp-tier：档位裁剪是唯一跨厂商一致的硬约束', () => {
  it('脏值/缺值一律回落到 auto，保持外部客户端行为不变', () => {
    // 回归判据：既有 MCP 客户端（Claude Code / Cursor / VS Code 扩展）一直
    // 能看到全部工具。若默认收紧，已装好的用户会突然发现 runGuard 不见了。
    expect(normalizeMcpTier(undefined)).toBe('auto');
    expect(normalizeMcpTier(null)).toBe('auto');
    expect(normalizeMcpTier('bogus')).toBe('auto');
    expect(normalizeMcpTier(42)).toBe('auto');
    expect(normalizeMcpTier('plan')).toBe('plan');
    // 旧四档不在这里转换：迁移只有一个入口（chat-permission），两份映射必然漂移
    expect(normalizeMcpTier('discuss')).toBe('auto');
  });

  it('规划档只暴露三个只读工具', () => {
    const tools = allowedMcpTools('plan');
    expect(tools).toEqual(['getDiagnostics', 'getIssues', 'getIntegration']);
    // runGuard 会真实执行测试套件（冷缓存可达数分钟），绝不能出现在只读档
    expect(tools).not.toContain('runGuard');
    expect(tools).not.toContain('runInspect');
  });

  it('runGuard 只给「自动」档，语义对齐而非另立标准', () => {
    expect(MCP_TOOL_MIN_TIER.runGuard).toBe('auto');
    expect(allowedMcpTools('plan')).not.toContain('runGuard');
    expect(allowedMcpTools('manual')).not.toContain('runGuard');
    expect(allowedMcpTools('auto')).toContain('runGuard');
  });

  it('档位单调：升档不会丢掉低档已有的工具', () => {
    const plan = new Set(allowedMcpTools('plan'));
    const manual = new Set(allowedMcpTools('manual'));
    const auto = new Set(allowedMcpTools('auto'));
    for (const t of plan) expect(manual.has(t)).toBe(true);
    for (const t of manual) expect(auto.has(t)).toBe(true);
    expect(manual.size).toBeGreaterThan(plan.size);
    expect(auto.size).toBe(7);
  });

  it('tierAllows 比较用数值秩，不做字符串比较', () => {
    expect(tierAllows('auto', 'plan')).toBe(true);
    expect(tierAllows('plan', 'auto')).toBe(false);
    expect(tierAllows('manual', 'manual')).toBe(true);
    expect(tierAllows('bogus', 'auto')).toBe(true); // 脏值回落到 auto
  });

  it('Claude 的工具名必须带 mcp__<server>__ 前缀', () => {
    // 少这个前缀 → --allowedTools 匹配不到任何工具 → 实测表现为
    // 「模型仍然拿不到工具，但没有任何报错」
    const ids = claudeAllowedToolIds('plan');
    expect(ids).toEqual([
      'mcp__zhshield__getDiagnostics',
      'mcp__zhshield__getIssues',
      'mcp__zhshield__getIntegration',
    ]);
    expect(ids.every((id) => id.startsWith('mcp__zhshield__'))).toBe(true);
    expect(claudeAllowedToolIds('auto', 'other')).toContain('mcp__other__getIssues');
  });
});

// ─────────────────────────── 注入判定 ───────────────────────────

describe('canInjectMcp：只对实测通过的家开启', () => {
  it('三家实测通过的家 + 绝对路径才算可注入', () => {
    expect(canInjectMcp('claude', '/tmp/x.json')).toBe(true);
    expect(canInjectMcp('codex', '/tmp/x.json')).toBe(true);
    expect(canInjectMcp('opencode', '/tmp/x.json')).toBe(true);
  });

  it('未实测的家一律拒绝（宁可没有，也不要半截配置）', () => {
    // Gemini 只能改用户级 settings.json、Cursor 需 --approve-mcps、CodeBuddy 触发限流；
    // 三家都未实测通过，注入失败的表现比"没有工具"更糟
    expect(canInjectMcp('gemini', '/tmp/x.json')).toBe(false);
    expect(canInjectMcp('cursor', '/tmp/x.json')).toBe(false);
    expect(canInjectMcp('workbuddy', '/tmp/x.json')).toBe(false);
  });

  it('configPath 为 null 或相对路径时一律拒绝', () => {
    expect(canInjectMcp('claude', null)).toBe(false);
    // 相对路径会以子进程 cwd 为基准解析，在 Codex 的 -c 注入里直接炸
    expect(canInjectMcp('claude', 'mcp.json')).toBe(false);
    expect(canInjectMcp('claude', './mcp.json')).toBe(false);
  });
});

// ─────────────────────────── server 路径 ───────────────────────────

describe('resolveMcpServerPath：打包路径保持在 asar 内', () => {
  const orig = process.env.ZH_SHIELD_MCP_PATH;

  afterEach(() => {
    if (orig === undefined) delete process.env.ZH_SHIELD_MCP_PATH;
    else process.env.ZH_SHIELD_MCP_PATH = orig;
  });

  it('打包态的 app.asar 路径保持不变（unpacked 会丢 workspace 包）', () => {
    // 服务器由 Electron 二进制以 ELECTRON_RUN_AS_NODE=1 启动，能读 asar，
    // 也能沿目录找到 app.asar/node_modules/@zh/i18n。
    // 换到 app.asar.unpacked 后，@zh/i18n 不在那条目录链上，server 起不来。
    const p = resolveMcpServerPath(
      '/Applications/Zh.app/Contents/Resources/app.asar/dist-electron',
    );
    expect(p).toBe(
      '/Applications/Zh.app/Contents/Resources/app.asar/dist-electron/zhshield-mcp.js',
    );
    expect(p).not.toContain('app.asar.unpacked');
  });

  it('开发态路径原样拼接', () => {
    expect(resolveMcpServerPath('/repo/packages/desktop/dist-electron')).toBe(
      '/repo/packages/desktop/dist-electron/zhshield-mcp.js',
    );
  });

  it('环境变量可覆盖（便于开发态与测试不依赖真实构建产物）', () => {
    process.env.ZH_SHIELD_MCP_PATH = '/custom/mcp.js';
    expect(resolveMcpServerPath('/whatever')).toBe('/custom/mcp.js');
  });
});

// ─────────────────────────── 参数拼装 ───────────────────────────

describe('mcpArgs：六家入口不同，不能共用一套参数', () => {
  const mcp = { configPath: '/tmp/mcp.json', tier: 'plan' as const };

  it('configPath 为 null 时任何家都不得生成参数', () => {
    // 半截配置会让 Codex 注册一个不存在的 server，启动即失败
    for (const p of ['claude', 'codex', 'opencode', 'gemini', 'cursor', 'workbuddy']) {
      expect(mcpArgs(p, { configPath: null, tier: 'plan' })).toEqual([]);
      expect(mcpArgs(p, undefined)).toEqual([]);
    }
  });

  it('Claude：--mcp-config + --allowedTools 双重约束', () => {
    const args = mcpArgs('claude', mcp);
    expect(args).toContain('--mcp-config');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('/tmp/mcp.json');
    expect(args).toContain('--allowedTools');
    // 纵深防御第二层：即使服务端已裁剪，CLI 侧再收一次
    const tools = args[args.indexOf('--allowedTools') + 1];
    expect(tools).toBe(
      'mcp__zhshield__getDiagnostics,mcp__zhshield__getIssues,mcp__zhshield__getIntegration',
    );
    expect(tools).not.toContain('runGuard');
  });

  it('Claude 自动档把 runGuard 加进白名单', () => {
    const args = mcpArgs('claude', { configPath: '/tmp/mcp.json', tier: 'auto' });
    expect(args[args.indexOf('--allowedTools') + 1]).toContain('mcp__zhshield__runGuard');
  });

  it('Codex：-c 注入的 args 必须是 JSON 数组字面量，不是字符串', () => {
    // -c 按 TOML 解析；写成字符串会让它把整个数组当成一个参数名，
    // 表现为「MCP server 启动失败但 CLI 不报参数错误」
    const args = mcpArgs('codex', mcp);
    expect(args).toEqual([
      '-c',
      `mcp_servers.zhshield.command="${process.execPath}"`,
      '-c',
      'mcp_servers.zhshield.args=["/tmp/mcp.json"]',
    ]);
    const argsLine = args[3]!;
    expect(argsLine).toMatch(/args=\[".*"\]$/);
    // 不能是 args="/tmp/mcp.json"
    expect(argsLine).not.toMatch(/args="/);
  });

  it('OpenCode：不加命令行参数，改由 OPENCODE_CONFIG 指路', () => {
    expect(mcpArgs('opencode', mcp)).toEqual([]);
  });

  it('未实测的家即使传了 path 也不生成参数', () => {
    for (const p of ['gemini', 'cursor', 'workbuddy']) {
      expect(mcpArgs(p, mcp)).toEqual([]);
    }
  });
});

describe('mcpEnvFor：档位必须同步进子进程 env', () => {
  it('可注入的家的 env 带档位', () => {
    // 这是本设计最容易漏的一环：只在参数里写档位，服务端会回落到 auto
    const env = mcpEnvFor('claude', { configPath: '/tmp/mcp.json', tier: 'plan' });
    expect(env).toEqual({ [MCP_TIER_ENV]: 'plan' });
  });

  it('OpenCode 额外带上 OPENCODE_CONFIG', () => {
    const env = mcpEnvFor('opencode', { configPath: '/tmp/oc.json', tier: 'manual' });
    expect(env).toEqual({ [MCP_TIER_ENV]: 'manual', OPENCODE_CONFIG: '/tmp/oc.json' });
  });

  it('不注入时返回 undefined，不污染子进程环境', () => {
    expect(mcpEnvFor('claude', undefined)).toBeUndefined();
    expect(mcpEnvFor('gemini', { configPath: '/tmp/x.json', tier: 'auto' })).toBeUndefined();
    expect(mcpEnvFor('claude', { configPath: null, tier: 'auto' })).toBeUndefined();
  });

  it('不改 process.env：并发两家时不能串档', () => {
    const before = process.env[MCP_TIER_ENV];
    mcpEnvFor('claude', { configPath: '/tmp/mcp.json', tier: 'plan' });
    expect(process.env[MCP_TIER_ENV]).toBe(before);
  });
});

// ─────────────────────────── 配置内容 ───────────────────────────

describe('配置文件内容：键名各家不同', () => {
  it('Claude 风格用 mcpServers 键', () => {
    const parsed = JSON.parse(buildMcpConfigContent('/x/zhshield-mcp.js')) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    expect(Object.keys(parsed.mcpServers)).toEqual(['zhshield']);
    expect(parsed.mcpServers.zhshield?.args).toEqual(['/x/zhshield-mcp.js']);
    // command 用当前可执行文件，保证与主进程同一个 node / Electron 运行时
    expect(parsed.mcpServers.zhshield?.command).toBe(process.execPath);
    // Electron 二进制必须以 Node 模式起 MCP，否则会开 GUI、握手永远等不到
    expect(parsed.mcpServers.zhshield?.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });

  it('OpenCode 风格用 mcp 键，且 command 是数组', () => {
    // 实测确认：OpenCode 的键名与结构与 Claude 完全不同，
    // 用 Claude 格式喂给 OpenCode 会被静默忽略（连报错都没有）
    const parsed = JSON.parse(opencodeConfigContent('/x/zhshield-mcp.js')) as {
      mcp: Record<
        string,
        {
          type: string;
          command: string[];
          enabled: boolean;
          environment?: Record<string, string>;
        }
      >;
    };
    expect(Object.keys(parsed.mcp)).toEqual(['zhshield']);
    expect(parsed.mcp.zhshield?.type).toBe('local');
    expect(parsed.mcp.zhshield?.command).toEqual([process.execPath, '/x/zhshield-mcp.js']);
    expect(parsed.mcp.zhshield?.enabled).toBe(true);
    expect(parsed.mcp.zhshield?.environment).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });
});

// ─────────────────────────── 落盘 ───────────────────────────

describe('prepareMcpConfigs：一轮写一次，写临时目录', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'zh-mcp-prepare-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('两份配置都落盘且内容正确', async () => {
    const prepared = await prepareMcpConfigs({
      tempRoot: dir,
      serverPath: '/x/zhshield-mcp.js',
      tier: 'plan',
      roundToken: 'r1',
    });
    expect(prepared.claudeStyle).not.toBeNull();
    expect(prepared.opencodeStyle).not.toBeNull();

    const claudeRaw = await readFile(prepared.claudeStyle!, 'utf-8');
    expect(JSON.parse(claudeRaw)).toHaveProperty('mcpServers.zhshield');
    const ocRaw = await readFile(prepared.opencodeStyle!, 'utf-8');
    expect(JSON.parse(ocRaw)).toHaveProperty('mcp.zhshield');
  });

  it('每轮一个子目录，并发两轮不互相覆盖', async () => {
    const a = await prepareMcpConfigs({
      tempRoot: dir,
      serverPath: '/x/a.js',
      tier: 'plan',
      roundToken: 'r1',
    });
    const b = await prepareMcpConfigs({
      tempRoot: dir,
      serverPath: '/x/b.js',
      tier: 'auto',
      roundToken: 'r2',
    });
    expect(a.claudeStyle).not.toBe(b.claudeStyle);
    const ra = await readFile(a.claudeStyle!, 'utf-8');
    const rb = await readFile(b.claudeStyle!, 'utf-8');
    expect(ra).toContain('/x/a.js');
    expect(rb).toContain('/x/b.js');
  });

  it('写盘失败时静默降级为 null，绝不抛错', async () => {
    // MCP 接不上不该让整轮讨论失败：用户宁可看到六家正常发言
    const prepared = await prepareMcpConfigs({
      tempRoot: '/nonexistent-root-for-test/zzz',
      serverPath: '/x/zhshield-mcp.js',
      tier: 'plan',
    });
    expect(prepared).toEqual({ claudeStyle: null, opencodeStyle: null });
  });

  it('mcpConfigPathFor：Codex 也走 claudeStyle（只用于判定「已准备」）', () => {
    const prepared = { claudeStyle: '/c.json', opencodeStyle: '/o.json' };
    expect(mcpConfigPathFor(prepared, 'claude')).toBe('/c.json');
    expect(mcpConfigPathFor(prepared, 'codex')).toBe('/c.json');
    expect(mcpConfigPathFor(prepared, 'workbuddy')).toBe('/c.json');
    expect(mcpConfigPathFor(prepared, 'opencode')).toBe('/o.json');
    // 未实测的家：即使有路径也不给它，避免半截配置
    expect(mcpConfigPathFor(prepared, 'gemini')).toBeNull();
    expect(mcpConfigPathFor(prepared, 'cursor')).toBeNull();
  });
});

// ─────────────────────────── 提示词 ───────────────────────────

describe('mcpPromptNote：必须说清「有没有检测数据」', () => {
  it('未接入时明确要求它承认「没有检测数据」', () => {
    const note = mcpPromptNote(undefined);
    expect(note).toContain('不可用');
    // 关键：显式禁止编造。不写这句时模型会输出「我检查了诊断报告」这种不存在的事实
    expect(note).toContain('不要凭阅读源码猜测');
  });

  it('configPath 为 null（落盘失败）时同样按不可用处理', () => {
    expect(mcpPromptNote({ configPath: null, tier: 'plan' })).toContain('不可用');
  });

  it('规划档：列出三个工具，并声明不能刷新缓存', () => {
    const note = mcpPromptNote({ configPath: '/tmp/x.json', tier: 'plan' });
    expect(note).toContain('可用');
    expect(note).toContain('getIssues');
    expect(note).not.toContain('runGuard');
    // 缓存不能当实时：这条是防「把 403 当成刚扫出来的」
    expect(note).toContain('不能刷新缓存');
    expect(note).toContain('基于上次体检');
  });

  it('可刷新档位提示先调 runInspect', () => {
    const note = mcpPromptNote({ configPath: '/tmp/x.json', tier: 'manual' });
    expect(note).toContain('runInspect');
    expect(note).toContain('先调 runInspect 刷新');
  });

  it('任何接入态都要点明结果是缓存', () => {
    for (const tier of ['plan', 'manual', 'auto'] as const) {
      expect(mcpPromptNote({ configPath: '/tmp/x.json', tier })).toContain('缓存');
    }
  });
});
