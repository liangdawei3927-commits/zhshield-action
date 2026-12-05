/**
 * 本机 Agent 凭据（`~/.zhshield/agent-env.sh`）的启动加载。
 *
 * ## 为什么必须由应用自己读
 *
 * 群聊成员的子进程继承主进程环境（`agent-spawn.ts` 用 `{ ...process.env }`）。
 * 开发态主进程从终端起来，`.zshrc` 里 source 过的 `agent-env.sh` 自然可见；
 * 但**打包版从 Finder / Dock 启动时不经过任何 shell**，那份文件里的
 * `CURSOR_API_KEY` / `ZHIPU_*` 一个都进不来。
 *
 * 症状是成员报「缺少 Key」「请先 agent login」——用户照着提示去配环境变量，
 * 重启应用依旧失败，因为问题不在配置，而在「没人读这个文件」。
 *
 * ## 只读、不执行
 *
 * 这里把手写 shell 文件当**简单赋值清单**解析，绝不 source / eval：
 * 命令替换、变量展开、条件逻辑一律跳过。宁可少注入一个变量，
 * 也不在启动路径上执行任意代码。真实的 Key 不写日志，只回报变量名。
 */
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 赋值行：`KEY=value` 或 `export KEY=value`，允许前后空白 */
const ASSIGN_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

/**
 * 去引号，并拒绝需要 shell 展开的值。
 *
 * - 单引号在 shell 里是字面量，`$` 不需要展开，原样接受；
 * - 双引号 / 无引号里出现 `$` 或反引号 ⇒ 可能是 `${X:-默认值}` 之类，
 *   无法安全求值，跳过（清空值比注入半个路径更糟）；
 * - 无引号且含空白 ⇒ 后面通常还跟了命令（`KEY=value cmd`），不是纯赋值。
 */
export function unquoteEnvValue(raw: string): string | null {
  const single = /^'(.*)'$/.exec(raw);
  if (single) return single[1];
  const double = /^"(.*)"$/.exec(raw);
  if (double) {
    const value = double[1];
    return value.includes('$') || value.includes('`') ? null : value;
  }
  if (raw === '' || /\s/.test(raw)) return null;
  return raw.includes('$') || raw.includes('`') ? null : raw;
}

/** 解析成键值对；无法安全解析的行直接跳过（注释、条件分支、命令混写都是常态） */
export function parseAgentEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const match = ASSIGN_RE.exec(line);
    if (!match) continue;
    const value = unquoteEnvValue(match[2]);
    if (value === null || value === '') continue;
    out[match[1]] = value;
  }
  return out;
}

export interface AgentEnvLoadResult {
  /** 实际读取的路径（不存在时也返回，便于日志说明） */
  path: string;
  /** 本次真正注入的变量名（不含值） */
  applied: string[];
}

/**
 * 读取并注入 `process.env`。
 *
 * 只填空缺：终端里已显式设置的值优先，文件只补 GUI 启动缺失的那部分。
 * 文件不存在是正常情形（没配过本机凭据的用户），返回空结果而不是抛错。
 */
export async function loadAgentEnv(
  file: string = join(homedir(), '.zhshield', 'agent-env.sh'),
): Promise<AgentEnvLoadResult> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { path: file, applied: [] };
    throw err;
  }
  const vars = parseAgentEnv(text);
  const applied: string[] = [];
  for (const [key, value] of Object.entries(vars)) {
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    process.env[key] = value;
    applied.push(key);
  }
  return { path: file, applied };
}
