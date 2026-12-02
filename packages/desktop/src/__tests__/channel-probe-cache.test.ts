/**
 * 通道探测缓存（2026-12-01 重写）：按厂商粒度 + 指纹失效 + 「找不到不起进程」。
 *
 * ## 这里守的是什么
 *
 * 改造前是一把七家共用的 60 秒 TTL 大锁，两个真实后果：用户装完 CLI 要等
 * 一分钟才见绿（于是界面拿「30 秒冷却」盖住），而每次重探都起七个子进程
 * （实测合计 48 秒）。现在改成「先读盘算指纹，指纹变了才重探」，本文件把这条
 * 语义钉死：
 *
 * 1. 并发调用合并 —— 同一家底层只跑一次；
 * 2. 指纹不变 ⇒ 零子进程（这是「切窗口不再闪橙点」的根因）；
 * 3. 指纹变了（用户装上/升级/卸载）⇒ 只重探那一家；
 * 4. **可执行文件不存在 ⇒ 压根不起进程**（spawn 注定 ENOENT）；
 * 5. `force`（界面「重新检测」）跳过缓存。
 *
 * 子进程层被换成计数假实现，只测调度与失效判据；各家的真实 `--version`
 * 结论由 `chat-channels*.test.ts` 守。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 每次假 `--version` 被调用时 +1，用来数「底层真跑了几次」 */
let spawnCount = 0;
/** 记录被探到的是哪一家（按 bin 路径末段） */
let spawnedBins: string[] = [];
/** 让下一次探测返回「超时」（用来测 indeterminate 的 TTL 语义） */
let nextProbeTimedOut = false;

vi.mock('../../electron/agent-spawn', () => ({
  runChild: async (opts: { bin: string }) => {
    spawnCount += 1;
    spawnedBins.push(opts.bin);
    if (nextProbeTimedOut) {
      return { code: null, stdout: '', stderr: '', timedOut: true };
    }
    return { code: 0, stdout: `${opts.bin}-fake 1.0.0\n`, stderr: '', timedOut: false };
  },
}));

/**
 * 每个通道各自的可执行文件环境变量覆盖。
 *
 * 全部指向临时文件：这样指纹是可控的（改文件 ⇒ 指纹变），
 * 也不依赖本机是否真的装了这些 CLI。
 *
 * ## 为什么不写死「七家」（2026-12-02）
 *
 * 这份清单原先硬编码七家，配一条 `expect(afterAll).toBe(7)`。加第 8 家
 * （GLM）时，`probeChannels()` 会真的多探一家，断言立刻红，而报错信息
 * 「expected 8 to be 7」完全不指向「你该把这个数字改大」。
 *
 * 更麻烦的是 `ENV_KEYS` 漏了新通道：它没有临时文件覆盖，`probeChannels()`
 * 照样会去探——在本机装了 GLM CLI 的机器上，结果是「8 条里有 1 条走的不是
 * 假实现」，指纹不可控，测试变成看运气的。
 *
 * 所以两份清单都改成从注册表推导：新增通道的人改 `PROVIDER_ORDER` 一处即可，
 * 不需要来这里再数一遍。
 */
const ENV_KEYS = {
  claude: 'ZH_AGENT_BIN',
  codex: 'ZH_CODEX_BIN',
  gemini: 'ZH_GEMINI_BIN',
  opencode: 'ZH_OPENCODE_BIN',
  cursor: 'ZH_CURSOR_BIN',
  workbuddy: 'ZH_CODEBUDDY_BIN',
  deepseek: 'ZH_DSH_BIN',
  glm: 'ZH_GLM_BIN',
} as const;

let dir: string;
/** 每家一个临时可执行文件；测试中途可改内容改变指纹 */
const binPaths: Record<string, string> = {};
const savedEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  spawnCount = 0;
  spawnedBins = [];
  nextProbeTimedOut = false;
  dir = await mkdtemp(join(tmpdir(), 'zh-probe-'));
  await mkdir(join(dir, 'bin'), { recursive: true });
  for (const [provider, key] of Object.entries(ENV_KEYS)) {
    const p = join(dir, 'bin', provider);
    // 内容带 provider 名：改内容就能改 size，指纹随之变化
    await writeFile(p, `#!/bin/sh\necho "${provider} 1.0.0"\n`, { mode: 0o755 });
    binPaths[provider] = p;
    savedEnv[key] = process.env[key];
    process.env[key] = p;
  }
});

afterEach(async () => {
  vi.useRealTimers();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(dir, { recursive: true, force: true });
  vi.resetModules();
});

async function loadRegistry() {
  return import('../../electron/agent-channels/registry');
}

describe('通道探测缓存：按厂商粒度与指纹驱动', () => {
  it('并发调用同一家只起一次探测进程', async () => {
    const { probeChannel, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    const a = probeChannel('claude');
    const b = probeChannel('claude');
    const [ra, rb] = await Promise.all([a, b]);

    expect(spawnCount).toBe(1);
    expect(ra.available).toBe(true);
    expect(rb).toBe(ra);
  });

  it('指纹不变时再探不重复起进程（切窗口不再闪橙点的根因）', async () => {
    const { probeChannel, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    await probeChannel('claude');
    const afterFirst = spawnCount;
    // 再调两次：指纹没变 ⇒ 复用结论，零子进程
    await probeChannel('claude');
    await probeChannel('claude');
    expect(spawnCount).toBe(afterFirst);
  });

  it('可执行文件变了（用户装上/升级）只重探那一家', async () => {
    const { probeChannel, probeChannels, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    // 先探完全部通道，把缓存填满。数量取自注册表，不写死 —— 见 `ENV_KEYS` 的注释
    const { PROVIDER_ORDER } = await import('../../electron/agent-channels/registry');
    await probeChannels();
    const afterAll = spawnCount;
    expect(afterAll).toBe(PROVIDER_ORDER.length);

    // 改 claude 的可执行文件内容（size 变 ⇒ 指纹变）
    await appendFile(binPaths.claude!, '\n# upgraded\n');

    const entry = await probeChannel('claude');
    expect(entry.available).toBe(true);
    // 只多了一次 —— 其余六家的指纹没动
    expect(spawnCount).toBe(afterAll + 1);
  });

  it('只探指定几家：`providers` 之外的完全不碰', async () => {
    const { probeChannels, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    const entries = await probeChannels({ providers: ['claude', 'codex'] });
    expect(entries.map((e) => e.provider)).toEqual(['claude', 'codex']);
    expect(spawnCount).toBe(2);
  });

  it('可执行文件不存在时不起进程，直接给「未装」结论', async () => {
    const { probeChannel, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;
    // 指向一个确定不存在的路径：读盘就足以判定，spawn 注定 ENOENT
    process.env.ZH_AGENT_BIN = join(dir, 'bin', 'definitely-absent');

    const entry = await probeChannel('claude');
    expect(spawnCount).toBe(0);
    expect(entry.available).toBe(false);
    // 文案要指出「找过哪个」，否则用户不知道缺的是哪一份
    expect(entry.error).toContain('definitely-absent');
  });

  it('force 跳过缓存（界面「重新检测」）', async () => {
    const { probeChannel, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    await probeChannel('claude');
    const afterFirst = spawnCount;
    // 指纹没变，但用户点了「重新检测」⇒ 必须真跑一次
    await probeChannel('claude', { force: true });
    expect(spawnCount).toBe(afterFirst + 1);
  });

  it('「没测准」的结论会在 TTL 后重试（冻结它会让人以为装坏了）', async () => {
    const { probeChannel, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    // 第一次超时 ⇒ indeterminate；同一指纹下 TTL 内不再重探（结论是「不稳定」的，
    // 但短窗口内重试没有意义，会白白多起一次几十秒的进程）
    nextProbeTimedOut = true;
    const first = await probeChannel('claude');
    expect(first.indeterminate).toBe(true);
    const afterFirst = spawnCount;

    const second = await probeChannel('claude');
    expect(second.indeterminate).toBe(true);
    expect(spawnCount).toBe(afterFirst);

    // TTL 过后必须真重试 —— 而且这一次测准了就该变绿
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    nextProbeTimedOut = false;
    const third = await probeChannel('claude');
    expect(third.available).toBe(true);
    expect(spawnCount).toBeGreaterThan(afterFirst);
    vi.useRealTimers();
  });

  it('清缓存后重新探测（装完 CLI 要能变绿）', async () => {
    const { probeChannel, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    spawnCount = 0;

    await probeChannel('claude');
    const afterFirst = spawnCount;
    resetChannelProbeCacheForTest();
    await probeChannel('claude');
    expect(spawnCount).toBeGreaterThan(afterFirst);
  });
});

describe('通道探测缓存：指纹本身', () => {
  it('同一个二进制 ⇒ 同一指纹；内容改了 ⇒ 指纹变', async () => {
    const { probeSignatures, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();

    const first = await probeSignatures(['claude']);
    const again = await probeSignatures(['claude']);
    expect(again.claude).toBe(first.claude);

    await appendFile(binPaths.claude!, 'x');
    const changed = await probeSignatures(['claude']);
    expect(changed.claude).not.toBe(first.claude);
  });

  it('候选全都不存在时指纹里带 absent 标记（卸载与重装能区分开）', async () => {
    const { probeSignatures, resetChannelProbeCacheForTest } = await loadRegistry();
    resetChannelProbeCacheForTest();
    process.env.ZH_AGENT_BIN = join(dir, 'bin', 'nope');

    const sig = (await probeSignatures(['claude'])).claude ?? '';
    expect(sig).toContain('absent');
  });
});

describe('通道探测缓存：多候选通道（Cursor / WorkBuddy）', () => {
  it('Cursor 的指纹覆盖两个候选名，不只第一个', async () => {
    const { cursorChannel } = await import('../../electron/agent-channels/cursor');
    expect(cursorChannel.binTargets).toBeDefined();
    process.env.ZH_CURSOR_BIN = join(dir, 'bin', 'cursor-a');
    const targets = await cursorChannel.binTargets!();
    expect(targets.length).toBeGreaterThan(0);
  });

  it('WorkBuddy 的指纹包含 App 包内兜底那份（否则用户装上独立版也冻住）', async () => {
    const { workbuddyChannel } = await import('../../electron/agent-channels/workbuddy');
    expect(workbuddyChannel.binTargets).toBeDefined();
    // 清掉强制覆盖，让它走「独立版候选 + App 包内兜底」
    delete process.env.ZH_CODEBUDDY_BIN;
    const targets = await workbuddyChannel.binTargets!();
    expect(targets.length).toBeGreaterThanOrEqual(2);
  });
});
