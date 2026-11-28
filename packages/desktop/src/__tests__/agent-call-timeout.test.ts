/**
 * 单次发言的超时与「断了能不能接上」。
 *
 * 用户报的真问题：在群聊里让 Agent 写文档，180s 超时被掐断，之后接不上。
 * 这里锁三件事：
 * 1. 写档放宽到 10 分钟（讨论档不动）
 * 2. 超时文案必须告诉用户「会话仍在、回复继续」—— 否则用户以为整轮白跑
 * 3. spawn 失败（进程没起来）不能落一个不存在的会话 id，否则下一轮 resume 必失败
 */
import { describe, expect, it } from 'vitest';
import {
  CALL_TIMEOUT_MS,
  WRITE_CALL_TIMEOUT_MS,
  callTimeoutMs,
  finishChannelRun,
} from '../../electron/agent-channels/types';

describe('按档位选超时', () => {
  it('讨论档 / 未填档位保持 180s，不偷偷放宽', () => {
    expect(callTimeoutMs(undefined)).toBe(CALL_TIMEOUT_MS);
    expect(callTimeoutMs('discuss')).toBe(CALL_TIMEOUT_MS);
  });

  it('写档（docs / code / all）放宽到 600s：写文件必然超过 3 分钟', () => {
    for (const p of ['docs', 'code', 'all'] as const) {
      expect(callTimeoutMs(p)).toBe(WRITE_CALL_TIMEOUT_MS);
    }
  });
});

/** 直接驱动收尾逻辑，不起子进程 */
function run(
  raw: { code: number | null; stdout?: string; stderr?: string; timedOut: boolean; spawnError?: Error },
  sessionId: string | null,
) {
  return finishChannelRun({
    raw: { stdout: '', stderr: '', ...raw },
    state: null,
    read: () => ({ text: '', sessionId, costUsd: 0 }),
    bin: 'claude',
    label: 'Claude',
    envVar: 'ZH_AGENT_BIN',
    timeoutMs: WRITE_CALL_TIMEOUT_MS,
  });
}

describe('超时后的文案与续聊钥匙', () => {
  it('会话还在时明说「回复继续可从断点接着做」', async () => {
    const r = await run({ code: null, timedOut: true }, 'uuid-1');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('响应超时（600s）');
    expect(r.error).toContain('回复「继续」');
    // 钥匙必须原样带回：它决定下一轮能不能 resume
    expect(r.sessionId).toBe('uuid-1');
  });

  it('没有会话 id 时不承诺「会话仍在」（首轮就失败时它确实不在）', async () => {
    const r = await run({ code: null, timedOut: true }, null);
    expect(r.error).not.toContain('会话仍在');
  });

  it('spawn 失败 → 会话 id 置空：进程都没起来，那个 id 不存在', async () => {
    const r = await run({ code: null, timedOut: false, spawnError: new Error('ENOENT') }, 'uuid-2');
    expect(r.ok).toBe(false);
    expect(r.sessionId).toBeNull();
  });
});
