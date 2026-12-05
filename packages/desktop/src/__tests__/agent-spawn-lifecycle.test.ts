/**
 * 子进程生命周期回归：超时/正常退出后，CLI 拉起的孙进程也必须消失。
 *
 * 2026-12-05 的事故：OpenCode 模型已经回答完，但 `opencode run` 等 MCP 子进程
 * 永不退出；应用只 kill 直接子进程，结果一条 opencode + 一条
 * zhshield-mcp.js 挂了 6 小时 23 分，后续每轮都撞 180s 超时。
 *
 * 这些用例故意用「父进程再拉一个 sleep 子进程」的假 CLI，不依赖任何厂商。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runChild } from '../../electron/agent-spawn';
import { finishChannelRun } from '../../electron/agent-channels/types';

function isAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForDead(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isAlive(pid);
}

async function readPids(file: string): Promise<{ parent: number; child: number }> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(file, 'utf-8')) as { parent: number; child: number };
    } catch {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  throw new Error('假 CLI 没有写出 pid 文件');
}

const HOLD_SCRIPT = `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(process.argv[1], JSON.stringify({ parent: process.pid, child: kid.pid }));
setInterval(() => {}, 1000);
`;

const EXIT_SCRIPT = `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(process.argv[1], JSON.stringify({ parent: process.pid, child: kid.pid }));
process.exit(0);
`;

describe('runChild：进程树清理', () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('超时后父进程与孙进程都被杀掉', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zh-spawn-timeout-'));
    const pidFile = join(dir, 'pids.json');
    const r = await runChild({
      bin: process.execPath,
      args: ['-e', HOLD_SCRIPT, pidFile],
      // 给 Node 启动 + 拉起孙进程 + 写文件留足时间，否则测到的是「还没开始就被杀」
      timeoutMs: 1_500,
    });
    expect(r.timedOut).toBe(true);
    const pids = await readPids(pidFile);
    expect(await waitForDead(pids.parent)).toBe(true);
    expect(await waitForDead(pids.child)).toBe(true);
  });

  it('父进程正常退出后，仍挂在进程组里的孙进程也被收掉', async () => {
    dir = await mkdtemp(join(tmpdir(), 'zh-spawn-close-'));
    const pidFile = join(dir, 'pids.json');
    const r = await runChild({
      bin: process.execPath,
      args: ['-e', EXIT_SCRIPT, pidFile],
      timeoutMs: 5_000,
    });
    expect(r.timedOut).toBe(false);
    expect(r.code).toBe(0);
    const pids = await readPids(pidFile);
    expect(await waitForDead(pids.child)).toBe(true);
  });
});

describe('finishChannelRun：完成但进程没退', () => {
  it('有完成信号 + 正文时按成功收尾，不再报超时', async () => {
    const r = await finishChannelRun({
      raw: { code: null, stdout: '', stderr: '', timedOut: true },
      state: { stepsFinished: 1 },
      read: () => ({ text: '已经说完的回答', sessionId: 'ses_1', costUsd: 0, tokens: 12 }),
      isComplete: (s: { stepsFinished: number }) => s.stepsFinished > 0,
      bin: 'opencode',
      label: 'OpenCode',
      envVar: 'ZH_OPENCODE_BIN',
      timeoutMs: 180_000,
    });
    expect(r.ok).toBe(true);
    expect(r.text).toBe('已经说完的回答');
    expect(r.sessionId).toBe('ses_1');
  });

  it('没有完成信号、没有正文时仍判超时', async () => {
    const r = await finishChannelRun({
      raw: { code: null, stdout: '', stderr: '', timedOut: true },
      state: { stepsFinished: 0 },
      read: () => ({ text: '', sessionId: 'ses_1', costUsd: 0 }),
      isComplete: (s: { stepsFinished: number }) => s.stepsFinished > 0,
      bin: 'opencode',
      label: 'OpenCode',
      envVar: 'ZH_OPENCODE_BIN',
      timeoutMs: 180_000,
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('响应超时（180s）');
  });
});
