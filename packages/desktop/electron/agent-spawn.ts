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
}

export interface RunChildResult {
  /** 退出码；被信号杀死或超时时为 null */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** spawn 本身失败（命令不存在、无执行权限等） */
  spawnError?: Error;
}

/**
 * 启动子进程并收集输出。
 *
 * stdout/stderr **分开收集**：CLI 的告警（如计费提示）会混进 stdout，
 * 把它们当台词展示会让人困惑，所以失败时用 stderr 说明原因、
 * stdout 单独留给正文（与既有群聊通道一致）。
 */
export function runChild(opts: RunChildOptions): Promise<RunChildResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    // 用 const 存句柄：finish 里要 clearTimeout，故先声明再赋值需用闭包捕获
    const timerRef: { current?: ReturnType<typeof setTimeout> } = {};

    const finish = (r: RunChildResult) => {
      if (settled) return;
      settled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      resolve(r);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(opts.bin, opts.args, {
        cwd: opts.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: opts.signal,
        // 只给本子进程追加变量：改 process.env 会漏给同进程的其他 spawn，
        // 而 GEMINI_CLI_TRUST_WORKSPACE 这种开关一旦全局生效就收不回来了
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
      });
    } catch (err) {
      const spawnError = err instanceof Error ? err : new Error(String(err));
      return finish({ code: null, stdout: '', stderr: '', timedOut: false, spawnError });
    }

    timerRef.current = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 进程可能已退出 */
      }
      finish({ code: null, stdout, stderr, timedOut: true });
    }, opts.timeoutMs);

    child.stdout?.on('data', (b: Buffer) => {
      const chunk = b.toString('utf-8');
      stdout += chunk;
      opts.onStdout?.(chunk);
    });
    child.stderr?.on('data', (b: Buffer) => {
      stderr += b.toString('utf-8');
    });

    child.on('error', (err) => {
      // 超时也会触发 error（SIGKILL 后），此时已有结论，不覆盖
      if (timedOut) return;
      const spawnError = err instanceof Error ? err : new Error(String(err));
      finish({ code: null, stdout, stderr, timedOut: false, spawnError });
    });

    child.on('close', (code) => {
      if (timedOut) return;
      finish({ code, stdout, stderr, timedOut: false });
    });
  });
}
