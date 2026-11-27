/** 日志级别：由低到高为 debug < info < warn < error，用于按阈值过滤输出 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/**
 * 日志输出流。
 *
 * 默认 `stdout` 保持既有行为不变。需要 `stderr` 的场景：CLI 在 `--format json|sarif`
 * 下把结构化结果写 stdout，此时任何 info 日志混进 stdout 都会让产物不是合法 JSON ——
 * 实测 `zhshield accept --format json` 的 stdout 以
 * `2026-... [Pipeline] SOP 规则已加载: ...` 开头，`JSON.parse` 直接失败
 * （`Extra data: line 1 column 5`）。机器可读输出与人类日志必须走不同流。
 */
export type LogStream = 'stdout' | 'stderr';

export class Logger {
  private level: LogLevel;
  private prefix: string;
  private stream: LogStream;

  constructor(context: string, level: LogLevel = 'info', stream: LogStream = 'stdout') {
    this.level = level;
    this.prefix = `[${context}]`;
    this.stream = stream;
  }

  debug(message: string, ...args: unknown[]): void {
    if (LEVEL_ORDER[this.level] <= LEVEL_ORDER.debug) {
      console.debug(this.timestamp(), this.prefix, message, ...args);
    }
  }

  info(message: string, ...args: unknown[]): void {
    if (LEVEL_ORDER[this.level] <= LEVEL_ORDER.info) {
      // 走 stderr 时统一用 console.error：console.info 恒写 stdout，无法重定向
      if (this.stream === 'stderr') {
        console.error(this.timestamp(), this.prefix, message, ...args);
      } else {
        console.info(this.timestamp(), this.prefix, message, ...args);
      }
    }
  }

  warn(message: string, ...args: unknown[]): void {
    if (LEVEL_ORDER[this.level] <= LEVEL_ORDER.warn) {
      console.warn(this.timestamp(), this.prefix, message, ...args);
    }
  }

  error(message: string, ...args: unknown[]): void {
    if (LEVEL_ORDER[this.level] <= LEVEL_ORDER.error) {
      console.error(this.timestamp(), this.prefix, message, ...args);
    }
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  /** 切换输出流（构造后调整用；已产出的日志不受影响） */
  setStream(stream: LogStream): void {
    this.stream = stream;
  }

  private timestamp(): string {
    return new Date().toISOString();
  }
}
