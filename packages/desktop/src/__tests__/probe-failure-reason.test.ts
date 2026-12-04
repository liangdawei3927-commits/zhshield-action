/**
 * 探测失败要说清原因（`probeByVersion` / `describeProbeFailure`），2026-12-04。
 *
 * ## 守的是什么
 *
 * 真实事故：`~/.local/bin/gemini-proxy` 这个壳指向了已删除的适配器。spawn
 * 是**成功**的（不是 ENOENT），进程随后抛 `MODULE_NOT_FOUND` 退出 1。
 * 当时 `probeByVersion` 在退出码非 0 时只回 `{ available: false }`，
 * `detail` 取的是 **stdout** 首行（空），失败原因完全被丢掉 ——
 * 界面上只剩一个橙点写「未装」。
 *
 * 用户据此会去重装一个本来就装好的 CLI。这条「错话比报错更贵」的教训，
 * 在这里固化成断言：退出码非 0 时必须把进程自己说的那句话带出来。
 */
import { describe, expect, it } from 'vitest';
import { describeProbeFailure, firstNonEmptyLine } from '../../electron/agent-channels/types';

describe('firstNonEmptyLine：取第一条有内容的行', () => {
  it('跳过开头的空行（子进程输出常有前导换行）', () => {
    expect(firstNonEmptyLine('\n\n  Error: boom  \n第二行')).toBe('Error: boom');
  });

  it('全空白时给空串，不是原文', () => {
    expect(firstNonEmptyLine('   \n\t\n')).toBe('');
  });
});

describe('describeProbeFailure：退出码非 0 时把 stderr 带出来', () => {
  it('stderr 优先 —— CLI 的失败原因几乎都写在这一侧', () => {
    const msg = describeProbeFailure(
      '/x/gemini-proxy',
      1,
      "Error: Cannot find module '/Users/me/tools/zh-glm-agent/zh-glm-agent.mjs'\n    at Module._resolveFilename",
      '',
    );
    // 这两样缺一不可：是哪条命令、它说了什么
    expect(msg).toContain('/x/gemini-proxy');
    expect(msg).toContain('退出码 1');
    expect(msg).toContain('Cannot find module');
    // 只取首行：10KB 的堆栈塞进界面会把气泡撑爆
    expect(msg).not.toContain('Module._resolveFilename');
  });

  it('stderr 为空时回落到 stdout（有的壳把错误 echo 到 stdout）', () => {
    const msg = describeProbeFailure('dsh', 2, '', 'no api key configured\n');
    expect(msg).toContain('退出码 2');
    expect(msg).toContain('no api key configured');
  });

  it('两边都没有输出时说「没有任何输出」，而不是留一个空原因', () => {
    const msg = describeProbeFailure('ghost', 127, '', '   ');
    expect(msg).toContain('退出码 127');
    expect(msg).toContain('没有任何输出');
  });

  it('被信号杀掉（code 为 null）时说成「被信号中止」，不说「退出码 null」', () => {
    const msg = describeProbeFailure('killed', null, 'SIGKILL', '');
    expect(msg).toContain('被信号中止');
    expect(msg).not.toContain('退出码 null');
  });

  it('超长首行要截断：一行 10KB 的 API 回显不该整段进气泡', () => {
    const msg = describeProbeFailure('big', 1, `${'x'.repeat(5000)}`, '');
    expect(msg.length).toBeLessThan(400);
    expect(msg.endsWith('…')).toBe(true);
  });
});
