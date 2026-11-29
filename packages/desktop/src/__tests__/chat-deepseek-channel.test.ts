/**
 * DeepSeek Harness 通道的守卫（参数构造 + 事件解析 + 死会话重开）。
 *
 * 每条断言都对应一处实测或文档里查明的、**写错会静默失效**的差异：
 *
 * 1. **`--session-id` 是「接管已存在会话」**，不能拿来预置新 id。
 *    传一个不存在的 id 会让这一家**每一轮都失败**，而用户看到的是
 *    「装坏了」——最难查的那类。
 * 2. **`text` 事件是累计全文**，当增量追加会让台词每步翻倍重复。
 * 3. **`thinking` 事件不属于台词**，误收会让界面先闪一段英文推理草稿。
 * 4. **必须带 `headless` 子命令**，裸跑 `dsh` 进 TUI，子进程里表现为挂到超时。
 *
 * 全部不发真实请求，纯解析与参数断言。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDeepseekArgs,
  consumeDeepseekEvent,
  deepseekPathEnv,
  deepseekText,
  emptyDeepseekState,
  looksLikeDeepseekAuthError,
  looksLikeDeepseekSilentExit,
  looksLikeDeepseekStaleSession,
  toDeepseekResult,
} from '../../electron/agent-channels/deepseek';
import { getChannel, PROVIDER_ORDER, verifyCommand } from '../../electron/agent-channels/registry';

describe('DeepSeek 通道：参数', () => {
  it('必须带 headless 子命令（裸跑 dsh 会进 TUI 挂到超时）', () => {
    const args = buildDeepseekArgs({ prompt: 'hi', sessionId: null });
    expect(args[0]).toBe('headless');
  });

  it('必须 --json（默认输出切不出会话 id 与用量）', () => {
    const args = buildDeepseekArgs({ prompt: 'hi', sessionId: null });
    expect(args).toContain('--json');
  });

  it('新会话不传 --session-id（它是「接管已存在会话」语义，预置 id 必失败）', () => {
    const args = buildDeepseekArgs({ prompt: 'hi', sessionId: null });
    expect(args).not.toContain('--session-id');
  });

  it('续聊传 --session-id <id>', () => {
    const args = buildDeepseekArgs({ prompt: 'hi', sessionId: 'session-abc' });
    const i = args.indexOf('--session-id');
    expect(i).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe('session-abc');
  });

  it('讨论档只读：read-only + approval never', () => {
    // approval 默认是 ask，子进程里没人能回答审批提示，会挂到超时
    const args = buildDeepseekArgs({ prompt: 'hi', sessionId: null, permission: 'discuss' });
    expect(args).toContain('read-only');
    expect(args).toContain('--approval-policy');
    expect(args[args.indexOf('--approval-policy') + 1]).toBe('never');
  });

  it('写档用 workspace-write，绝不用 danger-full-access', () => {
    const args = buildDeepseekArgs({ prompt: 'hi', sessionId: null, permission: 'code' });
    expect(args).toContain('workspace-write');
    expect(args).not.toContain('danger-full-access');
  });

  it('提示词必须最后（dsh 按位置参数收 task）', () => {
    const args = buildDeepseekArgs({ prompt: '这是任务', sessionId: 's1', permission: 'code' });
    expect(args[args.length - 1]).toBe('这是任务');
  });
});

describe('DeepSeek 通道：事件解析', () => {
  const feed = (lines: string[]): ReturnType<typeof emptyDeepseekState> => {
    const s = emptyDeepseekState();
    for (const l of lines) consumeDeepseekEvent(l, s);
    return s;
  };

  it('从 session 行接住会话 id（首轮只有这里能拿到）', () => {
    const s = feed(['{"type":"session","sessionId":"session-abc","cwd":"/tmp"}']);
    expect(s.sessionId).toBe('session-abc');
  });

  it('text 事件是累计全文：后一条覆盖前一条，不追加', () => {
    // 当增量处理会让台词每步翻倍重复，实测 dsh 给的就是全文
    const s = feed([
      '{"type":"text","text":"你"}',
      '{"type":"text","text":"你好"}',
      '{"type":"text","text":"你好，我在"}',
    ]);
    expect(deepseekText(s)).toBe('你好，我在');
  });

  it('thinking 事件不进台词', () => {
    const s = feed([
      '{"type":"thinking","text":"The user wants ..."}',
      '{"type":"text","text":"正式回答"}',
    ]);
    expect(deepseekText(s)).toBe('正式回答');
    expect(deepseekText(s)).not.toContain('The user wants');
  });

  it('终态 final.text 优先于 text 事件', () => {
    const s = feed([
      '{"type":"text","text":"中间态"}',
      '{"type":"final","sessionId":"session-abc","reason":{"kind":"completed"},"text":"最终态"}',
    ]);
    expect(deepseekText(s)).toBe('最终态');
  });

  it('step_end 的 token 累加（一次回答可能多个 step）', () => {
    const s = feed([
      '{"type":"status","phase":"step_end","usage":{"totalTokens":100}}',
      '{"type":"status","phase":"step_end","usage":{"totalTokens":50}}',
      '{"type":"status","phase":"step_start"}',
    ]);
    expect(s.tokens).toBe(150);
  });

  it('噪声行与非 JSON 行不该中断解析', () => {
    const s = feed(['不是 JSON', '', '{"type":"text","text":"ok"}']);
    expect(deepseekText(s)).toBe('ok');
  });
});

describe('DeepSeek 通道：结果判定', () => {
  it('正常完成 → ok', () => {
    const s = emptyDeepseekState('session-a');
    consumeDeepseekEvent(
      '{"type":"final","sessionId":"session-a","reason":{"kind":"completed"},"text":"答案"}',
      s,
    );
    const r = toDeepseekResult(s, null);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('答案');
    expect(r.sessionId).toBe('session-a');
  });

  it('final.reason 是 error → 失败，且把 CLI 原话带出来', () => {
    // 实测未配凭据时退出码为 0，但全篇只有 reason.kind === 'error'
    const s = emptyDeepseekState();
    consumeDeepseekEvent(
      '{"type":"final","sessionId":"session-a","reason":{"kind":"error","error":{"message":"No API key for provider: local","code":"PI_AI_ERROR"}},"text":""}',
      s,
    );
    const r = toDeepseekResult(s, null);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('No API key for provider');
  });
});

describe('DeepSeek 通道：死会话识别', () => {
  it('识别「会话不存在」原文', () => {
    // 实测原文：session "session-…" does not exist; omit --session-id to start a new Session
    expect(
      looksLikeDeepseekStaleSession(
        'session "session-0000" does not exist; omit --session-id to start a new Session',
      ),
    ).toBe(true);
  });

  it('普通失败不该被当成死会话（否则会白白丢掉上下文重开）', () => {
    expect(looksLikeDeepseekStaleSession('No API key for provider: local')).toBe(false);
    expect(looksLikeDeepseekStaleSession('响应超时')).toBe(false);
  });

  it('识别凭据/模型缺失', () => {
    expect(looksLikeDeepseekAuthError('No API key for provider: local')).toBe(true);
    expect(looksLikeDeepseekAuthError('PI_AI_ERROR: something')).toBe(true);
    expect(looksLikeDeepseekAuthError('UNKNOWN_MODEL: foo')).toBe(true);
    expect(looksLikeDeepseekAuthError('正常的一句话')).toBe(false);
  });
});

describe('DeepSeek 通道：静默退出与解释器 PATH', () => {
  it('识别「退出码 0 零输出」', () => {
    // 实测：dsh 在 Node 20 下 --version 与正常任务都是退出码 0、零输出
    expect(looksLikeDeepseekSilentExit('DeepSeek 退出码 0')).toBe(true);
    expect(looksLikeDeepseekSilentExit(undefined)).toBe(false);
    // 超时不该被当成静默退出（那是完全另一件事）
    expect(looksLikeDeepseekSilentExit('DeepSeek 响应超时（180s）')).toBe(false);
    expect(looksLikeDeepseekSilentExit('DeepSeek 退出码 1')).toBe(false);
  });

  it('PATH 归一：把「同时有 dsh 与 node」的目录提到最前', async () => {
    // 造一个真实存在的目录布局，避免拿本机环境当唯一判据
    const root = mkdtempSync(join(tmpdir(), 'zh-dsh-'));
    const oldNodeDir = join(root, 'node-v20', 'bin');
    const shimDir = join(root, 'node_modules', '.bin');
    const realDir = join(root, 'node-v24', 'bin');
    for (const d of [oldNodeDir, shimDir, realDir]) mkdirSync(d, { recursive: true });
    // 旧 node 在前；中间垫片只有 dsh 没有 node（要跳过）；真正的 dsh 与 node 同目录
    writeFileSync(join(oldNodeDir, 'node'), '');
    writeFileSync(join(shimDir, 'dsh'), '');
    writeFileSync(join(realDir, 'dsh'), '');
    writeFileSync(join(realDir, 'node'), '');

    const env = { PATH: [oldNodeDir, shimDir, realDir, '/usr/bin'].join(delimiter) };
    const patch = await deepseekPathEnv(env);
    expect(patch?.PATH).toBeDefined();
    // 必须跳到 realDir（有 dsh 也有 node），而不是停在垫片目录
    expect(patch?.PATH?.startsWith(realDir + delimiter)).toBe(true);
    expect(patch?.PATH?.endsWith(env.PATH)).toBe(true);
  });

  it('找不到匹配目录 / 已在最前时不改 PATH（不折腾用户环境）', async () => {
    expect(await deepseekPathEnv({ PATH: '/usr/bin:/bin' })).toBeUndefined();
    expect(await deepseekPathEnv({ PATH: '' })).toBeUndefined();
  });

  it('已在最前时不做无意义的改写（原地拼一遍也算「改」）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zh-dsh-front-'));
    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'dsh'), '');
    writeFileSync(join(binDir, 'node'), '');

    expect(await deepseekPathEnv({ PATH: [binDir, '/usr/bin'].join(delimiter) })).toBeUndefined();
  });

  it('只有 dsh 没有 node 的目录不选（那里 shebang 仍会解析到别处的 node）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zh-dsh-nonode-'));
    const lonelyDir = join(root, 'bin');
    mkdirSync(lonelyDir, { recursive: true });
    writeFileSync(join(lonelyDir, 'dsh'), '');

    expect(
      await deepseekPathEnv({ PATH: [lonelyDir, '/usr/bin'].join(delimiter) }),
    ).toBeUndefined();
  });

  it('ZH_DSH_BIN 指向的目录优先于 PATH 顺序', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zh-dsh-bin-'));
    const earlierDir = join(root, 'earlier');
    const overrideDir = join(root, 'override');
    for (const d of [earlierDir, overrideDir]) mkdirSync(d, { recursive: true });
    // 两个目录都齐备；PATH 里 earlier 在前，但 ZH_DSH_BIN 明确指向 override
    for (const d of [earlierDir, overrideDir]) {
      writeFileSync(join(d, 'dsh'), '');
      writeFileSync(join(d, 'node'), '');
    }

    const patch = await deepseekPathEnv({
      PATH: [earlierDir, overrideDir].join(delimiter),
      ZH_DSH_BIN: join(overrideDir, 'dsh'),
    });
    expect(patch?.PATH?.startsWith(overrideDir + delimiter)).toBe(true);
  });
});

describe('DeepSeek 通道：注册', () => {
  it('已注册且能取到', () => {
    expect(getChannel('deepseek')?.label).toBe('DeepSeek');
  });

  it('排在 PROVIDER_ORDER 里（否则 probeAll 探不到、界面上永远红灯）', () => {
    expect(PROVIDER_ORDER).toContain('deepseek');
  });

  it('全员失败时的验证命令指到 dsh', () => {
    expect(verifyCommand('deepseek')).toBe('dsh headless "hi"');
  });
});
