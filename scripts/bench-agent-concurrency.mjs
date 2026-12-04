#!/usr/bin/env node
/**
 * 多 Agent 并发内存基准（R8 C3）。
 *
 * ## 为什么需要它
 *
 * `runConcurrent` 对全部发言人 `Promise.all`，没有并发上限。本机 8GB，
 * 6 家同时拉起 CLI 是否 OOM / 大量换页没有数据；没有数据就不改行为。
 *
 * 脚本只做一件事：起 N 个同样的 CLI、发一句极短的提示、每 250ms 读一次
 * RSS，报告峰值与并发存活数。它不碰应用数据库与档案，跑完即退。
 *
 * ## 用法
 *
 *   node scripts/bench-agent-concurrency.mjs --n=6
 *   node scripts/bench-agent-concurrency.mjs --n=6 --bin=dsh --args='headless --json'
 *
 * 默认用 `dsh`：它是 Node CLI 形态里较重的一种，6 路并发足以回答
 * 「8GB 会不会顶不住」。换别家时把 `--bin/--args` 指过去即可。
 *
 * 注意：这会真实调用模型（虽然提示极短）。只想测进程基线时，用
 * `--args='--version'` 并去掉 `--prompt`。
 */
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const opts = {
  n: 6,
  bin: 'dsh',
  args: ['headless', '--json'],
  prompt: '只回复两个字：你好',
  timeoutMs: 180_000,
  intervalMs: 250,
};

for (const raw of process.argv.slice(2)) {
  const [key, ...rest] = raw.split('=');
  const value = rest.join('=');
  if (key === '--n') opts.n = Math.max(1, Number(value) || 1);
  else if (key === '--bin') opts.bin = value;
  else if (key === '--args') opts.args = value.split(' ').filter(Boolean);
  else if (key === '--prompt') opts.prompt = value;
  else if (key === '--timeout') opts.timeoutMs = Math.max(1_000, Number(value) * 1_000);
  else if (key === '--interval') opts.intervalMs = Math.max(50, Number(value));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 读一个进程的 RSS（KB）；进程已退或读不到时返回 null */
async function rssOf(pid) {
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'rss=', '-p', String(pid)]);
    const kb = Number(stdout.trim());
    return Number.isFinite(kb) ? kb : null;
  } catch {
    return null;
  }
}

const children = [];
for (let i = 0; i < opts.n; i += 1) {
  const child = spawn(opts.bin, [...opts.args, opts.prompt].filter(Boolean), {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const record = { id: i + 1, child, peakKb: 0, exited: false, code: null, bytes: 0 };
  child.stdout.on('data', (chunk) => {
    record.bytes += chunk.length;
  });
  child.stderr.on('data', (chunk) => {
    record.bytes += chunk.length;
  });
  child.on('exit', (code) => {
    record.exited = true;
    record.code = code;
  });
  children.push(record);
}

const started = Date.now();
let totalPeakKb = 0;
let alivePeak = 0;

while (Date.now() - started < opts.timeoutMs && children.some((c) => !c.exited)) {
  let alive = 0;
  let sum = 0;
  const readings = await Promise.all(
    children.map((c) => (c.exited ? null : rssOf(c.child.pid))),
  );
  for (let i = 0; i < children.length; i += 1) {
    const kb = readings[i];
    if (kb === null) continue;
    alive += 1;
    sum += kb;
    children[i].peakKb = Math.max(children[i].peakKb, kb);
  }
  if (alive > 0) {
    alivePeak = Math.max(alivePeak, alive);
    totalPeakKb = Math.max(totalPeakKb, sum);
  }
  await sleep(opts.intervalMs);
}

// 超时未退的进程收掉：先 TERM，再 KILL，避免留在后台
for (const c of children) {
  if (!c.exited) c.child.kill('SIGTERM');
}
await sleep(1_000);
for (const c of children) {
  if (!c.exited) c.child.kill('SIGKILL');
}
await Promise.all(
  children.map(
    (c) =>
      new Promise((resolve) => {
        if (c.exited) resolve();
        else c.child.on('exit', resolve);
      }),
  ),
);

const mb = (kb) => (kb / 1024).toFixed(0);
console.log(`并发数：${opts.n}    命令：${opts.bin} ${opts.args.join(' ')}`);
console.log(`墙钟：${((Date.now() - started) / 1000).toFixed(1)}s    峰值并发存活：${alivePeak}`);
console.log('进程峰值 RSS：');
for (const c of children) {
  const status = c.exited ? `exit ${c.code}` : '仍有存活';
  console.log(`  #${c.id}  ${mb(c.peakKb)} MB  ${status}  输出 ${c.bytes} B`);
}
console.log(`合计峰值 RSS：${mb(totalPeakKb)} MB`);
