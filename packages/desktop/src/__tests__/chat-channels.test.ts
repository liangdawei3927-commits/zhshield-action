/**
 * 各家通道适配器的守卫（参数构造 + 输出解析）。
 *
 * 这一层的每条断言都对应一处实测出来的、写错会静默失效的差异：
 *
 * 1. **Codex 的续聊是子命令**（`exec resume <id>`），不是 flag。
 *    写成 `exec --resume <id>` 会被 CLI 当成未知参数或直接另起新会话 ——
 *    后者更糟：不报错，只是每轮都失忆。
 * 2. **Codex 只给 token 不给美元**，costUsd 必须恒为 0 而不是编一个数。
 * 3. **Gemini 未登录时打印认证提示**，必须识别成「去登录」而不是「装坏了」。
 * 4. **thinking_delta 不是台词**，混进正文会让用户看到模型自言自语。
 *
 * 这些都不发真实请求，纯解析与参数断言。
 */
import { describe, expect, it } from 'vitest';
import {
  buildClaudeArgs,
  collectToolCalls,
  collectToolResults,
  toResult,
  type ClaudeState,
} from '../../electron/agent-channels/claude';
import { buildCodexArgs, consumeCodexEvent, type CodexState } from '../../electron/agent-channels/codex';
import { TOOL_DIFF_SEPARATOR } from '../agent-chat/chat-contract';
import {
  buildGeminiArgs,
  consumeGeminiLine,
  geminiChannelEnv,
  looksLikeAuthError,
  looksLikeTrustError,
  type GeminiState,
} from '../../electron/agent-channels/gemini';
import { getChannel, providerLabel, PROVIDER_ORDER } from '../../electron/agent-channels/registry';

// ─── Claude ───────────────────────────────────────────────

describe('Claude 通道：参数', () => {
  it('首次发言用 --session-id 新建会话', () => {
    const args = buildClaudeArgs({ prompt: 'hi', sessionId: null, newSessionId: 'uuid-1' });
    expect(args[args.indexOf('--session-id') + 1]).toBe('uuid-1');
    expect(args).not.toContain('--resume');
  });

  it('已有会话用 --resume 续聊', () => {
    const args = buildClaudeArgs({ prompt: 'hi', sessionId: 'uuid-1', newSessionId: 'uuid-2' });
    expect(args[args.indexOf('--resume') + 1]).toBe('uuid-1');
    expect(args).not.toContain('--session-id');
  });

  it('必须带 stream-json，否则拿不到增量', () => {
    const args = buildClaudeArgs({ prompt: 'hi', sessionId: null, newSessionId: 'u' });
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
  });

  it('必须带 --include-partial-messages，否则界面整段沉默到最后才蹦出一整段', () => {
    // 实测（2026-11-28）：不带它时 stream-json 一条 stream_event 都不发，
    // 正文只在最后那条 result 一次性出现 —— 用户看到的是「光标闪了几分钟」
    const args = buildClaudeArgs({ prompt: 'hi', sessionId: null, newSessionId: 'u' });
    expect(args).toContain('--include-partial-messages');
  });

  it('不传任何放开权限的参数（讨论环节不该有写权限）', () => {
    const joined = buildClaudeArgs({ prompt: 'hi', sessionId: null, newSessionId: 'u' }).join(' ');
    expect(joined).not.toContain('bypassPermissions');
    expect(joined).not.toContain('dangerously-skip-permissions');
    expect(joined).not.toContain('--allowedTools');
  });
});

describe('Claude 通道：结果翻译', () => {
  it('终态 result 行的正文优先于流式累计', () => {
    // 实测（2026-06-16）出现过 result 有正文而 delta 一条未解析到：
    // 只看累计会得空台词，被判成「AI 没说话」而它其实答了
    const r = toResult({ type: 'result', subtype: 'success', result: '收到' }, '', 'sid-1');
    expect(r.ok).toBe(true);
    expect(r.text).toBe('收到');
  });

  it('没有 result 行时退回流式累计', () => {
    const r = toResult(undefined, '流式拼出来的话', 'sid-1');
    expect(r.ok).toBe(true);
    expect(r.text).toBe('流式拼出来的话');
  });

  it('is_error 即使有正文也算失败（不能当成「正常但没说话」）', () => {
    const r = toResult(
      { type: 'result', subtype: 'success', is_error: true, result: '出错了' },
      '',
      'sid-1',
    );
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it('subtype 非 success 也算失败', () => {
    const r = toResult({ type: 'result', subtype: 'error_max_turns', result: '' }, '', null);
    expect(r.ok).toBe(false);
  });

  it('带上会话 id 与美元花费（三家唯一能给金额的）', () => {
    const r = toResult(
      { type: 'result', subtype: 'success', result: 'x', session_id: 'sid-9', total_cost_usd: 0.05 },
      '',
      null,
    );
    expect(r.sessionId).toBe('sid-9');
    expect(r.costUsd).toBeCloseTo(0.05);
  });
});

// ─── Codex ────────────────────────────────────────────────

describe('Codex 通道：参数（差异最大的地方）', () => {
  it('续聊是 `exec resume <id>` 子命令，不是 --resume flag', () => {
    // 写成 flag 会被当成未知参数；更坏的情况是静默另起新会话导致每轮失忆
    const args = buildCodexArgs({ prompt: 'hi', sessionId: 'sid-9' });
    expect(args.slice(0, 3)).toEqual(['exec', 'resume', 'sid-9']);
    expect(args).not.toContain('--resume');
  });

  it('首次发言不出现 resume 子命令', () => {
    const args = buildCodexArgs({ prompt: 'hi', sessionId: null });
    expect(args[0]).toBe('exec');
    expect(args).not.toContain('resume');
  });

  it('必须带 --json：纯文本模式混满装饰行，清洗不可靠', () => {
    const args = buildCodexArgs({ prompt: 'hi', sessionId: null });
    expect(args).toContain('--json');
  });

  it('显式指定只读沙箱（不依赖默认值变化）', () => {
    const args = buildCodexArgs({ prompt: 'hi', sessionId: null });
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(args.join(' ')).not.toContain('danger-full-access');
    expect(args.join(' ')).not.toContain('workspace-write');
  });

  it('续聊时不能传 --sandbox，改用 -c sandbox_mode（实测否则直接报错退出）', () => {
    // `codex exec resume` 不接受 --sandbox：
    //   tip: to pass '--sandbox' as a value, use '-- --sandbox'
    // 这是端到端测试抓到的真 bug —— 单看参数「像是对的」，跑起来整轮失败。
    const args = buildCodexArgs({ prompt: 'hi', sessionId: 'sid-9' });
    expect(args).not.toContain('--sandbox');
    // 但只读要求不能放弃：用配置覆盖表达
    expect(args).toContain('-c');
    expect(args.join(' ')).toContain('sandbox_mode="read-only"');
  });

  it('默认跳过 git 仓库检查（实测无此参数会报 Not inside a trusted directory）', () => {
    expect(buildCodexArgs({ prompt: 'hi', sessionId: null })).toContain('--skip-git-repo-check');
  });

  it('只有传了 model 才加 --model', () => {
    expect(buildCodexArgs({ prompt: 'h', sessionId: null })).not.toContain('--model');
    const args = buildCodexArgs({ prompt: 'h', sessionId: null, model: 'gpt-6.1-sol' });
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-6.1-sol');
  });
});

describe('Codex 通道：输出解析', () => {
  const empty = () => ({
    threadId: null,
    text: '',
    tokens: 0,
    error: null,
    tools: [],
    results: [],
  });

  it('从 thread.started 取会话 id（续聊钥匙）', () => {
    const s = empty();
    consumeCodexEvent(
      JSON.stringify({ type: 'thread.started', thread_id: 'thread-abc' }),
      s,
    );
    expect(s.threadId).toBe('thread-abc');
  });

  it('从 agent_message 取正文', () => {
    const s = empty();
    consumeCodexEvent(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: '收到' },
      }),
      s,
    );
    expect(s.text).toBe('收到');
  });

  it('多条 agent_message 按顺序拼接', () => {
    const s = empty();
    for (const t of ['第一段', '第二段']) {
      consumeCodexEvent(
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: t } }),
        s,
      );
    }
    expect(s.text).toBe('第一段\n\n第二段');
  });

  it('从 turn.completed 的 usage 取 token 总数', () => {
    const s = empty();
    consumeCodexEvent(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 10060, output_tokens: 2, cached_input_tokens: 0 },
      }),
      s,
    );
    expect(s.tokens).toBe(10062);
  });

  it('配置告警记为 error 但不影响正文（实测每次都会出现两条）', () => {
    const s = empty();
    consumeCodexEvent(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'error', message: 'Codex is ignoring 2 unrecognized settings...' },
      }),
      s,
    );
    consumeCodexEvent(
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '正常回答' } }),
      s,
    );
    // 告警被记录，但正文仍在 —— 调用方以「正文是否为空」判成败，不受告警影响
    expect(s.error).toContain('Codex is ignoring');
    expect(s.text).toBe('正常回答');
  });

  it('无关事件（turn.started）不改变状态', () => {
    const s = empty();
    consumeCodexEvent(JSON.stringify({ type: 'turn.started' }), s);
    expect(s).toEqual(empty());
  });

  it('非 JSON 噪声行不抛错', () => {
    const s = empty();
    expect(() => consumeCodexEvent('Reading additional input from stdin...', s)).not.toThrow();
    expect(s.text).toBe('');
  });
});

// ─── Gemini ───────────────────────────────────────────────

describe('Gemini 通道：参数', () => {
  it('续聊用 --resume flag（与 Claude 同构，与 Codex 不同）', () => {
    const args = buildGeminiArgs({ prompt: 'hi', sessionId: 'sid-1', newSessionId: 'u' });
    expect(args[args.indexOf('--resume') + 1]).toBe('sid-1');
    expect(args).not.toContain('--session-id');
  });

  it('首次发言用 --session-id', () => {
    const args = buildGeminiArgs({ prompt: 'hi', sessionId: null, newSessionId: 'uuid-x' });
    expect(args[args.indexOf('--session-id') + 1]).toBe('uuid-x');
  });

  it('必须带 stream-json', () => {
    const args = buildGeminiArgs({ prompt: 'hi', sessionId: null, newSessionId: 'u' });
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
  });

  it('用 plan 模式（只读），不允许自动编辑', () => {
    const args = buildGeminiArgs({ prompt: 'hi', sessionId: null, newSessionId: 'u' });
    expect(args[args.indexOf('--approval-mode') + 1]).toBe('plan');
    expect(args.join(' ')).not.toContain('auto_edit');
    expect(args.join(' ')).not.toContain('yolo');
  });

  it('必须显式信任工作区（headless 不信任会 Fatal，且会把 plan 静默降级成 default）', () => {
    // 实测 0.71.1：不信任目录时 headless 直接退出码 55，
    // 更要紧的是 plan 会静默变 default —— 只读纪律就此失效。
    // 用环境变量而不是 --skip-trust：老版本 yargs strict() 不认该 flag 会整轮跑挂。
    expect(geminiChannelEnv()).toEqual({ GEMINI_CLI_TRUST_WORKSPACE: 'true' });
  });

  it('--skip-trust 不进参数（老版本 gemini 会因未知参数直接退出）', () => {
    const args = buildGeminiArgs({ prompt: 'hi', sessionId: null, newSessionId: 'u' });
    expect(args).not.toContain('--skip-trust');
  });
});

describe('Gemini 通道：认证与信任识别', () => {
  it('识别官方认证提示（实测原文）', () => {
    const real =
      'Please set an Auth method in your /Users/x/.gemini/settings.json or specify one of ' +
      'the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI';
    // 必须识别成「去登录」而不是「Gemini 装坏了」
    expect(looksLikeAuthError(real)).toBe(true);
  });

  it('普通错误不被误判为认证问题', () => {
    expect(looksLikeAuthError('网络超时')).toBe(false);
    expect(looksLikeAuthError('')).toBe(false);
  });

  it('识别工作区未信任提示（实测原文，退出码 55）', () => {
    // 登录完成后才会撞到这道坎：两段英文都像「报错」，
    // 但用户要做的事不同（去信任目录，而不是去登录）
    const real =
      'Gemini CLI is not running in a trusted directory. To proceed, either use `--skip-trust`, ' +
      'set the `GEMINI_CLI_TRUST_WORKSPACE=true` environment variable, or trust this directory';
    expect(looksLikeTrustError(real)).toBe(true);
    // 信任问题不该被认成认证问题，否则界面会把用户指去登录
    expect(looksLikeAuthError(real)).toBe(false);
  });
});

describe('Gemini 通道：stream-json 解析（实测事件结构）', () => {
  const empty = (): GeminiState => ({
    accumulated: '',
    sessionId: null,
    plain: [],
    error: null,
  });

  it('init 行给出续聊钥匙（旧实现漏了它，导致每轮失忆）', () => {
    const s = empty();
    consumeGeminiLine(
      JSON.stringify({ type: 'init', timestamp: 't', session_id: 'f3e98223-25d4', model: 'auto' }),
      s,
    );
    expect(s.sessionId).toBe('f3e98223-25d4');
  });

  it('assistant 的 message 是增量片段，按序拼接（旧实现认成了 stream_event）', () => {
    const s = empty();
    consumeGeminiLine(
      JSON.stringify({ type: 'message', role: 'assistant', content: '你好', delta: true }),
      s,
    );
    consumeGeminiLine(
      JSON.stringify({ type: 'message', role: 'assistant', content: '，我是 Gemini。', delta: true }),
      s,
    );
    expect(s.accumulated).toBe('你好，我是 Gemini。');
  });

  it('user 的 message 是提示词回显，不能混进台词', () => {
    const s = empty();
    consumeGeminiLine(JSON.stringify({ type: 'message', role: 'user', content: 'hi' }), s);
    expect(s.accumulated).toBe('');
  });

  it('delta: false 表示整段重发，覆盖而不是追加', () => {
    const s = empty();
    consumeGeminiLine(
      JSON.stringify({ type: 'message', role: 'assistant', content: '半截', delta: true }),
      s,
    );
    consumeGeminiLine(
      JSON.stringify({ type: 'message', role: 'assistant', content: '完整一段', delta: false }),
      s,
    );
    expect(s.accumulated).toBe('完整一段');
  });

  it('result.status=error 记失败原因（不能当成「正常但没说话」）', () => {
    const s = empty();
    consumeGeminiLine(
      JSON.stringify({
        type: 'result',
        status: 'error',
        error: { type: 'Error', message: '[API Error: quota exceeded]' },
      }),
      s,
    );
    expect(s.error).toContain('quota exceeded');
  });

  it('result.status=success 清不掉已有正文，只是终态', () => {
    const s = empty();
    consumeGeminiLine(
      JSON.stringify({ type: 'message', role: 'assistant', content: '答', delta: true }),
      s,
    );
    consumeGeminiLine(
      JSON.stringify({ type: 'result', status: 'success', stats: { output_tokens: 12 } }),
      s,
    );
    expect(s.error).toBeNull();
    expect(s.accumulated).toBe('答');
  });

  it('warning 级的 error 事件不算失败（如循环检测提示）', () => {
    const s = empty();
    consumeGeminiLine(
      JSON.stringify({ type: 'error', severity: 'warning', message: 'Loop detected' }),
      s,
    );
    expect(s.error).toBeNull();
  });

  it('超长错误正文截断到首行，别把聊天记录撑爆', () => {
    const s = empty();
    const huge = `[API Error: bad request]\n${'x'.repeat(5000)}`;
    consumeGeminiLine(
      JSON.stringify({ type: 'result', status: 'error', error: { message: huge } }),
      s,
    );
    expect(s.error?.length).toBeLessThan(400);
    expect(s.error).toContain('bad request');
  });

  it('tool_use / tool_result 不是台词', () => {
    const s = empty();
    consumeGeminiLine(JSON.stringify({ type: 'tool_use', tool_name: 'read_file' }), s);
    consumeGeminiLine(JSON.stringify({ type: 'tool_result', status: 'success' }), s);
    expect(s.accumulated).toBe('');
  });

  it('非 JSON 噪声行不抛错（text 模式兜底仍能出正文）', () => {
    const s = empty();
    expect(() => consumeGeminiLine('Reading additional input...', s)).not.toThrow();
    expect(s.plain).toEqual(['Reading additional input...']);
  });
});

// ─── 注册表 ───────────────────────────────────────────────

describe('通道注册表', () => {
  it('八家都已注册（顺序即一级侧边栏顺序）', () => {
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
    for (const p of PROVIDER_ORDER) expect(getChannel(p)).not.toBeNull();
  });

  it('未知 provider 返回 null（调用方据此给出「不支持的厂商」）', () => {
    expect(getChannel('openai')).toBeNull();
    expect(getChannel('')).toBeNull();
  });

  it('展示名正确', () => {
    expect(providerLabel('claude')).toBe('Claude');
    expect(providerLabel('codex')).toBe('Codex');
    expect(providerLabel('gemini')).toBe('Gemini');
  });

  it('未知 provider 的展示名原样返回（便于将来扩展）', () => {
    expect(providerLabel('some-new-vendor')).toBe('some-new-vendor');
  });

  it('每个通道的 provider 字段与注册键一致', () => {
    for (const p of PROVIDER_ORDER) {
      expect(getChannel(p)?.provider).toBe(p);
    }
  });
});

// ─── 工具过程（27 号稿 M1） ──────────────────────────────

describe('Claude 通道：工具过程', () => {
  const state = (): ClaudeState => ({
    accumulated: '',
    final: undefined,
    sessionId: null,
    tools: [],
    seenTools: new Set<string>(),
    results: [],
    seenResults: new Set<string>(),
    startedAt: new Map<string, number>(),
  });

  const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input }] },
  });

  it('Edit 的 old/new 变成片段与「本次编辑」增删', () => {
    const s = state();
    collectToolCalls(
      toolUse('tu-1', 'Edit', {
        file_path: 'src/a.ts',
        old_string: 'const a = 1\nconst b = 2',
        new_string: 'const a = 1\nconst b = 3\nconst c = 4',
      }),
      s,
    );
    expect(s.tools[0]).toMatchObject({
      kind: 'edit',
      stepId: 'tu-1',
      removedLines: 2,
      addedLines: 3,
    });
    expect(s.tools[0].diffExcerpt).toContain('const b = 2');
    expect(s.tools[0].diffExcerpt).toContain(TOOL_DIFF_SEPARATOR);
  });

  it('tool_result 与 tool_use 按 id 配对：状态、耗时、输出尾', () => {
    const s = state();
    collectToolCalls(toolUse('tu-2', 'Bash', { command: 'pnpm test' }), s);
    collectToolResults(
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu-2',
              is_error: true,
              content: 'boom sk-abcdefghijklmnop1234',
            },
          ],
        },
      },
      s,
    );
    expect(s.results[0]).toMatchObject({ stepId: 'tu-2', status: 'fail' });
    expect(s.results[0].durationMs).toBeGreaterThanOrEqual(0);
    // 密钥在归一化时消掉，展示与落库共用这一份文本
    expect(s.results[0].outputTail).toContain('sk-***');
    expect(s.results[0].outputTail).not.toContain('abcdefghijklmnop');
  });

  it('文本块数组形态的 tool_result 也能拼出输出', () => {
    const s = state();
    collectToolCalls(toolUse('tu-3', 'Bash', { command: 'echo hi' }), s);
    collectToolResults(
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu-3', content: [{ type: 'text', text: 'hi' }] },
          ],
        },
      },
      s,
    );
    expect(s.results[0].outputTail).toBe('hi');
    expect(s.results[0].status).toBe('ok');
  });

  it('读文件的 tool_result 不落输出尾（整篇文件会淹没时间线）', () => {
    const s = state();
    collectToolCalls(toolUse('tu-4', 'Read', { file_path: 'README.md' }), s);
    collectToolResults(
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: 'tu-4', content: '整篇文件内容' }],
        },
      },
      s,
    );
    expect(s.results[0].status).toBe('ok');
    expect(s.results[0].outputTail).toBeUndefined();
  });

  it('重复的 tool_result 只记一次（不能把耗时覆盖成第二次）', () => {
    const s = state();
    collectToolCalls(toolUse('tu-5', 'Bash', { command: 'ls' }), s);
    const result = {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tu-5', content: 'ok' }] },
    };
    collectToolResults(result, s);
    collectToolResults(result, s);
    expect(s.results).toHaveLength(1);
  });
});

describe('Codex 通道：工具过程', () => {
  const state = (): CodexState => ({
    threadId: null,
    text: '',
    tokens: 0,
    error: null,
    tools: [],
    results: [],
  });

  it('command_execution 记退出码与输出尾', () => {
    const s = state();
    consumeCodexEvent(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'cmd_1',
          type: 'command_execution',
          command: 'pnpm test',
          exit_code: 0,
          aggregated_output: 'all tests passed',
        },
      }),
      s,
    );
    expect(s.tools[0]).toMatchObject({ kind: 'run', stepId: 'cmd_1' });
    expect(s.results[0]).toMatchObject({ stepId: 'cmd_1', status: 'ok', exitCode: 0 });
    expect(s.results[0].outputTail).toContain('all tests passed');
  });

  it('非零退出码记失败；缺结局字段时记 unknown 不冒充成功', () => {
    const s = state();
    consumeCodexEvent(
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'cmd_2', type: 'command_execution', command: 'false', exit_code: 2 },
      }),
      s,
    );
    expect(s.results[0].status).toBe('fail');
    expect(s.results[0].exitCode).toBe(2);

    const s2 = state();
    consumeCodexEvent(
      JSON.stringify({
        type: 'item.completed',
        item: { id: 'cmd_3', type: 'command_execution', command: 'maybe' },
      }),
      s2,
    );
    expect(s2.results[0].status).toBe('unknown');
  });

  it('file_change 记全量文件数，成败不冒充', () => {
    const s = state();
    consumeCodexEvent(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'fc_1',
          type: 'file_change',
          changes: [{ path: 'a.ts' }, { path: 'b.ts' }],
        },
      }),
      s,
    );
    expect(s.tools[0]).toMatchObject({ kind: 'edit', detail: 'a.ts', fileCount: 2, stepId: 'fc_1' });
    expect(s.results[0]).toMatchObject({ stepId: 'fc_1', status: 'unknown' });
  });
});
