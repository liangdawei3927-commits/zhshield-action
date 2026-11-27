/**
 * 群聊一轮讨论的执行器（主进程侧）。
 *
 * ## 默认并发
 *
 * 跨厂商群聊的价值在于「同时看多家观点」，故默认并发：所有被选中的参与者
 * 同时开跑，一轮耗时 = 最慢那家，而不是各家之和。
 *
 * 代价是首轮「各说各话」——它们看不到本轮别人的话。这是用户明确选择的取舍：
 * 想要互相反驳就用第二轮（那时各家会话里已有上一轮内容），或切到串行模式。
 *
 * 串行模式保留：`serial: true` 时后者能看到前者。适合「就想看它们互掐」，
 * 但 N 家一轮可能 2-3 分钟。
 *
 * ## 失败处理
 *
 * 单个参与者失败不中断整轮：记一条失败占位继续，只要还有人能说话讨论仍有价值。
 * 全部失败才报整体错误。失败原因必须可操作（未登录 / 找不到命令 / 超时各不同）。
 */
import type { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  addChatSessionCost,
  appendChatMessage,
  insertChatWriteRound,
  setChatAgentSessionId,
} from '@zh/db';
import {
  buildChatPrompt,
  normalizeChatPermission,
  shouldRunSerial,
  type ChatAgent,
  type ChatMessage,
  type ChatPermission,
} from '../../src/agent-chat/chat-core';
import { canWriteFiles } from '../../src/agent-chat/chat-permission';
import { getChannel, providerLabel, verifyCommand } from '../agent-channels/registry';
import type { ChannelRunResult } from '../agent-channels/types';
import { mcpConfigPathFor, type PreparedMcp } from '../mcp-prepare';
import { mcpPromptNote } from '../agent-channels/mcp-injection';
import type { McpTier } from '../mcp-tier';
import { finishWriteAudit, snapshotWorkspace, type WorkspaceSnapshot } from './chat-write-audit';
import {
  beginWriteRound,
  collectLedgerEntries,
  shouldRecordRound,
  type RoundCapture,
} from './chat-write-ledger';
import type { ChatEvent } from './chat-events-type';
import { toChatMessage } from './chat-agents';

export { toChatMessage };

/**
 * 失败时的正文（导出供单测直接断言：不需要起数据库就能验证文案合成）。
 *
 * 有正文就保留正文（用户能看到模型到底说了什么），但**错误原因不能因此丢掉**。
 *
 * 原实现只在正文为空时才写占位，于是「有正文的失败」会把 `error` 整段丢弃。
 * 这在实际调用里是常态而非边缘情况：未登录时 CLI 会把原因当成「正文」说出来
 * （实测 WorkBuddy：`Authentication required. Please use /login command to sign in ...`），
 * 而真正能指导下一步的是通道给出的可操作提示（「请先 /login」）。
 * 结果是各家的登录问题在界面上都退化成同一句难懂的英文，用户只能来问。
 */
export function failedContent(
  agentName: string,
  text: string,
  error: string | undefined,
): string {
  const body = text.trim();
  const placeholder = `（${agentName}未给出回应：${error ?? '未知错误'}）`;
  if (body === '') return placeholder;
  // 正文里已经含原因时不再重复一遍（Cursor 的报错就会把原文带进正文）
  if (error && body.includes(error)) return body;
  return `${body}\n${placeholder}`;
}

/** 某参与者的一次发言结果（含落库后的消息） */
export interface SpokenResult {
  agent: ChatAgent;
  message: ChatMessage;
  costUsd: number;
  tokens?: number;
}

/**
 * 让一个参与者发言并落库。
 *
 * 失败也返回而不抛错 —— 单个参与者超时不该中断整轮，其他人还有话要说。
 */
export async function speakOnce(opts: {
  db: NonNullable<Parameters<typeof appendChatMessage>[0]>;
  sessionId: string;
  agent: ChatAgent;
  prompt: string;
  projectPath: string | null;
  signal: AbortSignal;
  /** 档位缺省/脏值一律按 discuss 处理，绝不在这一层猜 */
  permission?: ChatPermission;
  /**
   * 本轮已落盘的 MCP 配置与档位；缺省表示不接码盾 MCP。
   *
   * 由 `runRound` 在轮次开始前统一准备（见 `mcp-prepare.ts`），
   * 这里只按 provider 取各自那份路径 —— 各家不再自己写盘。
   */
  mcp?: { prepared: PreparedMcp; tier: McpTier };
  onStream: (agentKey: string, name: string, text: string) => void;
}): Promise<SpokenResult> {
  const { db, sessionId, agent } = opts;

  const channel = getChannel(agent.provider);
  let result: ChannelRunResult;

  if (!channel) {
    // 未知 provider：明确说清是哪一家不支持，而不是静默空台词
    result = {
      ok: false,
      text: '',
      sessionId: agent.sessionId,
      costUsd: 0,
      error: `不支持的厂商通道：${agent.provider}`,
    };
  } else {
    result = await channel.run({
      prompt: opts.prompt,
      model: agent.model ?? undefined,
      sessionId: agent.sessionId,
      cwd: opts.projectPath ?? undefined,
      signal: opts.signal,
      permission: normalizeChatPermission(opts.permission),
      mcp: opts.mcp
        ? {
            configPath: mcpConfigPathFor(opts.mcp.prepared, agent.provider),
            tier: opts.mcp.tier,
          }
        : undefined,
      onStream: (accumulated) => opts.onStream(agent.key, agent.name, accumulated),
    });
  }

  // 首次发言后拿到会话 id：续聊靠它，丢了就失忆
  if (result.sessionId && result.sessionId !== agent.sessionId) {
    setChatAgentSessionId(db, sessionId, agent.key, result.sessionId);
  }

  const failed = !result.ok || result.text.trim() === '';
  // 有正文就保留正文（用户能看到模型说了什么），但错误原因必须一并呈现
  const content = failed
    ? failedContent(`${agent.name}`, result.text, result.error)
    : result.text;

  const row = appendChatMessage(db, {
    sessionId,
    authorKind: 'agent',
    authorKey: agent.key,
    agentSessionId: result.sessionId,
    content,
    costUsd: result.costUsd,
    failed,
  });

  return {
    agent,
    message: toChatMessage(row),
    costUsd: result.costUsd,
    tokens: result.tokens,
  };
}

export interface RoundOpts {
  win: BrowserWindow;
  db: NonNullable<Parameters<typeof appendChatMessage>[0]>;
  sessionId: string;
  projectPath: string | null;
  speakers: readonly ChatAgent[];
  history: readonly ChatMessage[];
  userInput: string;
  signal: AbortSignal;
  /** 串行模式：后者能看到前者。默认 false（并发） */
  serial?: boolean;
  /** 任何写档都会强制串行，故这里只存用户选的档位，不存最终调度方式 */
  permission?: ChatPermission;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
  /**
   * 本轮已落盘的 MCP 配置；缺省表示不接码盾 MCP。
   *
   * 由调用方（`chat-ipc`）在开轮前用 `prepareMcpConfigs` 准备好传进来。
   * 放这里而不是让 `runRound` 自己落盘：落盘要用 `app.getPath('temp')`，
   * 而本模块被单测直接 import —— 顶层碰 Electron API 会让测试加载失败
   * （与 `docs-scan` / `docs-files` 拆分同一条理由）。
   */
  mcp?: { prepared: PreparedMcp; tier: McpTier };
}

/** 并发模式：同时开跑，各自基于「本轮之前的历史 + 用户原话」独立回答 */
async function runConcurrent(
  opts: RoundOpts,
  buildPrompt: (agent: ChatAgent, roundSoFar: readonly ChatMessage[]) => string,
  onStream: (agentKey: string, name: string, text: string) => void,
): Promise<SpokenResult[]> {
  const { win, db, sessionId, speakers, emit } = opts;

  for (const agent of speakers) {
    emit(win, {
      type: 'agent-start',
      agentKey: agent.key,
      name: agent.name,
      provider: agent.provider,
      providerLabel: providerLabel(agent.provider),
    });
  }

  const results = await Promise.all(
    speakers.map((agent) =>
      speakOnce({
        db,
        sessionId,
        agent,
        prompt: buildPrompt(agent, []),
        projectPath: opts.projectPath,
        signal: opts.signal,
        permission: opts.permission,
        mcp: opts.mcp,
        onStream,
      }),
    ),
  );

  // 按 speakers 顺序返回，不按完成顺序：否则界面上的发言顺序每轮都在跳
  return results;
}

/** 串行模式：逐个发言，后者能看到前者并反驳 */
async function runSerial(
  opts: RoundOpts,
  buildPrompt: (agent: ChatAgent, roundSoFar: readonly ChatMessage[]) => string,
  onStream: (agentKey: string, name: string, text: string) => void,
): Promise<SpokenResult[]> {
  const { win, db, sessionId, speakers, emit } = opts;
  const done: SpokenResult[] = [];

  for (const agent of speakers) {
    if (opts.signal.aborted) return done;

    emit(win, {
      type: 'agent-start',
      agentKey: agent.key,
      name: agent.name,
      provider: agent.provider,
      providerLabel: providerLabel(agent.provider),
    });

    const r = await speakOnce({
      db,
      sessionId,
      agent,
      prompt: buildPrompt(
        agent,
        done.map((d) => d.message),
      ),
      projectPath: opts.projectPath,
      signal: opts.signal,
      permission: opts.permission,
      mcp: opts.mcp,
      onStream,
    });
    done.push(r);
  }

  return done;
}

/**
 * 跑完一轮。
 *
 * 并发与串行的差异只在「提示词里带不带本轮已发言者」以及「是否等待」，
 * 其余（失败处理、记账、推送）共用同一套，避免两种模式行为漂移。
 */
/** 逐条推送「这家说完了」事件（两种模式共用同一套收尾口径） */
function emitDone(opts: RoundOpts, results: SpokenResult[]): void {
  for (const r of results) {
    opts.emit(opts.win, {
      type: 'agent-done',
      agentKey: r.agent.key,
      name: r.agent.name,
      provider: r.agent.provider,
      providerLabel: providerLabel(r.agent.provider),
      text: r.message.content,
      costUsd: r.costUsd,
      tokens: r.tokens,
      failed: r.message.failed,
      error: r.message.failed ? '未给出回应' : undefined,
    });
  }
}

/**
 * 全员失败的提示：带上各家的自检命令。
 *
 * 返回 true 表示已告知用户并提前结束本轮（不该再推 round-done）。
 */
function reportAllFailed(opts: RoundOpts, results: SpokenResult[], warning: string | null): boolean {
  const failureCount = results.filter((d) => d.message.failed).length;
  if (results.length === 0 || failureCount !== results.length) return false;

  const cmds = [...new Set(results.map((r) => r.agent.provider))]
    .map((p) => verifyCommand(p))
    .filter((c): c is string => c !== null);
  const howTo = cmds.length > 0 ? `（可分别执行 ${cmds.map((c) => '`' + c + '`').join(' / ')} 验证）` : '';
  opts.emit(opts.win, {
    type: 'error',
    message:
      '所有参与者均未返回结果。请检查各家的登录状态与安装情况' +
      howTo +
      '。' +
      (warning ? `\n${warning}` : ''),
  });
  return true;
}

/**
 * 本轮改动记账（改动账本）。
 *
 * ## 为什么落库失败必须吞掉
 *
 * 账本是**附加价值**，不是讨论的必要环节。数据库写不进去（磁盘满、表锁）时，
 * 正确的行为是「这一轮照常结束，只是没有撤销入口」，而不是让整轮群聊以一条
 * 红色错误收场 —— 用户已经等了几十秒的讨论，不该因为一块附带功能丢掉。
 *
 * ## 为什么「算不出改动」时仍然要记
 *
 * `collectLedgerEntries` 只在 `after` 快照可用时能算出文件列表。但
 * `capture.unavailableReason` 非空（轮前脏文件过多 / 备份写失败）本身就是
 * 一条用户必须知道的事实：这一轮**退不回去**。把它记成 `unavailable` 状态，
 * 界面能明确说「本轮改动无法撤销」；不记的话用户点撤销才发现，正是本仓
 * 反复拒绝的假开关。
 */
function recordWriteLedger(opts: {
  db: RoundOpts['db'];
  sessionId: string;
  capture: RoundCapture | null;
  after: WorkspaceSnapshot | null;
  emit: (win: BrowserWindow, e: ChatEvent) => void;
  win: BrowserWindow;
}): void {
  const { capture, after } = opts;
  if (!capture) return;

  const entries = after?.ok ? collectLedgerEntries(capture, after.stamps) : [];
  if (!shouldRecordRound(capture, entries)) return;

  try {
    insertChatWriteRound(
      opts.db,
      {
        id: capture.roundId,
        sessionId: opts.sessionId,
        projectPath: capture.projectPath,
        baseCommit: capture.baseCommit,
        status: capture.unavailableReason === null ? 'done' : 'unavailable',
        unavailableReason: capture.unavailableReason,
      },
      entries.map((e) => ({
        path: e.path,
        changeKind: e.changeKind,
        dirtyBefore: e.dirtyBefore,
        backupRel: e.backupRel,
      })),
    );
  } catch {
    // 见函数头：账本落不上不该拖垮一轮讨论
    return;
  }

  opts.emit(opts.win, {
    type: 'write-ledger',
    roundId: capture.roundId,
    files: entries.map((e) => ({ path: e.path, changeKind: e.changeKind })),
    unavailableReason: capture.unavailableReason ?? undefined,
  });
}

/**
 * 开轮前的两份留底：范围核对的轮前快照，与改动账本的轮前备份。
 *
 * 两者**必须共用同一份快照**（都靠 `git status -uall`，各跑一次等于白付一次
 * 全仓遍历），且都必须早于任何一家开跑 —— 等 Agent 动过文件再备份，备份到的
 * 就是它改完之后的样子，那个账本毫无意义。
 *
 * 只讨论档两者都不做：它跑的是只读 CLI，不会动文件；留个空账本只会让撤销列表
 * 里多出一堆点不动的轮次。
 */
async function openRound(opts: RoundOpts): Promise<{
  before: WorkspaceSnapshot | null;
  capture: RoundCapture | null;
}> {
  if (!canWriteFiles(opts.permission) || !opts.projectPath) {
    return { before: null, capture: null };
  }
  const before = await snapshotWorkspace(opts.projectPath);
  const capture = await beginWriteRound({
    projectPath: opts.projectPath,
    roundId: randomUUID(),
    snapshot: before,
  });
  return { before, capture };
}

/**
 * 提示词构造器。
 *
 * MCP 未接入 / 接入失败时必须明说「本次无检测数据」，否则模型会编造
 * 「我检查了诊断报告」这种不存在的事实。缺省（外部调用方未传 mcp）时
 * 保持提示词逐字不变，避免旧用例与线上行为漂移。
 */
function makePromptBuilder(
  opts: RoundOpts,
  peers: readonly string[],
): (agent: ChatAgent, roundSoFar: readonly ChatMessage[]) => string {
  return (agent, roundSoFar) => {
    const base = buildChatPrompt({
      agent,
      history: opts.history,
      roundSoFar,
      userInput: opts.userInput,
      firstTime: agent.sessionId === null,
      peers,
      permission: opts.permission,
    });
    if (!opts.mcp) return base;
    const configPath = mcpConfigPathFor(opts.mcp.prepared, agent.provider);
    return base + mcpPromptNote({ configPath, tier: opts.mcp.tier });
  };
}

/** 增量推送器：浮标与 provider 都要跟着 agentKey 补齐，缺了界面上就是空名 */
function makeStreamEmitter(opts: RoundOpts): (agentKey: string, name: string, text: string) => void {
  return (agentKey, name, text) => {
    const agent = opts.speakers.find((a) => a.key === agentKey);
    opts.emit(opts.win, {
      type: 'agent-delta',
      agentKey,
      name,
      provider: agent?.provider ?? '',
      providerLabel: providerLabel(agent?.provider ?? ''),
      text,
    });
  };
}

/**
 * 收尾：轮后核对 + 记账 + 落库推送。
 *
 * 轮后快照只取一次，范围核对与改动账本共用 —— 两轮之间没有任何东西会改变
 * 结果，各跑一次 `git status -uall` 在大仓库上是几百毫秒到数秒的差别。
 */
async function closeRound(
  opts: RoundOpts,
  ctx: { before: WorkspaceSnapshot | null; capture: RoundCapture | null },
  results: SpokenResult[],
): Promise<void> {
  const { win, db, sessionId, emit } = opts;
  const { before, capture } = ctx;

  if (opts.signal.aborted) {
    // 用户主动停止：这一轮本来就没跑完，不拿半截状态去核对范围
    emit(win, { type: 'error', message: '已停止' });
    return;
  }

  const after = before !== null ? await snapshotWorkspace(opts.projectPath as string) : null;
  const warning = await finishWriteAudit(opts.projectPath, opts.permission, before, after);
  recordWriteLedger({ db, sessionId, capture, after, emit, win });

  // 统一落库并推送：两种模式的收尾逻辑不分叉
  emitDone(opts, results);
  if (reportAllFailed(opts, results, warning)) return;

  const totalCost = results.reduce((s, d) => s + d.costUsd, 0);
  const totalTokens = results.reduce((s, d) => s + (d.tokens ?? 0), 0);
  if (totalCost > 0) addChatSessionCost(db, sessionId, totalCost);
  emit(win, {
    type: 'round-done',
    totalCostUsd: totalCost,
    totalTokens,
    warning: warning ?? undefined,
  });
}

export async function runRound(opts: RoundOpts): Promise<void> {
  const { speakers } = opts;

  const ctx = await openRound(opts);
  // 群里其他人的名字：让每家知道自己不是在独白
  const peers = speakers.map((a) => `${a.name}(${providerLabel(a.provider)})`);

  const results = shouldRunSerial(opts.serial, opts.permission)
    ? await runSerial(opts, makePromptBuilder(opts, peers), makeStreamEmitter(opts))
    : await runConcurrent(opts, makePromptBuilder(opts, peers), makeStreamEmitter(opts));

  await closeRound(opts, ctx, results);
}
