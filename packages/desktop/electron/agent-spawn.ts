/**
 * 子进程调用基座（agent-spawn.ts）— 主进程侧，供 Agent 通道复用。
 *
 * ## 为什么单独抽出来
 *
 * 五家厂商通道（claude / codex / gemini / opencode / cursor）的差别只在
 * **怎么解释输出**，而不在怎么起进程：超时保护、stdout/stderr 分离收集、
 * AbortSignal 联动、错误归类，全都一样。
 *
 * 各写一份的结果是重构门禁实测到 3 处 duplicated-code —— 更要紧的是
 * 超时时间、kill 信号这类「改一处忘另一处」的隐患：曾经两家 120s、
 * 另一家 180s 分头硬编码，调参必然漏掉一个。
 *
 * ## 设计边界
 *
 * 本模块**只管进程生命周期**，不解析输出、不判断业务成败。
 * 「退出码 0 但正文为空算不算失败」这类判断属于调用方（各家通道的口径不同），
 * 塞进来会让这里变成又一个需要分叉的抽象。
 */
import { spawn } from 'node:child_process';
import type { SpawnBase } from './agent-channels/types';

export interface RunChildOptions extends SpawnBase {
  /** 追加/覆盖的环境变量（不改 process.env 本身，只作用于本子进程） */
  env?: Record<string, string>;
  /** 超时毫秒数：到点 SIGKILL 并标记 timedOut */
  timeoutMs: number;
  /** 每次收到 stdout 片段时回调（流式解析靠它） */
  onStdout?: (chunk: string) => void;
  /**
   * 额外保留 stdout 的**原始字节**（`result.stdoutBuffer`）。
   *
   * Agent 通道的输出一律是 UTF-8 文本，不需要它；但改动账本会用 `git show`
   * 取文件原文 —— 那里可能是二进制（图片、字体、`.db`），按字符串往返一次
   * 必然损坏，而撤销会报告"成功"。只有这类字节级调用才置 true。
   */
  keepRawStdout?: boolean;
}

export interface RunChildResult {
  /** 退出码；被信号杀死或超时时为 null */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** spawn 本身失败（命令不存在、无执行权限等） */
  spawnError?: Error;
  /** `keepRawStdout` 为 true 时的原始 stdout；否则 undefined */
  stdoutBuffer?: Buffer;
}

/**
 * 当前进程起过的子进程组：应用退出时统一清理。
 *
 * 只记 PID，不记句柄：`process.once('exit')` 里只能做同步操作，
 * 而句柄在 finish 里会被释放。按 PID 杀进程组是同步的，够用。
 */
const activeGroups = new Set<number>();

/**
 * 杀整个进程组，而不只是直接子进程。
 *
 * OpenCode / Claude 这类 CLI 会再拉起 MCP server 等孙进程；只杀直接子进程
 * 会留下一串孤儿，后续调用继续被它们拖住 —— 2026-12-05 实测一条
 * `opencode run` 和它的 `zhshield-mcp.js` 挂了 6 小时 23 分。
 *
 * 子进程以 `detached: true` 起，PID 就是进程组 id，故 `-pid` 能一次清掉。
 * 非 POSIX 平台没有这个语义，退回直接杀子进程。
 */
function killProcessGroup(pid: number): void {
  if (pid <= 0) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {
      /* 进程组可能已退出，退回单进程 */
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* 已退出 */
  }
}

// 应用正常退出/被信号杀掉时，把还在跑的 CLI 与其孙进程一起带走。
process.once('exit', () => {
  for (const pid of activeGroups) killProcessGroup(pid);
});

/**
 * 启动子进程并收集输出。
 *
 * stdout/stderr **分开收集**：CLI 的告警（如计费提示）会混进 stdout，
 * 把它们当台词展示会让人困惑，所以失败时用 stderr 说明原因、
 * stdout 单独留给正文（与既有群聊通道一致）。
 */
export function runChild(opts: RunChildOptions): Promise<RunChildResult> {
  return new Promise((resolve) => {
    const out = makeStreamCollector(opts.keepRawStdout === true);
    let timedOut = false;
    let settled = false;
    // 用 const 存句柄：finish 里要 clearTimeout，故先声明再赋值需用闭包捕获
    const timerRef: { current?: ReturnType<typeof setTimeout> } = {};
    // 同样用 ref 存 PID：spawn 在 finish 之后才赋值，闭包读取不能依赖赋值时序
    const pidRef: { current: number } = { current: 0 };

    const finish = (r: RunChildResult) => {
      if (settled) return;
      settled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (pidRef.current > 0) activeGroups.delete(pidRef.current);
      // 字节副本在这里补，而不是每条返回路径各写一遍 —— 漏一条就是「同一次调用
      // 有的分支拿得到原文、有的拿不到」这种只在撤销时才暴露的差异
      resolve(out.attachRaw(r));
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(opts.bin, opts.args, {
        cwd: opts.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: opts.signal,
        // 独立进程组：超时/退出时按 -pid 一次清掉 CLI 拉起的 MCP 孙进程。
        // Windows 的 detached 是「开新控制台」，语义不同，故只在 POSIX 用。
        detached: process.platform !== 'win32',
        // 只给本子进程追加变量：改 process.env 会漏给同进程的其他 spawn，
        // 而 GEMINI_CLI_TRUST_WORKSPACE 这种开关一旦全局生效就收不回来了
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
      });
    } catch (err) {
      const spawnError = err instanceof Error ? err : new Error(String(err));
      return finish({ code: null, stdout: '', stderr: '', timedOut: false, spawnError });
    }

    pidRef.current = child.pid ?? 0;
    if (pidRef.current > 0) activeGroups.add(pidRef.current);

    // spawn 的 signal 选项只杀直接子进程；这里再补一刀进程组，
    // 否则用户点「停止」后，CLI 拉起的 MCP server 仍会留在后台。
    opts.signal?.addEventListener('abort', () => killProcessGroup(pidRef.current), { once: true });
    if (opts.signal?.aborted) killProcessGroup(pidRef.current);

    timerRef.current = setTimeout(() => {
      timedOut = true;
      killProcessGroup(pidRef.current);
      finish({ code: null, ...out.text(), timedOut: true });
    }, opts.timeoutMs);

    child.stdout?.on('data', (b: Buffer) => out.onStdout(b, opts.onStdout));
    child.stderr?.on('data', (b: Buffer) => out.onStderr(b));

    child.on('error', (err) => {
      // 超时也会触发 error（SIGKILL 后），此时已有结论，不覆盖
      if (timedOut) return;
      killProcessGroup(pidRef.current);
      const spawnError = err instanceof Error ? err : new Error(String(err));
      finish({ code: null, ...out.text(), timedOut: false, spawnError });
    });

    child.on('close', (code) => {
      if (timedOut) return;
      // 正常退出也要清孙进程：CLI 先退出、MCP server 后挂住是实测过的形态
      killProcessGroup(pidRef.current);
      finish({ code, ...out.text(), timedOut: false });
    });
  });
}

/**
 * stdout / stderr 的累积器：文本给 Agent 通道，字节给需要原文的调用方。
 *
 * 抽成独立对象是为了让 `runChild` 只留"进程生命周期"一条主线；两条流各自的
 * 累积规则（尤其 `keepRawStdout` 这个开关）不该占在生命周期代码里。
 */
function makeStreamCollector(keepRaw: boolean) {
  let stdout = '';
  let stderr = '';
  // 只有调用方要求时才累计字节：文本通道多存一份 Buffer 是纯浪费
  const chunks: Buffer[] | null = keepRaw ? [] : null;

  return {
    onStdout(b: Buffer, cb?: (chunk: string) => void): void {
      chunks?.push(b);
      const chunk = b.toString('utf-8');
      stdout += chunk;
      cb?.(chunk);
    },
    onStderr(b: Buffer): void {
      stderr += b.toString('utf-8');
    },
    /** 当前文本快照（spread 进 `RunChildResult`） */
    text(): { stdout: string; stderr: string } {
      return { stdout, stderr };
    },
    /** 补上字节副本；未开启则原样返回 */
    attachRaw(r: RunChildResult): RunChildResult {
      return chunks ? { ...r, stdoutBuffer: Buffer.concat(chunks) } : r;
    },
  };
}
