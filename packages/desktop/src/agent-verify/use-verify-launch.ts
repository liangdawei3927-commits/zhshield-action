/**
 * 「多Agent核实」在 Agent 群聊侧的落地（use-verify-launch.ts）。
 *
 * ## 一次点击发生的事
 *
 * 结果页按钮 → 写入请求 + 切到 Agent 工作区 → **本 hook** 在群聊页挂载后：
 *   ① 取种子（`useVerifySeedTake`）
 *   ② 按分类建群（`useVerifyGroupCreate`）
 *   ③ 会话与成员就位后，把核实提示词作为**用户的第一条发言**发出去（`useVerifySend`）
 *
 * 三步各占一个 effect、各写成一个 hook：它们的触发条件完全不同（取种子只看
 * 挂载、建群等列表与探测、发提示词等会话与成员），塞在一个 hook 里不仅越过
 * 行数门禁，更要紧的是「改发消息的时机」与「改建群的时机」会互相牵连。
 *
 * ## 为什么必须是「用户发言」而不是系统直推
 *
 * 说出去的话要留在聊天记录里：用户隔天回来看到的是「我当时让它核实了这类问题」，
 * 而不是一堆没由来的 AI 回复。也因此可以接着追问（「第 3 条你再看看」）。
 *
 * ## 为什么建会话不归这里管
 *
 * `useSessionSync` 已经在做「当前群 → 当前会话」的幂等对齐，新群没有会话时
 * 它自己补一个。这里再造一条建会话的路径，两条会争着建，用户就看到两个会话。
 */
import { useEffect, useRef, useState } from 'react';
import type { useChat } from '../agent-chat/chat-logic';
import type { useChatGroups } from '../agent-chat/chat-groups-logic';
import { useVerifySeed } from '../contexts/VerifySeedContext';
import {
  buildVerifyPrompt,
  pickVerifyProviders,
  verifyGroupAnnouncement,
  verifyGroupName,
  type VerifyRequest,
} from './verify-logic';

/** 等通道探测的上限；超时按默认厂商建群（理由见 `useVerifyGroupCreate`） */
const PROBE_WAIT_MS = 2500;

export interface VerifyLaunchState {
  /**
   * 本次挂载是否带着核实任务。
   *
   * 用 ref 而不是 boolean：取种子的 effect 与「首次建群」的 effect 在**同一个
   * commit** 内先后执行，读渲染期算出的布尔值会拿到挂载前的旧值（false），
   * 于是先建出一个「默认群聊」。消费方必须在自己的 effect 里读 `.current`。
   */
  readonly pending: React.MutableRefObject<boolean>;
  /** 待建 / 在建的核实请求；发出后清空（界面据此显示「正在准备群聊」） */
  readonly request: VerifyRequest | null;
}

/**
 * ① 取种子。
 *
 * 只取一次：种子是一次性通道，重复 consume 只会拿到 null 并把在建流程打断。
 * `pendingRef` 必须先于 setState 置位 —— 首次建群逻辑读的是那个 ref，而不是
 * state（state 要下一次渲染才可见，挡不住同一帧里的「建默认群」）。
 */
function useVerifySeedTake(pendingRef: React.MutableRefObject<boolean>): VerifyRequest | null {
  const seedApi = useVerifySeed();
  const consumedRef = useRef(false);
  const [request, setRequest] = useState<VerifyRequest | null>(null);

  useEffect(() => {
    if (consumedRef.current || !seedApi) return;
    consumedRef.current = true;
    const incoming = seedApi.consume();
    if (!incoming) return;
    pendingRef.current = true;
    setRequest(incoming);
  }, [seedApi, pendingRef]);

  return request;
}

/**
 * ② 建群。
 *
 * ## 为什么等通道探测，但又只等一小会儿
 *
 * 探测结果决定拉谁进群：给没装 Claude 的用户拉上 Claude，只会得到一行
 * 「未给出回应」。但探测要跑几个子进程，而群列表只是读库 —— 一直等下去，
 * 用户点了按钮后页面会空白很久。故设上限，超时按默认厂商建群：
 * 少数情况下有人报错，也好过用户盯着空页面怀疑按钮坏了。
 *
 * ## 为什么失败不重试
 *
 * 「数据库不可用」这类错误重试也是同样的结果，而自动重试会变成无限建群。
 * group 保持 null，界面上已有一行群操作错误，用户能自己再点一次。
 */
function useVerifyGroupCreate(opts: {
  request: VerifyRequest | null;
  groups: ReturnType<typeof useChatGroups>;
  channels: ReturnType<typeof useChat>['channels'];
  pendingRef: React.MutableRefObject<boolean>;
}): string | null {
  const { request, groups, channels, pendingRef } = opts;
  const attemptedRef = useRef(false);
  const [expired, setExpired] = useState(false);
  /**
   * 建好的核实群 id。
   *
   * 必须是 state 而不是 ref：建群发生在 promise 的回调里，写 ref 不触发渲染，
   * 「发提示词」那条 effect 可能从此不再执行 —— 表现是群建好了、界面永远停在空群上。
   * 防重复建群交给 `attemptedRef`，那与渲染无关，本来就该是 ref。
   */
  const [group, setGroup] = useState<string | null>(null);
  const { loading, createGroup } = groups;

  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), PROBE_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!request || attemptedRef.current || loading) return;
    // 探测没回来之前先等（除非已超时）：结果决定拉谁进群
    if (channels.length === 0 && !expired) return;
    attemptedRef.current = true;

    void createGroup({
      name: verifyGroupName(request),
      announcement: verifyGroupAnnouncement(request),
      providers: pickVerifyProviders(channels),
    })
      .then((created) => {
        if (created) setGroup(created.id);
      })
      .finally(() => {
        // 建群这一步已过去，「本次挂载是来核实的」不再需要抑制默认群：
        // 一直置位会让用户把群删光之后再也等不到自动的「默认群聊」。
        pendingRef.current = false;
      });
  }, [request, loading, channels, expired, createGroup, pendingRef]);

  return group;
}

/**
 * ③ 发核实提示词。
 *
 * 群、会话、成员三者都到位才发，且**必须确认当前群就是刚建的那个**：
 * 用户可能已经切去别的群了，那时把提示词发出去等于往别人的群聊里塞一段
 * 莫名其妙的清单。
 *
 * `sentRef` 挡的是「同一批问题发三遍」：会话对齐会翻几次 loading，
 * 不挡就是三家 Agent 各自回三轮 —— 既烧钱又没法看。
 *
 * 返回 `sent`（state 而非 ref）：界面要据此把「正在为 X 准备群聊」换掉。
 * 用一个永不回退的 ref 做展示判断会让那行字一直挂在空态上 —— 用户删掉会话后
 * 会看到「正在准备」，而其实早就发完了。
 */
function useVerifySend(opts: {
  request: VerifyRequest | null;
  group: string | null;
  chat: ReturnType<typeof useChat>;
  projectPath: string;
}): boolean {
  const { request, group, chat, projectPath } = opts;
  const sentRef = useRef(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!request || sentRef.current || !group) return;
    if (chat.activeGroupId !== group) return;
    if (chat.activeId === null || chat.loading || chat.running) return;
    // 群里没有可发言的人时别发：会得到一条错误横幅，用户不知道是自己没装 CLI
    if (chat.agents.length === 0) return;

    sentRef.current = true;
    setSent(true);
    chat.send(buildVerifyPrompt(projectPath, request), []);
  }, [request, group, chat, projectPath]);

  return sent;
}

export function useVerifyLaunch(opts: {
  chat: ReturnType<typeof useChat>;
  groups: ReturnType<typeof useChatGroups>;
  projectPath: string;
}): VerifyLaunchState {
  const { chat, groups, projectPath } = opts;
  const pendingRef = useRef(false);

  const request = useVerifySeedTake(pendingRef);
  const group = useVerifyGroupCreate({ request, groups, channels: chat.channels, pendingRef });
  const sent = useVerifySend({ request, group, chat, projectPath });

  // 只有在「还没把问题发出去」这一段才算进行中：发出去之后界面该显示聊天记录，
  // 而不是继续挂着「正在准备群聊」
  return { pending: pendingRef, request: sent ? null : request };
}
