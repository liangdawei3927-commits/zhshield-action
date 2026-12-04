#!/usr/bin/env node
/**
 * 安装 / 校验两个终端壳：`glm` 与 `gemini-proxy`。
 *
 * ## 为什么壳必须由脚本生成，不能手写
 *
 * 这两个壳的唯一职责是「在终端里手动跑一次自带适配器」，而适配器的路径在仓库里。
 * 手写壳把那个路径硬编码成绝对路径 —— 于是适配器一挪位置（2026-12-04 随包迁进
 * `packages/desktop/electron/agent-channels/` 那次），壳就指向一个已删除的文件。
 *
 * 后果比「命令报错」严重得多：应用内的 Gemini 通道当时默认走 PATH 里的
 * `gemini-proxy`，于是每次探测都是「进程起来了 → MODULE_NOT_FOUND → 退出码 1」，
 * 界面上显示「Gemini 未装」—— 用户会去重装一个本来就装好的 CLI。
 *
 * 现在应用已不依赖这两个壳（见 `instruct-agent.ts`），壳只剩排查用途；
 * 但仍由本脚本从**仓库内的单一事实源**生成，避免再出现「路径漂了没人知道」。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/install-agent-shims.mjs            # 写入 ~/.local/bin
 * node scripts/install-agent-shims.mjs --check    # 只校验，不一致就 exit 1
 * node scripts/install-agent-shims.mjs --dry-run  # 打印将写入的内容
 * node scripts/install-agent-shims.mjs --dir /tmp/shim
 * ```
 *
 * `--check` 是给 CI / `pnpm verify` 用的：它把「壳与仓库事实源不一致」变成一条
 * 可断言的失败，而不是等人某天发现终端里的命令跑不起来了才知道。
 */
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
/** 适配器在仓库里的唯一位置（与 `resolveInstructAgentPath` 的开发态落点一致） */
const ADAPTER = join(ROOT, 'packages', 'desktop', 'electron', 'agent-channels', 'glm-agent.mjs');

/**
 * 一个壳的规格。
 *
 * `profileEnv` 写的是「这个成员默认怎么连」：它是成员语义，不是机器布局。
 * 应用内已经用 `instructProfileEnv()` 给出同样的缺省值，这里再写一遍是为了
 * 让**终端里手动跑**与**应用内跑**得到同一个结果 —— 否则「终端里好的、
 * 应用里不对」会变成又一个难查的差异。
 */
const SHIMS = [
  {
    name: 'glm',
    profile: 'glm',
    summary: 'GLM 直连适配器（智谱 / 任意 OpenAI 兼容端点）',
    env: {
      ZHIPU_BASE_URL: 'http://127.0.0.1:9182/v1',
      ZHIPU_API_KEY: 'sk-local-placeholder',
      ZHIPU_MODEL: 'glm-5p3-max',
    },
    nodeEnv: 'ZH_GLM_NODE',
  },
  {
    name: 'gemini-proxy',
    profile: 'gemini',
    summary: 'Gemini 成员的代理档：直连本地 9182，免 VPN',
    env: {
      GEMINI_PROXY_BASE_URL: 'http://127.0.0.1:9182/v1',
      GEMINI_PROXY_API_KEY: 'sk-local-placeholder',
      GEMINI_PROXY_MODEL: 'gemini-4-carbon',
    },
    nodeEnv: 'ZH_GLM_NODE',
  },
];

/** 生成一个壳的完整内容（幂等：同样的输入永远得到逐字相同的字节） */
export function renderShim(spec) {
  const envLines = Object.entries({
    ZH_INSTRUCT_PROFILE: spec.profile,
    ...spec.env,
  })
    .map(([k, v]) => `export ${k}="\${${k}:-${v}}"`)
    .join('\n');

  return `#!/bin/sh
# ${spec.summary}
# 由 scripts/install-agent-shims.mjs 生成 —— 不要手改，改模板后重跑一次。
#
# 契约与 gemini/claude 同构：
#   ${spec.name} -p <prompt> [--resume id | --session-id id] [--model m]
#     --output-format stream-json [--approval-mode plan|auto_edit]
#
# 这个壳只服务于终端排查。应用内的同名成员**不经过它**：码盾自己定位适配器、
# 用 Electron 自带的 node 起（见 packages/desktop/electron/agent-channels/instruct-agent.ts）。
${envLines}

ADAPTER="${ADAPTER}"
if [ ! -f "$ADAPTER" ]; then
  echo "找不到适配器：$ADAPTER" >&2
  echo "仓库可能被移动过。在本仓库根目录重跑：node scripts/install-agent-shims.mjs" >&2
  exit 1
fi

NODE_BIN="\${${spec.nodeEnv}:-}"
if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "找不到可用的 node。请装 Node >= 20，或用 ${spec.nodeEnv}=<路径> 指定。" >&2
  exit 1
fi

exec "$NODE_BIN" "$ADAPTER" "$@"
`;
}

/** 读现有文件（不存在返回 null），用于比对 */
async function readIfExists(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const out = { check: false, dryRun: false, dir: join(homedir(), '.local', 'bin') };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--dir') out.dir = argv[(i += 1)] ?? out.dir;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node scripts/install-agent-shims.mjs [--check] [--dry-run] [--dir <path>]');
      process.exit(0);
    }
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!existsSync(ADAPTER)) {
    // 装一个必定跑不起来的壳毫无意义：先把「事实源缺了」说清楚
    console.error(`找不到适配器：${ADAPTER}`);
    console.error('仓库可能不完整，先确认 packages/desktop/electron/agent-channels/glm-agent.mjs 存在。');
    process.exit(2);
  }

  const drift = [];
  for (const spec of SHIMS) {
    const target = join(opts.dir, spec.name);
    const wanted = renderShim(spec);
    const current = await readIfExists(target);

    if (current === wanted) {
      console.log(`✓ ${target} 已是最新`);
      continue;
    }

    if (opts.check) {
      drift.push({ target, exists: current !== null });
      console.error(current === null ? `✗ ${target} 不存在` : `✗ ${target} 与仓库模板不一致`);
      continue;
    }

    if (opts.dryRun) {
      console.log(`--- 将写入 ${target} ---`);
      console.log(wanted);
      continue;
    }

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, wanted, { encoding: 'utf8' });
    // 写入后必须重新 chmod：writeFile 的 mode 只对新文件生效
    await chmod(target, 0o755);
    console.log(current === null ? `+ 已创建 ${target}` : `~ 已更新 ${target}`);
  }

  if (drift.length > 0) {
    console.error('\n壳与仓库模板不一致。在仓库根目录重跑：node scripts/install-agent-shims.mjs');
    process.exit(1);
  }
}

/** 只有当本文件被直接执行时才跑 main：被 import 进来时（单测）不该有副作用 */
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);

if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}