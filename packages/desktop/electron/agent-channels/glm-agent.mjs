#!/usr/bin/env node
/**
 * zh-instruct-agent —— 直连 OpenAI 兼容端点的 Agent CLI（零依赖，Node ≥ 20）
 *
 * ## 为什么它住在仓库里，而不是 ~/.local/bin
 *
 * `glm.ts` 把这个文件当**生产依赖**：没有它，GLM 通道的每一次发言都会 spawn 失败。
 * 原先它只存在于某台机器的 `tools/zh-glm-agent/` 下，而承载它的 `glm` 壳
 * 硬编码了该机器的绝对路径 —— 换台机器、或用户装的是打包版，GLM 成员就静默
 * 变灰，且报错指向一个用户不认识的路径。
 *
 * 现在它随 `electron/agent-channels/` 一起发布，由 `glm.ts` 按
 * `resolveGlmAgentPath()` 定位（dev 读源码，打包读 `app.asar.unpacked`），
 * 用 `process.execPath` 起 —— 不依赖 PATH 里的任何壳，也不依赖用户的 node 版本。
 *
 * ## 为什么需要它
 *   码盾的群聊成员是「起一个 CLI 子进程」来跑的（gemini / claude / codex …）。
 *   智谱没有官方 Agent CLI；Gemini 官方 CLI 在本机已废、且需要 VPN 才能连外网。
 *   于是我们用一个自带的、直连 OpenAI 兼容端点的 CLI 顶上空位：
 *   它对外讲各通道那套 stream-json 契约，对内直接 POST /chat/completions。
 *
 * 一份实现跑两个成员，按 `ZH_INSTRUCT_PROFILE` 选档（默认 glm）：
 *   glm    → 真智谱端点（ZHIPU_*）；本机 glm 壳把它覆盖成本地代理
 *   gemini → 本地代理（GEMINI_PROXY_*）：免 VPN
 *
 * 每个档位的端点 / 模型 / Key 全走环境变量，取值来源见 {@link PROFILES}。
 *
 * 命令行契约（沿用 gemini/claude 那套，方便直接套进现有通道）：
 *   <bin> -p <prompt> [--resume <id> | --session-id <id>] [--model <m>]
 *         --output-format stream-json [--approval-mode plan|auto_edit] [--skip-trust]
 *
 * 输出事件（逐行 JSON，与 gemini 的 stream-json 同构）：
 *   {"type":"init","session_id":"...","model":"..."}
 *   {"type":"message","role":"assistant","content":"增量片段","delta":true}
 *   {"type":"result","status":"success","session_id":"...","stats":{"output_tokens":N}}
 *   {"type":"result","status":"error","error":{"message":"..."}}
 */
import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { realpathSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, basename, sep } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';

/**
 * 成员档位：一份实现，两个身份。
 *
 * 每档只声明「哪个环境变量装什么」，值由启动壳注入（见 ~/.local/bin/glm、gemini-proxy）。
 * 会话目录按档分开，避免 glm 与 gemini 的历史互相串。
 */
const PROFILES = {
  glm: {
    label: 'GLM',
    baseEnv: 'ZHIPU_BASE_URL',
    keyEnv: 'ZHIPU_API_KEY',
    altKeyEnv: 'GLM_API_KEY',
    modelEnv: 'ZHIPU_MODEL',
    defaultBase: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4.6',
    defaultKey: '',
    sessionDir: '.zh-glm-agent',
  },
  gemini: {
    label: 'Gemini',
    baseEnv: 'GEMINI_PROXY_BASE_URL',
    keyEnv: 'GEMINI_PROXY_API_KEY',
    altKeyEnv: '',
    modelEnv: 'GEMINI_PROXY_MODEL',
    // 默认就指向本地代理：用户诉求是「免 VPN 也能用」
    defaultBase: 'http://127.0.0.1:9182/v1',
    defaultModel: 'gemini-4-carbon',
    defaultKey: 'sk-local-placeholder',
    sessionDir: '.zh-instruct-agent',
  },
  cursor: {
    label: 'Cursor',
    baseEnv: 'CURSOR_PROXY_BASE_URL',
    keyEnv: 'CURSOR_PROXY_API_KEY',
    altKeyEnv: '',
    modelEnv: 'CURSOR_PROXY_MODEL',
    // Cursor 的网关档：官方 CLI 账户不可用时，走本机 9182 的 Cursor 模型。
    // 只在 ZH_CURSOR_MODE=proxy 时由应用起这个档位。
    defaultBase: 'http://127.0.0.1:9182/v1',
    defaultModel: 'grok-4.7',
    defaultKey: 'sk-local-placeholder',
    sessionDir: '.zh-cursor-agent',
  },
};

const MAX_TOOL_ROUNDS = 12;
const SHELL_TIMEOUT_MS = 30_000;

/** 逐行输出一个事件到 stdout（stdout 只放事件，日志一律走 stderr） */
function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function log(msg) {
  process.stderr.write(`[zh-glm-agent] ${msg}\n`);
}

/** 极简参数解析：只认我们契约里的那几个 */
function parseArgv(argv) {
  const out = { prompt: '', sessionId: null, resume: null, model: null, approvalMode: 'plan' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-p' || a === '--prompt') out.prompt = argv[(i += 1)] ?? '';
    else if (a === '--resume') out.resume = argv[(i += 1)] ?? null;
    else if (a === '--session-id') out.sessionId = argv[(i += 1)] ?? null;
    else if (a === '--model') out.model = argv[(i += 1)] ?? null;
    else if (a === '--approval-mode') out.approvalMode = argv[(i += 1)] ?? 'plan';
    // --output-format / --skip-trust 对我们无副作用：契约对齐而已，吞掉即可
  }
  return out;
}

function activeProfile() {
  const name = (process.env.ZH_INSTRUCT_PROFILE || 'glm').trim();
  return PROFILES[name] ?? PROFILES.glm;
}

function resolveConfig(args) {
  const p = activeProfile();
  const base = (process.env[p.baseEnv] || p.defaultBase).replace(/\/+$/, '');
  const model = (args.model || process.env[p.modelEnv] || p.defaultModel).trim();
  const apiKey = process.env[p.keyEnv] || (p.altKeyEnv ? process.env[p.altKeyEnv] : '') || p.defaultKey || '';
  return {
    profile: p,
    url: `${base}/chat/completions`,
    base,
    model,
    apiKey,
    canWrite: args.approvalMode === 'auto_edit' || args.approvalMode === 'yolo',
    workspace: process.cwd(),
  };
}

function sessionFile(config, id) {
  return resolve(homedir(), config.profile.sessionDir, 'sessions', `${id}.json`);
}

async function loadSession(config, id) {
  try {
    const raw = await fsp.readFile(sessionFile(config, id), 'utf8');
    const obj = JSON.parse(raw);
    return Array.isArray(obj.messages) ? obj.messages : [];
  } catch {
    return [];
  }
}

async function saveSession(config, id, messages) {
  const file = sessionFile(config, id);
  await fsp.mkdir(dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify({ messages }, null, 0), 'utf8');
}

/** 工具定义：只读档给读/列，写档追加写/跑 */
function buildTools(config) {
  const readTools = [
    fn('read_text_file', '读取工作区内的文本文件。', { path: { type: 'string' } }, ['path']),
    fn('list_directory', '列出工作区内某个目录的文件和子目录。', { path: { type: 'string' } }, ['path']),
  ];
  if (!config.canWrite) return readTools;
  return [
    ...readTools,
    fn('write_text_file', '创建或覆盖工作区内的文本文件，父目录自动创建。', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
    fn('run_command', '在工作区内执行 shell 命令，超时 30 秒。', { command: { type: 'string' } }, ['command']),
  ];
}

function fn(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

/** 路径沙箱：realpath + relative，挡住 ../../ 与符号链接逃逸 */
function resolveInsideWorkspace(config, rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) throw new Error('路径为空');
  const rootRaw = config.workspace;
  let root;
  try {
    root = realpathSync(rootRaw);
  } catch {
    throw new Error(`工作区不存在：${rootRaw}`);
  }
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(root, rawPath);
  let probe = abs;
  const missing = [];
  while (!existsSync(probe)) {
    missing.unshift(basename(probe));
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const base = existsSync(probe) ? realpathSync(probe) : probe;
  const target = missing.length ? resolve(base, ...missing) : base;
  const rel = relative(root, target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`越界：${rawPath}`);
  }
  return target;
}

function runShell(config, command) {
  return new Promise((done) => {
    execFile('/bin/sh', ['-lc', command], { cwd: config.workspace, timeout: SHELL_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout}${stderr ? `\n${stderr}` : ''}`.slice(-8000);
      if (err) done({ exitCode: err.code ?? 1, output: out || String(err.message) });
      else done({ exitCode: 0, output: out });
    });
  });
}

async function executeTool(config, name, args) {
  switch (name) {
    case 'read_text_file':
      return { path: args.path, content: await fsp.readFile(resolveInsideWorkspace(config, args.path), 'utf8') };
    case 'list_directory': {
      const dir = resolveInsideWorkspace(config, args.path || '.');
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      return { path: args.path || '.', entries: entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)) };
    }
    case 'write_text_file': {
      const target = resolveInsideWorkspace(config, args.path);
      await fsp.mkdir(dirname(target), { recursive: true });
      await fsp.writeFile(target, String(args.content ?? ''), 'utf8');
      return { path: args.path, bytes: Buffer.byteLength(String(args.content ?? '')) };
    }
    case 'run_command':
      if (!config.canWrite) return { error: '只读档（plan）不允许执行命令' };
      return runShell(config, String(args.command ?? ''));
    default:
      return { error: `未知工具：${name}` };
  }
}

/** 把 SSE 增量里的工具名聚合：本类端点会在每个分片重复下发完整名 */
function mergeToolName(cur, frag) {
  if (!frag) return cur;
  if (!cur) return frag;
  if (frag === cur || cur.endsWith(frag)) return cur;
  if (frag.startsWith(cur)) return frag;
  return cur + frag;
}

function collectToolCalls(map, index, delta) {
  const cur = map.get(index) ?? { id: '', name: '', arguments: '' };
  if (delta.id) cur.id = delta.id;
  if (delta.function?.name) cur.name = mergeToolName(cur.name, delta.function.name);
  if (delta.function?.arguments) cur.arguments += delta.function.arguments;
  map.set(index, cur);
}

/** 一次 chat/completions 请求；流式解析，delta 逐块回调，返回 {text, toolCalls, finishReason, usage} */
async function complete(config, messages, tools, signal) {
  const body = { model: config.model, stream: true, messages };
  if (tools?.length) body.tools = tools;

  const res = await fetch(config.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 1000);
    throw new Error(`HTTP ${res.status}（模型 ${config.model}）：${detail}`);
  }

  const contentType = res.headers.get('content-type') || '';
  const calls = new Map();
  let text = '';
  let finishReason = 'stop';
  let usage = null;

  if (res.body && !/application\/json/i.test(contentType)) {
    const decoder = new TextDecoder('utf8');
    let buffer = '';
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '').trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let msg;
        try {
          msg = JSON.parse(payload);
        } catch {
          continue;
        }
        if (msg.usage) usage = msg.usage;
        const choice = msg.choices?.[0] ?? {};
        const delta = choice.delta ?? choice.message ?? {};
        if (delta.content) {
          text += delta.content;
          emit({ type: 'message', role: 'assistant', content: String(delta.content), delta: true });
        }
        for (const call of delta.tool_calls ?? []) collectToolCalls(calls, call.index ?? 0, call);
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
    }
  } else {
    const data = await res.json();
    usage = data.usage ?? null;
    const choice = data.choices?.[0] ?? {};
    if (choice.message?.content) {
      text = String(choice.message.content);
      emit({ type: 'message', role: 'assistant', content: text, delta: true });
    }
    for (const [i, call] of (choice.message?.tool_calls ?? []).entries()) {
      collectToolCalls(calls, i, { id: call.id, function: call.function });
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }

  return {
    text,
    finishReason,
    usage,
    toolCalls: [...calls.entries()].sort(([a], [b]) => a - b).map(([, c]) => ({
      id: c.id || `call_${randomUUID().slice(0, 8)}`,
      type: 'function',
      function: { name: c.name, arguments: c.arguments || '{}' },
    })),
  };
}

function systemPrompt(config) {
  return [
    `你是「码盾群聊」里的 ${config.profile.label} 成员，直连大模型端点。`,
    `当前工作区：${config.workspace}。`,
    config.canWrite
      ? '你可以读写工作区文件并执行本地命令（仅在必要时）。'
      : '本轮是只读档：只能读文件和列目录，不要尝试写文件或执行命令。',
    '回答用中文，简洁直接；执行工具后要给用户一句总结。',
  ].join('\n');
}

/** 主循环：请求 → 工具 → 回灌 → 再请求 */
async function runTurn(config, history, prompt) {
  const messages = [{ role: 'system', content: systemPrompt(config) }, ...history, { role: 'user', content: String(prompt) }];
  const tools = buildTools(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000);

  let replyText = '';
  let toolRounds = 0;
  try {
    // 轮次循环必然串行：第 N+1 轮的 messages 含第 N 轮的工具结果，没有可并行的独立性。
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      // eslint-disable-next-line perf/perf-no-serial-await -- 轮次依赖上一轮结果，不能并行
      const res = await complete(config, messages, tools, controller.signal);
      replyText = res.text;
      if (res.toolCalls.length === 0) {
        messages.push({ role: 'assistant', content: replyText });
        return { messages, usage: res.usage, finish: res.finishReason };
      }
      messages.push({ role: 'assistant', content: replyText || null, tool_calls: res.toolCalls });
      // 工具**必须按模型给的顺序逐个执行**，不能并行：同一轮里常见的组合是
      // 「先 write_text_file，再 run_command 跑它」，并发会让命令读到写之前的文件。
      // 工具结果也按序回灌，顺序是模型理解上下文的依据。
      for (const call of res.toolCalls) {
        toolRounds += 1;
        let result;
        try {
          const parsed = JSON.parse(call.function.arguments || '{}');
          result = await executeTool(config, call.function.name, parsed);
          if (result?.error) log(`工具 ${call.function.name} 失败：${result.error}`);
        } catch (err) {
          result = { error: String(err?.message ?? err) };
          // 只记 stderr：stdout 是事件通道，混进日志会让通道解析器吃到非 JSON 行
          log(`工具 ${call.function.name} 抛错：${result.error}`);
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
      if (round === MAX_TOOL_ROUNDS) break;
    }
    // 只调工具没总结：追问一次，否则用户只看到「执行了 N 步」
    if (toolRounds > 0) {
      messages.push({ role: 'user', content: '请直接根据上面的工具结果，用中文简洁总结：做了什么、关键结果、还有哪些没完成。不要再调用工具。' });
      const summary = await complete(config, messages, null, controller.signal);
      messages.push({ role: 'assistant', content: summary.text });
      return { messages, usage: summary.usage, finish: summary.finishReason };
    }
    messages.push({ role: 'assistant', content: replyText });
    return { messages, usage: null, finish: 'stop' };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const raw = process.argv.slice(2);
  // 码盾的通道探测跑的是 `<bin> --version`：必须快速返回，不能真发一次 API 请求
  if (raw.includes('--version') || raw.includes('-V')) {
    process.stdout.write(`${activeProfile().label} · zh-instruct-agent 1.0.0\n`);
    return;
  }
  const args = parseArgv(raw);
  const config = resolveConfig(args);
  const sessionId = args.resume || args.sessionId || randomUUID();

  emit({ type: 'init', session_id: sessionId, model: config.model });

  if (!config.apiKey) {
    const hint = config.profile.label === 'GLM' ? 'ZHIPU_API_KEY（或 GLM_API_KEY）' : `${config.profile.keyEnv}`;
    emit({ type: 'result', status: 'error', session_id: sessionId, error: { message: `缺少 ${config.profile.label} 的 API Key：请设置 ${hint}。` } });
    process.exitCode = 41;
    return;
  }

  const history = args.resume ? await loadSession(config, sessionId) : [];
  try {
    const { messages, usage } = await runTurn(config, history, args.prompt);
    await saveSession(config, sessionId, messages);
    const outputTokens = usage?.completion_tokens ?? usage?.output_tokens;
    emit({ type: 'result', status: 'success', session_id: sessionId, stats: { output_tokens: typeof outputTokens === 'number' ? outputTokens : undefined } });
  } catch (err) {
    const message = String(err?.message ?? err).split('\n')[0].slice(0, 300);
    emit({ type: 'result', status: 'error', session_id: sessionId, error: { message } });
    process.exitCode = 1;
  }
}

main();
