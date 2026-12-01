/**
 * 通道可执行文件的「廉价指纹」—— 用来判断用户是不是刚装 / 刚升级了某个 CLI。
 *
 * ## 为什么需要它
 *
 * 通道探测的结论（`--version` 能不能跑）只会在**可执行文件本身变化**时改变：
 * 装上了、卸掉了、升级了。可是改造前只有「60 秒 TTL」这一种失效方式 ——
 * 用户装完 CLI 切回应用，最长要等一分钟才见绿；而每次重探都要起七个子进程，
 * 七家的 `--version` 实测合计 48 秒（最慢的 gemini 单家 36–50s）。
 *
 * 于是「装完没反应」和「橙点反复闪」是同一个成因的两面。
 *
 * ## 这里的判定口径
 *
 * 只读盘，不启进程：
 *
 * 1. 在 PATH（或绝对路径）里找可执行文件 —— 与 `spawn` 的解析口径一致；
 * 2. 取 `realpath`（解开符号链接）作为身份，`mtime` + `size` 作为版本；
 * 3. 拼成一个字符串指纹。指纹变了才值得重新起进程。
 *
 * 三个刻意的取舍：
 *
 * - **用 `realpath` 而不是原路径作身份**：官方装法普遍是「`~/.local/bin/agent`
 *   指向版本目录」的符号链接，升级时链接本身可能不变、只有目标变 —— 只 stat
 *   原路径会漏掉升级。
 * - **`X_OK` 而不是单纯存在**：存在但不可执行的文件 spawn 必然 EACCES，
 *   提前判出来就能少起一次注定失败的进程。
 * - **不用同步 IO**：主进程有 `no-fs-sync` 门禁，且这里在菜单/焦点重探路径上，
 *   7 个并发 stat 走异步不会卡住 UI。
 */
import { constants as fsConstants, promises as fsp } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** 一个候选可执行文件的解析结果 */
export interface ExecutableInfo {
  /** 原始候选（裸名或绝对路径） */
  target: string;
  /** 解开的真实路径；找不到或不可执行时为 null */
  path: string | null;
  /** 修改时间（毫秒）；读不到时为 null */
  mtimeMs: number | null;
  /** 字节数；读不到时为 null */
  size: number | null;
}

/**
 * 在一个候选上定位可执行文件。
 *
 * 裸名按 PATH 逐目录找（与 `spawn` 同口径）；含分隔符或绝对路径则只认它自己。
 * 全部落空返回 null —— 调用方据此**不再起进程**，直接下「没装」结论。
 */
export async function locateExecutable(target: string): Promise<string | null> {
  const candidates =
    isAbsolute(target) || target.includes('/') || target.includes('\\')
      ? [target]
      : pathDirs().map((dir) => join(dir, target));

  for (const candidate of candidates) {
    try {
      await fsp.access(candidate, fsConstants.X_OK);
    } catch {
      continue; // 这个目录里没有（或不可执行）→ 试下一个
    }
    try {
      return await fsp.realpath(candidate);
    } catch {
      // realpath 失败（坏链接等）仍认这个路径：至少能 stat 出指纹
      return candidate;
    }
  }
  return null;
}

/** PATH 里的目录（空项剔除：空串会被当成 cwd，凭空多出「碰巧在项目里」的候选） */
function pathDirs(): string[] {
  return (process.env.PATH ?? '').split(delimiter).filter((d) => d.length > 0);
}

/** 单个候选的指纹信息（定位 + stat） */
export async function inspectExecutable(target: string): Promise<ExecutableInfo> {
  const path = await locateExecutable(target);
  if (path === null) return { target, path: null, mtimeMs: null, size: null };
  try {
    const st = await fsp.stat(path);
    return { target, path, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    // 定位到了却 stat 不到（竞态：刚好被卸载）：仍认为是「存在」，只是版本未知。
    // 降级成「必须起进程确认」比谎报「没装」安全。
    return { target, path, mtimeMs: null, size: null };
  }
}

/** 一组候选的指纹信息（并发 stat） */
export function inspectExecutables(targets: readonly string[]): Promise<ExecutableInfo[]> {
  return Promise.all(targets.map(inspectExecutable));
}

/**
 * 把一组指纹折成一个可比较的字符串。
 *
 * 指纹只用于「和上一次比」，不参与任何持久化，格式稳定即可；
 * 但**必须把已定位/未定位两种情形区分开**，否则「卸载」与「重新装回同一个版本」
 * 会得到相同指纹、探测结论永不过期。
 */
export function signatureOf(infos: readonly ExecutableInfo[]): string {
  return infos
    .map((i) =>
      i.path === null
        ? `${i.target}@absent`
        : `${i.path}@${i.mtimeMs ?? 'unknown'}:${i.size ?? 'unknown'}`,
    )
    .join('|');
}

/** 是否至少有一个候选真的能执行（决定要不要为了探测起进程） */
export function anyExecutableFound(infos: readonly ExecutableInfo[]): boolean {
  return infos.some((i) => i.path !== null);
}

/**
 * 通道的默认候选清单：`envVar` 覆盖优先，否则 `fallbackBin`。
 *
 * 与 `defineAgentChannel` 里 `binOf()` 的解析口径一致，但**刻意不调用它**：
 * `binOf` 对部分通道会异步碰盘甚至试跑，而算指纹的定义就是「只读盘、不启进程」。
 */
export function defaultBinTargets(envVar: string, fallbackBin: string): string[] {
  const override = process.env[envVar]?.trim();
  return [override && override !== '' ? override : fallbackBin];
}

