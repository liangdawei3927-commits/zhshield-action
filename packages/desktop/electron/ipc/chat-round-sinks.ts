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
import type { ToolCall, TodoItem } from '../agent-channels/types';
import type { ChatEvent } from './chat-events-type';
import type { ChatAgent } from '../../src/agent-chat/chat-core';

/** 回推所需的最小上下文：谁在说、往哪个窗口说 */
export interface SinkContext {
  win: BrowserWindow;
  speakers: readonly ChatAgent[];
  emit: (win: BrowserWindow, e: ChatEvent) => void;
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
    });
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
  };
}

/** 一次把三条通道都建好（每轮建一套，绑定当轮窗口与参与者） */
export function makeRoundSinks(ctx: SinkContext): RoundSinks {
  return {
    stream: makeStreamEmitter(ctx),
    tool: makeToolEmitter(ctx),
    todo: makeTodoEmitter(ctx),
  };
}
