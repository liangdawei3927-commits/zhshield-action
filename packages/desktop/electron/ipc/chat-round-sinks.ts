/**
 * 群聊一轮里的三条界面回推通道。
 *
 * ## 为什么单独一个模块
 *
 * 这三条通道只做一件事：把通道/Agent 的原始回调**补齐 provider 等上下文**后
 * 转成 `ChatEvent` 推给界面。它们与「轮次怎么调度」没有关系，留在 `chat-round.ts`
 * 里会让那个文件同时背着调度、记账、事件形状三件事（曾到 434 行）。
 *
 * ## 为什么正文、工具、待办要分成三条事件
 *
 * 用途不同：正文是「它说了什么」，工具进度是「它做了什么」，待办是「它打算做
 * 什么」。混进正文会让用户分不清哪句是模型的话、哪句是我们替它记的动作。
 *
 * ## provider 必须补齐
 *
 * 回调里只带 `agentKey`，而界面要靠 provider 决定图标与配色。缺了它就是空名
 * 空图标 —— 所以在 `speakers` 里反查一次，查不到时退回空串而不是 `undefined`，
 * 免得下游 `providerLabel(undefined)` 崩掉。
 */
import type { BrowserWindow } from 'electron';
import { providerLabel } from '../agent-channels/registry';
import type { ToolCall, ToolCallResult, TodoItem } from '../agent-channels/types';
import type { ChatEvent } from './chat-events-type';
import type { ChatAgent } from '../../src/agent-chat/chat-core';

/** 回推所需的最小上下文：谁在说、往哪个窗口说 */
export interface SinkContext {
  win: BrowserWindow;
  speakers: readonly ChatAgent[];
  emit: (win: BrowserWindow, e: ChatEvent) => void;
  /**
   * 可选：把最后一份待办快照留给轮次摘要（迁移 027）。
   *
   * 待办只存在于这个事件流里 —— 主进程发完就丢，渲染层换会话即清，
   * 所以「这一轮做到第几项」在重启后完全查不到。采集器把它留下来，
   * 收尾时写进 `chat_round_summary.todos`。
   *
   * 缺省时行为**逐字不变**（不采集、不落库）：既有单测与调用方不必改，
   * 与 16 号稿 §零 第 1 条同一纪律。
   */
  collectTodos?: (agentKey: string, todos: readonly TodoItem[]) => void;
  /** 步骤落库采集（27 号稿 M2）：与事件推送同一份数据，不重复解析 */
  collectStep?: (agentKey: string, call: ToolCall) => void;
  collectStepResult?: (agentKey: string, result: ToolCallResult) => void;
  /**
   * 这一轮是第几轮（27 号稿 §6 M1）。
   *
   * 事件带上它，工作台才能按轮分段、跨轮保留；没有它，新一轮一开始旧的
   * 步骤就无处安放，只能被整体清空 —— 那正是「啥也不知道」的成因之一。
   */
  round?: number;
}

/**
 * 界面回推的三条通道。
 *
 * 合成一个对象传，而不是三个平铺参数：两种调度都要原样往下传同一组东西，
 * 平铺会让每个函数的签名都顶着 5 个参数、且新增一条通道要改三处签名。
 */
export interface RoundSinks {
  /** 增量正文：它说了什么 */
  stream: (agentKey: string, name: string, text: string) => void;
  /** 工具调用：它做了什么 */
  tool: (agentKey: string, name: string, call: ToolCall) => void;
  /** 工具结果：它做得怎么样（按 stepId 与 `tool` 配对） */
  toolResult: (agentKey: string, name: string, result: ToolCallResult) => void;
  /** 待办清单快照：它打算做什么 */
  todo: (agentKey: string, name: string, todos: readonly TodoItem[]) => void;
}

/** 从 agentKey 反查 provider；查不到退回空串，避免下游拿到 undefined */
function providerOf(ctx: SinkContext, agentKey: string): string {
  return ctx.speakers.find((a) => a.key === agentKey)?.provider ?? '';
}

/** 增量推送器：浮标与 provider 都要跟着 agentKey 补齐，缺了界面上就是空名 */
function makeStreamEmitter(ctx: SinkContext): RoundSinks['stream'] {
  return (agentKey, name, text) => {
    const provider = providerOf(ctx, agentKey);
    ctx.emit(ctx.win, {
      type: 'agent-delta',
      agentKey,
      name,
      provider,
      providerLabel: providerLabel(provider),
      text,
    });
  };
}

/** 工具调用推送器：把「读哪个文件 / 跑了什么命令」实时发到界面 */
function makeToolEmitter(ctx: SinkContext): RoundSinks['tool'] {
  return (agentKey, name, call) => {
    const provider = providerOf(ctx, agentKey);
    ctx.emit(ctx.win, {
      type: 'tool-progress',
      agentKey,
      name,
      provider,
      providerLabel: providerLabel(provider),
      kind: call.kind,
      detail: call.detail,
      raw: call.raw,
      stepId: call.stepId,
      startedAt: call.startedAt,
      round: ctx.round,
      addedLines: call.addedLines,
      removedLines: call.removedLines,
      diffExcerpt: call.diffExcerpt,
      fileCount: call.fileCount,
    });
    // 落库与推送同源：界面看到什么，历史里就是什么
    ctx.collectStep?.(agentKey, call);
  };
}

/** 结果推送器：与开始态分开一条事件，界面按 stepId 原地合并 */
function makeToolResultEmitter(ctx: SinkContext): RoundSinks['toolResult'] {
  return (agentKey, name, result) => {
    const provider = providerOf(ctx, agentKey);
    ctx.emit(ctx.win, {
      type: 'tool-result',
      agentKey,
      name,
      provider,
      providerLabel: providerLabel(provider),
      stepId: result.stepId,
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      addedLines: result.addedLines,
      removedLines: result.removedLines,
      outputTail: result.outputTail,
      diffExcerpt: result.diffExcerpt,
      round: ctx.round,
    });
    ctx.collectStepResult?.(agentKey, result);
  };
}

/** 待办清单推送器：与工具进度分开一条事件，界面才能把清单钉在固定位置 */
function makeTodoEmitter(ctx: SinkContext): RoundSinks['todo'] {
  return (agentKey, name, todos) => {
    const provider = providerOf(ctx, agentKey);
    ctx.emit(ctx.win, {
      type: 'todo-list',
      agentKey,
      name,
      provider,
      providerLabel: providerLabel(provider),
      todos: todos.map((t) => ({ content: t.content, status: t.status })),
    });
    // 同一条回调里顺手留给轮次摘要：待办只在事件流里存在，发完就丢，
    // 不收的话「这一轮做到第几项」重启后完全查不到（迁移 027）
    ctx.collectTodos?.(agentKey, todos);
  };
}

/** 一次把三条通道都建好（每轮建一套，绑定当轮窗口与参与者） */
export function makeRoundSinks(ctx: SinkContext): RoundSinks {
  return {
    stream: makeStreamEmitter(ctx),
    tool: makeToolEmitter(ctx),
    toolResult: makeToolResultEmitter(ctx),
    todo: makeTodoEmitter(ctx),
  };
}

/**
 * 待办快照的采集器：每个发言人各留一份「最后一版」。
 *
 * ## 为什么取最后一个报待办的人，而不是合并全员
 *
 * 执行档只有一个执行者；流水线按步轮换执行者与审查者，后者不报待办。
 * 合并全员会把上一步执行者的清单当成这一步的进度 —— 而那正是已经作废的
 * 计划。取最后一个，语义正好是「当前这一步的清单」。
 */
export function makeTodoCollector(): {
  collect: (agentKey: string, todos: readonly TodoItem[]) => void;
  /** 最后一个报待办的那份；没有则 undefined */
  latest: () => readonly TodoItem[] | undefined;
} {
  const byAgent = new Map<string, readonly TodoItem[]>();
  // 同一个 key 重复 set 不会改变 Map 的迭代位置，所以要单独记「最近一次是谁」
  let lastKey: string | undefined;
  return {
    collect: (agentKey, todos) => {
      byAgent.set(agentKey, todos);
      lastKey = agentKey;
    },
    // 「最后报的那位」看的是**写入次序**而不是 Map 的迭代顺序：
    // 同一个 key 重复 set 不会改变位置，所以另存一份「最近一次是谁」
    latest: () => (lastKey === undefined ? undefined : byAgent.get(lastKey)),
  };
}
