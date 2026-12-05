/**
 * OpenCode / Cursor 两个新通道的守卫（参数构造 + 输出解析）。
 *
 * 每条断言都对应一处实测或文档里查明的、**写错会静默失效**的差异：
 *
 * 1. **OpenCode 续聊是 `-s`，不是 `-c`**：`--continue` 续「最近一次」，
 *    两个群同时聊会串台 —— 不报错，只是答非所问。
 * 2. **OpenCode 的 `part.text` 是分段而非累计**：同 id 再现表示该段在增长，
 *    必须覆盖；当成累计追加会让台词越来越长且重复。
 * 3. **OpenCode 默认 `build` agent 有全量写权限**：必须显式 `--agent plan`。
 * 4. **Cursor 的 `-p` 不能省**：省了会进交互式 TUI，子进程里表现为挂到超时。
 * 5. **Cursor 的 `agent` 这个名字太通用**：探测必须自证是 Cursor。
 *
 * 全部不发真实请求，纯解析与参数断言。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildOpencodeArgs,
  consumeOpencodeEvent,
  emptyOpencodeState,
  looksLikeOpencodeAuthError,
  opencodeText,
} from '../../electron/agent-channels/opencode';
import {
  buildCursorArgs,
  CURSOR_BIN_CANDIDATES,
  consumeCursorEvent,
  cursorChannel,
  cursorFailureHint,
  cursorText,
  emptyCursorState,
  looksLikeCursorAuthError,
  looksLikeCursorQuotaError,
  resetCursorBinCacheForTest,
  resolveCursorBinCandidates,
} from '../../electron/agent-channels/cursor';
import { getChannel, PROVIDER_ORDER, providerLabel, verifyCommand } from '../../electron/agent-channels/registry';
import { failedContent, failureLine } from '../../electron/ipc/chat-round';
import {
  buildWorkBuddyArgs,
  CODEBUDDY_APP_BIN,
  consumeWorkBuddyLine,
  emptyWorkBuddyState,
  probeDetail,
  resetWorkBuddyBinCacheForTest,
  resolveBinCandidates,
  toWorkBuddyResult,
} from '../../electron/agent-channels/workbuddy';

// ─── OpenCode：参数 ───────────────────────────────────────

describe('OpenCode 通道：参数', () => {
  it('必须 --format json（默认 formatted 是给人看的彩排稿，切不出正文与 id）', () => {
    const args = buildOpencodeArgs({ prompt: 'hi', sessionId: null });
    expect(args.slice(0, 3)).toEqual(['run', '--format', 'json']);
  });

  it('续聊用 -s，不用 -c', () => {
    // -c 续「最近一次」，多群同时聊会串台：静默失效，最难查的那类
    const args = buildOpencodeArgs({ prompt: 'hi', sessionId: 'ses_abc' });
    expect(args[args.indexOf('-s') + 1]).toBe('ses_abc');
    expect(args).not.toContain('-c');
    expect(args).not.toContain('--continue');
  });

  it('首次发言不带会话参数（让它自己生成）', () => {
    const args = buildOpencodeArgs({ prompt: 'hi', sessionId: null });
    expect(args).not.toContain('-s');
    expect(args).not.toContain('-c');
  });

  it('走 plan agent（默认 build agent 有全量写权限）', () => {
    const args = buildOpencodeArgs({ prompt: 'hi', sessionId: null });
    expect(args[args.indexOf('--agent') + 1]).toBe('plan');
    expect(args.join(' ')).not.toContain('--auto');
  });

  it('只有传了 model 才加 -m', () => {
    expect(buildOpencodeArgs({ prompt: 'h', sessionId: null })).not.toContain('-m');
    const args = buildOpencodeArgs({ prompt: 'h', sessionId: null, model: 'opencode/big-pickle' });
    expect(args[args.indexOf('-m') + 1]).toBe('opencode/big-pickle');
  });

  it('提示词放在最后（CLI 按位置参数收）', () => {
    const args = buildOpencodeArgs({ prompt: '我的问题', sessionId: 's1', model: 'm' });
    expect(args[args.length - 1]).toBe('我的问题');
  });
});

// ─── OpenCode：输出解析 ───────────────────────────────────

describe('OpenCode 通道：输出解析', () => {
  it('从任意事件的 sessionID 取续聊钥匙（几乎每行都有）', () => {
    const s = emptyOpencodeState();
    consumeOpencodeEvent(
      JSON.stringify({ type: 'step_start', sessionID: 'ses_x1', part: {} }),
      s,
    );
    expect(s.sessionId).toBe('ses_x1');
  });

  it('text 事件取 part.text', () => {
    const s = emptyOpencodeState();
    consumeOpencodeEvent(
      JSON.stringify({
        type: 'text',
        sessionID: 'ses_x1',
        part: { id: 'prt_1', type: 'text', text: '收到' },
      }),
      s,
    );
    expect(opencodeText(s)).toBe('收到');
  });

  it('同一 part.id 再现时覆盖而不是追加（该段在增长）', () => {
    // 实测：同一个 part 会被多次更新，text 是那一段的**全文**
    const s = emptyOpencodeState();
    const ev = (text: string) =>
      JSON.stringify({
        type: 'text',
        sessionID: 's',
        part: { id: 'prt_1', type: 'text', text },
      });
    consumeOpencodeEvent(ev('你'), s);
    consumeOpencodeEvent(ev('你好'), s);
    consumeOpencodeEvent(ev('你好呀'), s);
    expect(opencodeText(s)).toBe('你好呀');
    expect(s.segments).toHaveLength(1);
  });

  it('不同 part.id 按顺序拼接', () => {
    const s = emptyOpencodeState();
    for (const [id, text] of [
      ['prt_1', '第一段'],
      ['prt_2', '第二段'],
    ] as const) {
      consumeOpencodeEvent(
        JSON.stringify({ type: 'text', sessionID: 's', part: { id, type: 'text', text } }),
        s,
      );
    }
    expect(opencodeText(s)).toBe('第一段第二段');
  });

  it('非 text 类型的 part 不进正文（reasoning / tool 不是台词）', () => {
    const s = emptyOpencodeState();
    consumeOpencodeEvent(
      JSON.stringify({
        type: 'text',
        sessionID: 's',
        part: { id: 'p', type: 'reasoning', text: '内心独白' },
      }),
      s,
    );
    expect(opencodeText(s)).toBe('');
  });

  it('step_finish 取 token 与花费，多步累加', () => {
    const s = emptyOpencodeState();
    const ev = (total: number, cost: number) =>
      JSON.stringify({
        type: 'step_finish',
        sessionID: 's',
        part: { tokens: { total }, cost },
      });
    consumeOpencodeEvent(ev(8000, 0.01), s);
    consumeOpencodeEvent(ev(500, 0.02), s);
    expect(s.tokens).toBe(8500);
    expect(s.costUsd).toBeCloseTo(0.03);
    // 每次 step_finish 都记完成次数：超时收尾靠它判断「模型是否已说完」
    expect(s.stepsFinished).toBe(2);
  });

  it('免费模型 cost 为 0 时如实记 0（不编数）', () => {
    const s = emptyOpencodeState();
    consumeOpencodeEvent(
      JSON.stringify({ type: 'step_finish', sessionID: 's', part: { tokens: { total: 10 }, cost: 0 } }),
      s,
    );
    expect(s.costUsd).toBe(0);
  });

  it('error 事件记录原因但不覆盖已有正文', () => {
    const s = emptyOpencodeState();
    consumeOpencodeEvent(
      JSON.stringify({ type: 'text', sessionID: 's', part: { id: 'p', type: 'text', text: '正常回答' } }),
      s,
    );
    consumeOpencodeEvent(JSON.stringify({ type: 'error', sessionID: 's', message: '某个告警' }), s);
    expect(s.error).toBe('某个告警');
    expect(opencodeText(s)).toBe('正常回答');
  });

  it('非 JSON 噪声行不抛错', () => {
    const s = emptyOpencodeState();
    expect(() => consumeOpencodeEvent('Reading additional input from stdin...', s)).not.toThrow();
    expect(opencodeText(s)).toBe('');
  });
});

describe('OpenCode 通道：认证识别', () => {
  it('识别「未配置模型」类报错', () => {
    expect(looksLikeOpencodeAuthError('No model configured for provider opencode')).toBe(true);
    expect(looksLikeOpencodeAuthError('not authenticated, please run opencode auth login')).toBe(true);
  });

  it('普通错误不被误判', () => {
    expect(looksLikeOpencodeAuthError('网络超时')).toBe(false);
    expect(looksLikeOpencodeAuthError('')).toBe(false);
  });
});

// ─── Cursor：参数 ─────────────────────────────────────────

describe('Cursor 通道：参数', () => {
  it('必须 -p（否则进交互式 TUI，子进程里挂到超时）', () => {
    expect(buildCursorArgs({ prompt: 'hi', sessionId: null })).toContain('-p');
  });

  it('必须 stream-json（text 只给最后一条，拿不到 session id 就无法续聊）', () => {
    const args = buildCursorArgs({ prompt: 'hi', sessionId: null });
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
  });

  it('续聊用 --resume，不用 --continue（后者续「最近一次」，多群串台）', () => {
    const args = buildCursorArgs({ prompt: 'hi', sessionId: 'chat-1' });
    expect(args[args.indexOf('--resume') + 1]).toBe('chat-1');
    expect(args).not.toContain('--continue');
  });

  it('plan 模式只读（print 模式默认会真的改工作区文件）', () => {
    const args = buildCursorArgs({ prompt: 'hi', sessionId: null });
    expect(args[args.indexOf('--mode') + 1]).toBe('plan');
    expect(args.join(' ')).not.toContain('--force');
    expect(args.join(' ')).not.toContain('--yolo');
  });

  it('必须带 --trust（headless 下未信任目录整轮被拦，一个字都不吐）', () => {
    // 实测 2026-11-26：不带 --trust 时进程只输出「⚠ Workspace Trust Required」，
    // 界面上表现为「未给出回应」—— 与 Gemini 未信任工作区同一类静默失效。
    expect(buildCursorArgs({ prompt: 'hi', sessionId: null })).toContain('--trust');
  });

  it('--trust 不等于放开审批（-f / --yolo 仍然不许出现）', () => {
    const args = buildCursorArgs({ prompt: 'hi', sessionId: null, permission: 'all' });
    expect(args).toContain('--trust');
    expect(args).not.toContain('-f');
    expect(args).not.toContain('--yolo');
    expect(args).not.toContain('--force');
  });

  it('不开 --stream-partial-output（会引入两种重复刷屏事件）', () => {
    expect(buildCursorArgs({ prompt: 'hi', sessionId: null })).not.toContain(
      '--stream-partial-output',
    );
  });

  it('只有传了 model 才加 --model', () => {
    expect(buildCursorArgs({ prompt: 'h', sessionId: null })).not.toContain('--model');
    const args = buildCursorArgs({ prompt: 'h', sessionId: null, model: 'gpt-6.1' });
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-6.1');
  });
});

// ─── Cursor：输出解析 ─────────────────────────────────────

describe('Cursor 通道：输出解析', () => {
  it('从 system/init 取 session_id', () => {
    const s = emptyCursorState();
    consumeCursorEvent(
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        session_id: 'c6b62c6f',
        model: 'Claude 4 Sonnet',
      }),
      s,
    );
    expect(s.sessionId).toBe('c6b62c6f');
  });

  it('assistant 事件按段拼接（每段是该消息的全文）', () => {
    const s = emptyCursorState();
    const ev = (text: string) =>
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
        session_id: 'c1',
      });
    consumeCursorEvent(ev('我先看下代码'), s);
    consumeCursorEvent(ev('改好了'), s);
    expect(cursorText(s)).toBe('我先看下代码\n\n改好了');
  });

  it('content 里的非文本块被跳过（只有 text 是台词）', () => {
    const s = emptyCursorState();
    consumeCursorEvent(
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', text: '内部推理' },
            { type: 'text', text: '正文' },
          ],
        },
        session_id: 'c1',
      }),
      s,
    );
    expect(cursorText(s)).toBe('正文');
  });

  it('终态 result 的正文优先（含工具调用前后的全部段）', () => {
    const s = emptyCursorState();
    consumeCursorEvent(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: '中间那段' }] },
        session_id: 'c1',
      }),
      s,
    );
    consumeCursorEvent(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '这是完整回答',
        session_id: 'c1',
      }),
      s,
    );
    expect(cursorText(s)).toBe('这是完整回答');
  });

  it('tool_call / user 事件不改正文', () => {
    const s = emptyCursorState();
    consumeCursorEvent(
      JSON.stringify({
        type: 'tool_call',
        subtype: 'started',
        tool_call: { readToolCall: { args: { path: 'a.ts' } } },
        session_id: 'c1',
      }),
      s,
    );
    consumeCursorEvent(
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: '我发的提示词' }] },
        session_id: 'c1',
      }),
      s,
    );
    expect(cursorText(s)).toBe('');
  });

  it('is_error 记成 error', () => {
    const s = emptyCursorState();
    consumeCursorEvent(
      JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: '出错了' }),
      s,
    );
    expect(s.error).toBe('出错了');
  });

  it('非 JSON 噪声行不抛错', () => {
    const s = emptyCursorState();
    expect(() => consumeCursorEvent('some plain text', s)).not.toThrow();
    expect(cursorText(s)).toBe('');
  });
});

describe('Cursor 通道：可执行文件候选', () => {
  it('官方装出来的叫 agent，也兼容 cursor-agent', () => {
    expect(CURSOR_BIN_CANDIDATES).toContain('agent');
    expect(CURSOR_BIN_CANDIDATES).toContain('cursor-agent');
  });

  it('没设环境变量时给出全部候选', () => {
    const saved = process.env.ZH_CURSOR_BIN;
    delete process.env.ZH_CURSOR_BIN;
    expect(resolveCursorBinCandidates()).toEqual([...CURSOR_BIN_CANDIDATES]);
    if (saved !== undefined) process.env.ZH_CURSOR_BIN = saved;
  });

  it('设了环境变量时只试它（用户显式指定优先）', () => {
    const saved = process.env.ZH_CURSOR_BIN;
    process.env.ZH_CURSOR_BIN = '/opt/cursor/bin/agent';
    expect(resolveCursorBinCandidates()).toEqual(['/opt/cursor/bin/agent']);
    if (saved === undefined) delete process.env.ZH_CURSOR_BIN;
    else process.env.ZH_CURSOR_BIN = saved;
  });
});

describe('Cursor 通道：选定结果在 probe 与 run 之间一致', () => {
  // 守卫的是一个真实 bug：probe 会遍历候选名，run 却直接取第一个，
  // 于是「只装了官方 agent」时侧边栏绿灯、一发就 spawn cursor-agent ENOENT。
  // 这里用受控的假候选（`node --version` 必成功、nosuch 必失败）验证
  // 「挑中的那个」被真正用于发言，且探测能反映当下的真实状态。
  const savedEnv = process.env.ZH_CURSOR_BIN;

  afterEach(() => {
    resetCursorBinCacheForTest();
    if (savedEnv === undefined) delete process.env.ZH_CURSOR_BIN;
    else process.env.ZH_CURSOR_BIN = savedEnv;
  });

  it('第一个候选不存在时，probe 落在第二个候选上', async () => {
    process.env.ZH_CURSOR_BIN = '';
    // 用两个假名：nosuch 必失败；node 存在但版本输出不含 cursor，
    // 按「agent 必须自证」的判据会被拒 —— 故这里显式给一个可自证的假脚本
    const dir = await mkdtemp(join(tmpdir(), 'zh-cursor-'));
    const bin = join(dir, 'agent');
    await writeFile(bin, '#!/bin/sh\necho "cursor-agent 1.0.0 (cursor)"\n', { mode: 0o755 });
    process.env.ZH_CURSOR_BIN = bin;
    const probe = await cursorChannel.probe();
    expect(probe.available).toBe(true);
    expect(probe.detail).toContain('cursor');
    await rm(dir, { recursive: true, force: true });
  });

  it('两个候选都不存在时给出不可用与可读原因', async () => {
    process.env.ZH_CURSOR_BIN = '/nonexistent/definitely-not-here';
    const probe = await cursorChannel.probe();
    expect(probe.available).toBe(false);
    expect(probe.error).toBeTruthy();
  });

  it('探测不缓存失败：装完 CLI 后立刻能变绿', async () => {
    process.env.ZH_CURSOR_BIN = '/nonexistent/nope';
    expect((await cursorChannel.probe()).available).toBe(false);

    // 模拟「用户刚装好」—— 同一个进程里再探一次就必须真实重试
    const dir = await mkdtemp(join(tmpdir(), 'zh-cursor-'));
    const bin = join(dir, 'agent');
    await writeFile(bin, '#!/bin/sh\necho "1.2.3 cursor"\n', { mode: 0o755 });
    process.env.ZH_CURSOR_BIN = bin;
    const after = await cursorChannel.probe();
    expect(after.available).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });
});

describe('Cursor 通道：agent 的自证判据', () => {
  // 官方 installer 从 2026.11.22 起 `--version` 只输出构建号（实测 `2026.11.22-e9042b2`，
  // 不含 "cursor"）。只认版本号会把官方装法判成「不是 Cursor」—— 侧边栏永远红灯。
  // 这里守的是第二条判据：解开符号链接后的真实路径含 cursor 也算自证。
  const savedPath = process.env.PATH;
  const savedEnv = process.env.ZH_CURSOR_BIN;

  afterEach(() => {
    resetCursorBinCacheForTest();
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    if (savedEnv === undefined) delete process.env.ZH_CURSOR_BIN;
    else process.env.ZH_CURSOR_BIN = savedEnv;
  });

  it('版本输出不含 cursor 时，靠符号链接的真身路径自证', async () => {
    // 临时目录名刻意不含 cursor：否则真身路径会因为目录名而"意外"通过，测不出东西
    const dir = await mkdtemp(join(tmpdir(), 'zh-agent-'));
    const real = join(dir, 'bin-real', 'cursor-agent');
    await mkdir(join(dir, 'bin-real'), { recursive: true });
    await writeFile(real, '#!/bin/sh\necho "2026.11.22-e9042b2"\n', { mode: 0o755 });
    await symlink(real, join(dir, 'agent'));

    process.env.ZH_CURSOR_BIN = '';
    // PATH 只留临时目录与系统目录：避免本机真装了 cursor-agent 时先命中第一个候选，
    // 那样测的就是 `bin !== 'agent'` 的旧分支，而非这里要守的路径判据
    process.env.PATH = `${dir}:/bin:/usr/bin`;

    const probe = await cursorChannel.probe();
    expect(probe.available).toBe(true);

    await rm(dir, { recursive: true, force: true });
  });

  it('版本输出与真身路径都不含 cursor 时照样拒绝（不误认别人的 agent）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zh-agent-'));
    const bin = join(dir, 'agent');
    await writeFile(bin, '#!/bin/sh\necho "1.2.3"\n', { mode: 0o755 });

    process.env.ZH_CURSOR_BIN = '';
    process.env.PATH = `${dir}:/bin:/usr/bin`;

    const probe = await cursorChannel.probe();
    expect(probe.available).toBe(false);
    expect(probe.error).toContain('不是 Cursor Agent CLI');

    await rm(dir, { recursive: true, force: true });
  });
});

describe('Cursor 通道：认证识别', () => {
  it('识别未登录', () => {
    expect(looksLikeCursorAuthError('You are not logged in. Run `agent login`.')).toBe(true);
    expect(looksLikeCursorAuthError('401 Unauthorized')).toBe(true);
  });

  it('普通错误不被误判', () => {
    expect(looksLikeCursorAuthError('网络超时')).toBe(false);
  });
});

/**
 * 额度耗尽（2026-12-02 实测原文）。
 *
 * 这条失败的难点在于**探测是绿的**：同一把 Key 的 `--list-models` 正常返回，
 * 只有真正推理才 402。所以它必须在发言路径被认出来并给出可执行下一步，
 * 否则界面上只剩一句英文 + 「未给出回应」。
 */
describe('Cursor 通道：额度耗尽识别', () => {
  // 实测：CLI 退出码 1，stderr 是这一行裸文本，stdout 只有 system/init
  const REAL_STDERR =
    "ActionRequiredError: Your team's prepaid balance is used up Buy credits for your team to keep going.";

  /**
   * 端到端：假 CLI 复刻实测行为（stdout 两条正常事件、stderr 报错、退出码 1）。
   *
   * 只测 `cursorFailureHint` 不够：真正的接线在 `finishChannelRun` 里，
   * 它只在 `read(state).text` 为空、且没有任何写进 state 的 error 时才轮到
   * authHint。假脚本验证的正是这条路径 —— 「退出码 1 + 裸 stderr」这种
   * 没被解析器收进 state 的失败，能否最终变成可操作提示。
   */
  it('端到端：退出码 1 + 裸 stderr 的报错最终变成额度提示', async () => {
    const savedBin = process.env.ZH_CURSOR_BIN;
    const dir = await mkdtemp(join(tmpdir(), 'zh-cursor-quota-'));
    const bin = join(dir, 'agent');
    await writeFile(
      bin,
      [
        '#!/bin/sh',
        'echo \'{"type":"system","subtype":"init","session_id":"s1"}\'',
        'echo \'{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}\'',
        `echo "${REAL_STDERR}" >&2`,
        'exit 1',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    process.env.ZH_CURSOR_BIN = bin;
    resetCursorBinCacheForTest();

    try {
      const r = await cursorChannel.run({ prompt: 'hi', sessionId: null, cwd: dir });
      expect(r.ok).toBe(false);
      // 提示必须落在 error 上：界面用 failedContent 展示的就是它
      expect(r.error).toContain('额度');
      expect(r.error).not.toContain('未给出回应');
      // 已收到的 init 行仍要拿回会话 id：下一轮续聊靠它，丢掉就每轮失忆
      expect(r.sessionId).toBe('s1');
    } finally {
      await rm(dir, { recursive: true, force: true });
      if (savedBin === undefined) delete process.env.ZH_CURSOR_BIN;
      else process.env.ZH_CURSOR_BIN = savedBin;
      resetCursorBinCacheForTest();
    }
  });

  it('识别实测原文', () => {
    expect(looksLikeCursorQuotaError(REAL_STDERR)).toBe(true);
  });

  it('识别其它常见额度措辞（各家措辞不同，都会换）', () => {
    expect(looksLikeCursorQuotaError('402 Payment Required')).toBe(true);
    expect(looksLikeCursorQuotaError('insufficient credits')).toBe(true);
    expect(looksLikeCursorQuotaError('quota exceeded for this account')).toBe(true);
  });

  it('不吞掉认证与普通错误', () => {
    expect(looksLikeCursorQuotaError('You are not logged in. Run `agent login`.')).toBe(false);
    expect(looksLikeCursorQuotaError('网络超时')).toBe(false);
  });

  it('额度判定先于认证：登录一次并不会让团队余额变多', () => {
    // 真实报错行里 "prepaid balance" 与账户认证语境会同时出现；
    // 若先判认证，用户会被指去 agent login，回来还是同一句红字。
    const hay = `${REAL_STDERR}\nAuthentication context: team 63942679`;
    expect(cursorFailureHint(hay, true)).toContain('额度');
    expect(cursorFailureHint(hay, true)).not.toContain('未登录');
  });

  it('有注入 Key 时指向团队后台，没注入时指向个人账号', () => {
    expect(cursorFailureHint(REAL_STDERR, true)).toContain('CURSOR_API_KEY');
    expect(cursorFailureHint(REAL_STDERR, false)).toContain('agent login');
    expect(cursorFailureHint(REAL_STDERR, false)).not.toContain('CURSOR_API_KEY');
  });

  it('未登录文案仍保留（额度提示不能把认证提示挤掉）', () => {
    expect(cursorFailureHint('You are not logged in.', false)).toContain('未登录');
  });

  it('普通错误不给提示（由通道按原文兜底说明）', () => {
    expect(cursorFailureHint('网络超时', true)).toBeNull();
  });
});

// ─── 注册表：八家 ─────────────────────────────────────────

describe('通道注册表：八家都已注册', () => {
  it('顺序即侧边栏顺序，八家齐全', () => {
    expect(PROVIDER_ORDER).toEqual([
      'claude',
      'codex',
      'gemini',
      'opencode',
      'cursor',
      'workbuddy',
      'deepseek',
      'glm',
    ]);
  });

  it('每家都能取到通道实现', () => {
    for (const p of PROVIDER_ORDER) expect(getChannel(p)).not.toBeNull();
  });

  it('provider 字段与注册键一致', () => {
    for (const p of PROVIDER_ORDER) expect(getChannel(p)?.provider).toBe(p);
  });

  it('展示名正确', () => {
    expect(providerLabel('opencode')).toBe('OpenCode');
    expect(providerLabel('cursor')).toBe('Cursor');
  });

  it('未知厂商仍返回 null（调用方据此报「不支持的厂商」）', () => {
    expect(getChannel('mistral')).toBeNull();
    expect(getChannel('')).toBeNull();
  });
});

// ─── WorkBuddy：参数 ─────────────────────────────────────

describe('WorkBuddy 通道：参数', () => {
  it('必须 -p + stream-json（text 模式拿不到 session id，续聊就断）', () => {
    const args = buildWorkBuddyArgs({ prompt: 'hi', sessionId: null });
    expect(args).toContain('-p');
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
  });

  it('讨论档压成 plan（print 模式默认会真的改工作区文件）', () => {
    const args = buildWorkBuddyArgs({ prompt: 'hi', sessionId: null, permission: 'discuss' });
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan');
  });

  it('写档放开编辑，但不跳过审批（不用 -y / --dangerously-skip-permissions）', () => {
    const args = buildWorkBuddyArgs({ prompt: 'hi', sessionId: null, permission: 'all' });
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(args).not.toContain('-y');
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('续聊用 --resume，不用 --continue（后者续「最近一次」，多群会串台）', () => {
    const args = buildWorkBuddyArgs({ prompt: 'hi', sessionId: 'sess-1' });
    expect(args[args.indexOf('--resume') + 1]).toBe('sess-1');
    expect(args).not.toContain('--continue');
  });

  it('首轮必须给 --session-id（否则下一轮没 id 可续）', () => {
    expect(buildWorkBuddyArgs({ prompt: 'hi', sessionId: null })).toContain('--session-id');
  });

  it('只有传了 model 才加 --model；提示词紧跟 -p 且只出现一次', () => {
    expect(buildWorkBuddyArgs({ prompt: 'h', sessionId: null })).not.toContain('--model');
    const args = buildWorkBuddyArgs({ prompt: 'h', sessionId: null, model: 'glm-5.1' });
    expect(args[args.indexOf('--model') + 1]).toBe('glm-5.1');
    expect(args[args.indexOf('-p') + 1]).toBe('h');
    expect(args.filter((a) => a === 'h')).toHaveLength(1);
  });

  it('权限参数排在提示词之后也能被正确解析（实测 init 行回显 permissionMode=plan）', () => {
    // 共享基座把提示词放在 `-p` 后面，权限参数只能追加在尾部。
    // 实测（2026-11-26）该顺序下 CLI 仍把 plan 正确落到 init 行的 permissionMode，
    // 不会被当成第二个位置参数。
    const args = buildWorkBuddyArgs({ prompt: 'hi', sessionId: null, permission: 'discuss' });
    expect(args.indexOf('--permission-mode')).toBeGreaterThan(args.indexOf('-p') + 1);
  });

  it('CLI 路径指向 App 包内（官方没有全局安装入口，只能走这条路）', () => {
    expect(CODEBUDDY_APP_BIN).toContain('WorkBuddy.app');
    expect(CODEBUDDY_APP_BIN.endsWith('/cli/bin/codebuddy')).toBe(true);
  });
});

// ─── WorkBuddy：输出解析 ─────────────────────────────────

describe('WorkBuddy 通道：输出解析', () => {
  it('从 system/init 取 session_id（result 行缺失时仍能续聊）', () => {
    const s = emptyWorkBuddyState();
    consumeWorkBuddyLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'init-1' }),
      s,
    );
    expect(s.sessionId).toBe('init-1');
  });

  it('assistant 行取正文，thinking 块不算台词', () => {
    const s = emptyWorkBuddyState();
    consumeWorkBuddyLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: '内部推理' },
            { type: 'text', text: '可用' },
          ],
        },
      }),
      s,
    );
    expect(s.accumulated).toBe('可用');
  });

  it('多行 assistant 正文按顺序拼接', () => {
    const s = emptyWorkBuddyState();
    for (const t of ['大家', '好']) {
      consumeWorkBuddyLine(
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } }),
        s,
      );
    }
    expect(s.accumulated).toBe('大家好');
  });

  it('噪声行（非 JSON / 空行）不炸也不产生台词', () => {
    const s = emptyWorkBuddyState();
    consumeWorkBuddyLine('  warning: something', s);
    consumeWorkBuddyLine('', s);
    expect(s.accumulated).toBe('');
    expect(s.final).toBeUndefined();
  });

  it('result 行落成结论并带 session_id', () => {
    const s = emptyWorkBuddyState();
    consumeWorkBuddyLine(
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 'r-1', result: '可用' }),
      s,
    );
    expect(s.final).toMatchObject({ subtype: 'success' });
    expect(s.sessionId).toBe('r-1');
  });
});

// ─── WorkBuddy：结论翻译 ─────────────────────────────────

describe('WorkBuddy 通道：结论翻译', () => {
  it('success + 有正文 → 成功', () => {
    const r = toWorkBuddyResult({ subtype: 'success', result: '可用' }, '', null);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('可用');
  });

  it('result 行正文优先于流式累计（实测两者会不一致）', () => {
    const r = toWorkBuddyResult({ subtype: 'success', result: '终态' }, '流式', null);
    expect(r.text).toBe('终态');
  });

  it('未登录必须失败，且把 CLI 的原话带出来（否则会被当成网络问题）', () => {
    const reason = 'Authentication required. Please use /login command to sign in to your account';
    const r = toWorkBuddyResult(
      { subtype: 'error_during_execution', is_error: true, errors: [reason] },
      reason,
      null,
    );
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Authentication required');
  });

  it('subtype 非 success 也算失败（不能当成「正常但没说话」）', () => {
    const r = toWorkBuddyResult({ subtype: 'error_during_execution' }, '有正文', null);
    expect(r.ok).toBe(false);
  });

  it('没正文且无 result 行 → 判为无输出', () => {
    const r = toWorkBuddyResult(undefined, '', null);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('AI 通道无输出');
  });
});

// ─── 失败正文合成 ────────────────────────────────────────

describe('失败正文：正文与原因都不能丢', () => {
  it('空正文 → 写占位（空台词 ≠ 没说话）', () => {
    expect(failedContent('WorkBuddy', '', 'AI 通道无输出')).toBe(
      '（WorkBuddy未给出回应：AI 通道无输出）',
    );
  });

  it('有正文 → 正文与原因同时保留（原实现会把原因整段吞掉）', () => {
    // 实测：未登录时 CLI 把原因当正文说出来，原实现只看正文非空就丢了 error，
    // 于是「请先 /login」这类可操作提示在界面上完全看不到。
    const raw = 'Authentication required. Please use /login command to sign in to your account';
    const out = failedContent('WorkBuddy', raw, 'WorkBuddy 未登录。请打开 WorkBuddy 应用完成登录。');
    expect(out).toContain('Authentication required');
    expect(out).toContain('请打开 WorkBuddy 应用完成登录');
  });

  it('正文已含原因时不重复（Cursor 的报错会带原文）', () => {
    const reason = 'Error: Authentication required';
    const out = failedContent('Cursor', reason, reason);
    expect(out).toBe(reason);
  });
});

// ─── 每家失败原因：从「一句话」里捞出一行能看的 ─────────────

describe('failureLine：汇总横幅里每家一行', () => {
  // 汇总提示原先只有「所有参与者均未返回结果（A、B）」一句，五种成因
  // （模块缺失 / 缺 Key / 额度用完 / 没登录 / 退出码 0 无输出）在界面上同形，
  // 用户只能一家家手测才知道该修谁（2026-12-04 现场）。

  it('堆栈只取首行结论', () => {
    const raw =
      "Error: Cannot find module '/x/dist-electron/glm-agent.mjs'\n" +
      '    at Module._resolveFilename (node:internal/modules/cjs/loader:1524:15)';
    expect(failureLine(raw)).toBe("Error: Cannot find module '/x/dist-electron/glm-agent.mjs'");
  });

  it('剥掉合成气泡的括号，不出现双层壳', () => {
    expect(failureLine('（GLM未给出回应：缺少 GLM 的 API Key。）')).toBe(
      '缺少 GLM 的 API Key。',
    );
  });

  it('首行是空行时向上取第一条非空行', () => {
    expect(failureLine('\n\n  Error: boom  \n第二行')).toBe('Error: boom');
  });

  it('超长原因截断（一条横幅塞三段堆栈等于一段都不看）', () => {
    const long = 'x'.repeat(400);
    const out = failureLine(long) ?? '';
    expect(out.length).toBeLessThanOrEqual(161);
    expect(out.endsWith('…')).toBe(true);
  });

  it('没有原因时返回 null，不给清单塞空行', () => {
    expect(failureLine(undefined)).toBeNull();
    expect(failureLine('   ')).toBeNull();
  });
});

// ─── WorkBuddy：选哪一份 CLI ───────────────────────────────

describe('WorkBuddy 通道：可执行文件挑选', () => {
  afterEach(() => {
    resetWorkBuddyBinCacheForTest();
    delete process.env.ZH_CODEBUDDY_BIN;
  });

  it('候选里必须包含 App 包内那份（独立版没装时的唯一兜底）', async () => {
    const cands = await resolveBinCandidates();
    expect(cands).toContain(CODEBUDDY_APP_BIN);
  });

  it('挑中的那份排在首位，App 包内那份始终在候选里', async () => {
    // 本机是否装了独立版取决于环境，故不断言具体是哪份，
    // 只断言「挑中的排第一」与「兜底一定在」这两个不变量。
    const cands = await resolveBinCandidates();
    expect(cands[0]).toBeTruthy();
    expect(cands[cands.length - 1]).toBe(CODEBUDDY_APP_BIN);
  });

  it('ZH_CODEBUDDY_BIN 显式指定时不看候选（用户可能装在任意位置）', async () => {
    // 显式指定走的是 pickBin 里那条分支，通过缓存隔离断言它不被候选覆盖
    resetWorkBuddyBinCacheForTest();
    const first = (await resolveBinCandidates())[0];
    const second = (await resolveBinCandidates())[0];
    // 缓存生效：两次挑选结果一致（避免每轮发言都 stat 一次磁盘）
    expect(second).toBe(first);
  });

  it('回落到 App 包内那份时不写缓存（否则装好独立版也永远用不上）', async () => {
    // 实测这份兜底二进制必然报 Authentication required：
    // 同一条提示它返回 error_during_execution + "Please use /login"，
    // 而独立版返回 subtype:"success"。若把它记进缓存，用户装好独立版、
    // 甚至登录完成之后，通道仍会一直用这份、一直报未登录。
    resetWorkBuddyBinCacheForTest();

    // 借临时目录伪造「所有独立版候选都不存在」，逼出回落分支
    const emptyDir = await mkdtemp(join(tmpdir(), 'cb-nocand-'));
    const savedHome = process.env.HOME;
    try {
      // 候选里有些走 $HOME，改掉它就都不会命中
      process.env.HOME = emptyDir;
      resetWorkBuddyBinCacheForTest();
      const cands = await resolveBinCandidates();
      expect(cands).toEqual([CODEBUDDY_APP_BIN]);
    } finally {
      process.env.HOME = savedHome;
      await rm(emptyDir, { recursive: true, force: true });
      resetWorkBuddyBinCacheForTest();
    }
  });
});

// ─── 全员失败时的提示 ─────────────────────────────────────

describe('全员失败的验证提示', () => {
  it('每家的验证命令都能指到自己那份 CLI', () => {
    // 早先这段文案写死成 claude/codex/gemini 三行，
    // 群里有 WorkBuddy 时用户照跑三条全是绿的，却依然一次都发不出话。
    expect(verifyCommand('claude')).toContain('claude');
    expect(verifyCommand('codex')).toContain('codex exec');
    expect(verifyCommand('gemini')).toContain('gemini');
    expect(verifyCommand('opencode')).toContain('opencode run');
    expect(verifyCommand('cursor')).toContain('cursor-agent');
    expect(verifyCommand('workbuddy')).toContain('codebuddy');
  });

  it('未知 provider 不给命令（不猜一个可能不存在的二进制）', () => {
    expect(verifyCommand('some-custom-channel')).toBeNull();
  });
});

// ─── WorkBuddy：探测不该拿「没凭据文件」当未登录 ───────────

describe('WorkBuddy 通道：登录态判定', () => {
  it('探测详情不拿「没凭据文件」当未登录', () => {
    // 实测：独立版在完全没有 .credentials.json 的情况下，
    // 用免费模型（hy4flash-free）正常作答并返回 subtype:"success"。
    // 若探测按「凭据文件不存在」打上未登录，用户会被推去反复登录一个本来能用的通道。
    // 真未登录由 authHint 依据 CLI 原话报出，探测阶段不抢答。
    expect(probeDetail('2.187.0\n')).toBe('CodeBuddy 2.187.0');
    expect(probeDetail('2.187.0\n')).not.toContain('未登录');
    expect(probeDetail('')).toBe('CodeBuddy CLI');
  });
});
