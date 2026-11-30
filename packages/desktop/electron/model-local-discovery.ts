/**
 * 本机模型发现（electron/model-local-discovery.ts）
 *
 * ## 为什么需要它
 *
 * 用户在 2026-12-01 提的要求里有一条是「最好是不要用硬代码写死，跟着系统读取，
 * 有新版本自动获取」。菜单里的静态清单只能当兜底，真源应当是**这台机器上
 * 各家 CLI 实际认识的模型名**。
 *
 * ## 读什么、不读什么
 *
 * 只读两类东西，且都不猜：
 *
 * | 来源 | 为什么 |
 * |---|---|
 * | 各家自己的配置文件（`~/.codex/config.toml`、`~/.gemini/settings.json` …） | 纯读盘，毫秒级；里面写的就是用户当前真在用的模型名 |
 * | `opencode models` | 唯一一家有「列出可用模型」子命令的（本仓库 2026-11-30 实测过输出格式） |
 *
 * **不跑**其他家的 `--version` 之外的子命令：实测 Claude Code 没有 list 子命令，
 * 而 Gemini / CodeBuddy / Cursor 的 `--version` 本身就要 30–50 秒（见 `agent-channels/types.ts`
 * 的耗时表）。菜单是点开就要用的东西，为了「多读几个名字」让用户等半分钟
 * 属于本末倒置 —— 读配置文件就够了。
 *
 * ## 收窄口径不在这里
 *
 * 「只留自己家的」「只留免费的」「国产的都显示」由 `src/agent-chat/model-vendor.ts`
 * 判定，本模块只负责**把名字读回来**。两件事分开的好处是：筛选口径能被单测钉死，
 * 而读盘逻辑不会把它拖进磁盘依赖。
 *
 * ## 缓存
 *
 * 进程级 single-flight + TTL：菜单每开一次都会要一次清单，而一次发现要走
 * 好几个文件 + 一次子进程。60 秒的 TTL 与通道探测同口径（`registry.ts`），
 * 用户装完新版本后重开菜单就能看到新名字。
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runChild } from './agent-spawn';
import { bareModelName, narrowToOwnVendor } from '../src/agent-chat/model-vendor';

/** 一个通道的发现规格 */
interface DiscoverySpec {
  provider: string;
  /**
   * 本机配置文件的候选路径（相对 `~`）。
   *
   * 各家把「当前模型」记在不同格式里，故不解析结构，只按 `MODEL_KEYS` 抓字段 ——
   * 配置结构随版本变，字段名却一直是 model / models。
   */
  files: readonly string[];
  /** 有 list 子命令的那家（目前只有 OpenCode） */
  list?: { envVar: string; bin: string; args: readonly string[] };
}

/**
 * 发现规格表。
 *
 * 顺序与 `PROVIDER_ORDER` 无关：这里是「谁能读到就用谁」，
 * 读不到的一律返回空数组，渲染层据此回落到内置清单。
 * DeepSeek 不在表里：`dsh` 没有 `--model`，读到的名字也按不下去（见 model-catalog.ts）。
 */
const SPECS: readonly DiscoverySpec[] = [
  {
    provider: 'claude',
    files: ['.claude/settings.json', '.claude.json'],
  },
  {
    provider: 'codex',
    files: ['.codex/config.toml'],
  },
  {
    provider: 'gemini',
    files: ['.gemini/settings.json'],
  },
  {
    provider: 'cursor',
    files: ['.cursor/cli-config.json', '.cursor/settings.json'],
  },
  {
    provider: 'workbuddy',
    files: ['.codebuddy/config.json', '.codebuddy/settings.json'],
  },
  {
    provider: 'opencode',
    files: ['.config/opencode/config.json', '.opencode/config.json'],
    // 实测可用（本仓库 2026-11-30 记录过 11 条免费档的完整输出）
    list: { envVar: 'ZH_OPENCODE_BIN', bin: 'opencode', args: ['models'] },
  },
];

/** 配置里这些字段装的是模型名（大小写与下划线都不敏感） */
const MODEL_KEY = /^(default_)?models?$/i;

/** 小于这个长度的串不可能是模型名（避免把 "on" / "off" 这类开关值收进来） */
const MIN_MODEL_LEN = 3;

/**
 * 从任意 JSON 结构里收集「模型名」字段的值。
 *
 * 只认 {@link MODEL_KEY} 命中的键，值可以是字符串、字符串数组，
 * 也可以是一层对象（`model: { name: "..." }` 这种写法）。
 * 深度限制 4 层：配置文件就是浅的，再深必然是别的东西。
 */
function collectModelStrings(value: unknown, keyHint = 'model', depth = 0): string[] {
  if (depth > 4) return [];
  if (typeof value === 'string') {
    return MODEL_KEY.test(keyHint) && value.trim().length >= MIN_MODEL_LEN ? [value.trim()] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectModelStrings(item, keyHint, depth + 1));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
      collectModelStrings(child, key, depth + 1),
    );
  }
  return [];
}

/**
 * 从 TOML 文本里抓 `model = "xxx"`（Codex 的配置是 TOML，`JSON.parse` 读不了）。
 *
 * 只抓 model 键：TOML 里的 `[profiles.x]` 段同样是 `model = "..."`，
 * 正则一视同仁地收 —— 用户 profile 里配过的档位正好是他本机真实可用的那几个。
 */
export function collectTomlModels(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split('\n')) {
    const match = line.match(/^\s*(?:default_)?model\s*=\s*["']([^"']+)["']/i);
    if (match && match[1].trim().length >= MIN_MODEL_LEN) out.push(match[1].trim());
  }
  return out;
}

/** 读一个配置文件里的模型名；读不到（不存在 / 权限 / 格式坏）一律返回空数组 */
async function modelsFromFile(relPath: string): Promise<string[]> {
  try {
    const raw = await readFile(join(homedir(), relPath), 'utf-8');
    if (relPath.endsWith('.toml')) return collectTomlModels(raw);
    const parsed: unknown = JSON.parse(raw);
    return collectModelStrings(parsed);
  } catch {
    return [];
  }
}

/** 一行是不是「像模型名」：无空格、含字母、长度合理（`opencode models` 的输出按行读） */
function looksLikeModelName(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < MIN_MODEL_LEN || trimmed.length > 96) return false;
  if (/\s/.test(trimmed)) return false;
  return /[a-z]/i.test(bareModelName(trimmed));
}

/**
 * 跑 `opencode models` 拿清单。
 *
 * 超时 8 秒：这条命令实测与 `opencode --version` 同量级（十几秒），
 * 但菜单里等不到就先显示内置清单，读回来自然会补上 —— 宁可晚一步，
 * 不要为了「读全」把菜单卡住。
 */
async function modelsFromListCommand(spec: NonNullable<DiscoverySpec['list']>): Promise<string[]> {
  const bin = process.env[spec.envVar]?.trim() || spec.bin;
  const raw = await runChild({ bin, args: [...spec.args], timeoutMs: 8_000 });
  if (raw.spawnError || raw.code !== 0) return [];
  return raw.stdout
    .split('\n')
    .filter(looksLikeModelName)
    .map((line) => line.trim());
}

/** 单个通道的发现：配置文件 + 可选的 list 命令，最后按该通道的口径收窄 */
async function discoverOne(spec: DiscoverySpec): Promise<string[]> {
  const [fromList, ...fromFiles] = await Promise.all([
    spec.list ? modelsFromListCommand(spec.list) : Promise.resolve([]),
    ...spec.files.map(modelsFromFile),
  ]);
  const discovered = [...fromList, ...fromFiles.flat()];
  // 收窄（自己家的 / 免费的 / 国产口径）在渲染层同一份实现里做，
  // 主进程先收窄一次只是为了让 IPC 上跑的都是有用的名字。
  return narrowToOwnVendor(spec.provider, discovered);
}

/** 全部通道的发现结果：provider → 本机读到的模型名（读不到的为空数组） */
export type ModelDiscovery = Record<string, string[]>;

/** 进程级缓存（与通道探测同一理由：菜单每开一次就要一次，不能每次都读盘 + 起子进程） */
interface DiscoveryCache {
  at: number;
  promise: Promise<ModelDiscovery>;
}

const DISCOVERY_STATE_KEY = Symbol.for('zh.model-discovery.state.v1');
const DISCOVERY_TTL_MS = 60_000;

function discoveryState(): { cache: DiscoveryCache | null } {
  const g = globalThis as unknown as Record<symbol, { cache: DiscoveryCache | null }>;
  g[DISCOVERY_STATE_KEY] ??= { cache: null };
  return g[DISCOVERY_STATE_KEY];
}

/** 裸发现（不走缓存）：每次都真读一遍，供单测与缓存失效后的重试用 */
export async function discoverLocalModels(): Promise<ModelDiscovery> {
  const entries = await Promise.all(
    SPECS.map(async (spec) => [spec.provider, await discoverOne(spec)] as const),
  );
  const out: ModelDiscovery = {};
  for (const [provider, models] of entries) out[provider] = models;
  return out;
}

/**
 * 带缓存的本机模型清单（**生产调用方都该用这个**）。
 *
 * 失败不写缓存：一次读盘抖动不该把清单冻住一分钟。
 */
export function discoverLocalModelsCached(): Promise<ModelDiscovery> {
  const state = discoveryState();
  const cached = state.cache;
  if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.promise;

  const promise = discoverLocalModels().catch((err: unknown) => {
    state.cache = null;
    throw err;
  });
  state.cache = { at: Date.now(), promise };
  return promise;
}

/** 单测用：清掉缓存（进程级状态，测试之间必须隔离） */
export function resetModelDiscoveryCacheForTest(): void {
  discoveryState().cache = null;
}
