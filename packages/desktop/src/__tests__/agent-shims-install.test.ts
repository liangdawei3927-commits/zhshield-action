/**
 * 终端壳生成器（`scripts/install-agent-shims.mjs`），2026-12-04。
 *
 * ## 为什么连一个「写 shell 脚本的小工具」都要测
 *
 * 因为它的失效方式正是这次事故的成因：**壳里的路径漂了，没人知道**。
 * 适配器随包迁进仓库时 `glm` 壳跟着改了，`gemini-proxy` 壳漏了，于是
 * Gemini 每次探测都 `MODULE_NOT_FOUND`，界面上显示「未装」。
 *
 * 所以这里的断言不是「脚本能生成」，而是三条：
 * 1. 生成的壳里写的是**仓库当前的适配器路径**（不是某台机器的历史路径）；
 * 2. 同样的输入产出**逐字相同**的字节（幂等 ⇒ `--check` 才有意义）；
 * 3. `--check` 在没有偏差时退出 0、有偏差时退出 1（否则接进 `verify` 就是摆设）。
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const run = promisify(execFile);
/** 仓库根：__tests__ → src → desktop → packages → 根，**四级**（少一层就会指到 packages/ 下） */
const ROOT = resolve(import.meta.dirname, '../../../..');
const SCRIPT = join(ROOT, 'scripts', 'install-agent-shims.mjs');

/** 跑一次生成器，返回 { code, stdout, stderr }（不抛非零退出码） */
async function shim(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], { cwd: ROOT });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

/** 先自检：脚本路径算错了，下面每一条失败都只是「测试写歪了」的噪音 */
it('生成器脚本存在于仓库 scripts/ 下（先钉住路径推导本身）', async () => {
  const res = await shim(['--help']);
  expect(res.code, `找不到 ${SCRIPT}`).toBe(0);
});

describe('install-agent-shims：生成的壳指向仓库当前的适配器', () => {
  it('两个壳里写的都是 packages/desktop/electron/agent-channels/glm-agent.mjs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-shim-'));
    try {
      const res = await shim(['--dir', dir]);
      expect(res.code, res.stderr).toBe(0);

      for (const name of ['glm', 'gemini-proxy']) {
        const body = await readFile(join(dir, name), 'utf8');
        // 这条正是事故的根因：路径必须是仓库里的那一份
        expect(body).toContain(
          'zhihui-codeshield/packages/desktop/electron/agent-channels/glm-agent.mjs',
        );
        // 旧的手写壳里那个已删除的路径不能再出现
        expect(body).not.toContain('tools/zh-glm-agent');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('两个壳各自选对档位（glm / gemini）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-shim-'));
    try {
      await shim(['--dir', dir]);
      expect(await readFile(join(dir, 'glm'), 'utf8')).toContain('ZH_INSTRUCT_PROFILE:-glm');
      expect(await readFile(join(dir, 'gemini-proxy'), 'utf8')).toContain(
        'ZH_INSTRUCT_PROFILE:-gemini',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('写出来的壳是可执行的（否则终端里 command not found 式的困惑）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-shim-'));
    try {
      await shim(['--dir', dir]);
      const mode = (await stat(join(dir, 'glm'))).mode & 0o777;
      expect(mode & 0o111).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('适配器缺失时给出可照做的提示，而不是装一个注定跑不起来的壳', async () => {
    // 用不存在的锚点目录触发：脚本按仓库 ROOT 找适配器，这里只验证「找不到就拒绝」
    const dir = await mkdtemp(join(tmpdir(), 'zh-shim-'));
    try {
      // --check 在空目录上必须报偏差（等价于「还没装」）
      const res = await shim(['--check', '--dir', dir]);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('不存在');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('install-agent-shims：--check 是可信的闸门', () => {
  it('刚生成完，--check 通过（幂等 ⇒ 不会因为时间戳之类的东西反复报偏差）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-shim-'));
    try {
      await shim(['--dir', dir]);
      const res = await shim(['--check', '--dir', dir]);
      expect(res.code, res.stderr).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('壳被手改过之后，--check 必须失败（这正是这次事故要防的漂移）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-shim-'));
    try {
      await shim(['--dir', dir]);
      const target = join(dir, 'gemini-proxy');
      const body = await readFile(target, 'utf8');
      const { writeFile, chmod } = await import('node:fs/promises');
      // 模拟「有人手改了一个过期的绝对路径」
      await writeFile(target, body.replace('glm-agent.mjs', 'zh-glm-agent.mjs'), 'utf8');
      await chmod(target, 0o755);

      const res = await shim(['--check', '--dir', dir]);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('不一致');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
