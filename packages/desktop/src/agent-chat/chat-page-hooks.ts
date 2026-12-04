/**
 * ChatPage 的页面级副作用与成员动作（从组件体拆出）。
 *
 * ## 为什么拆
 *
 * ChatPage 曾同时承担三件事：画布局、管页面生命周期、管「加厂商」这个跨层动作。
 * 门禁实测它到过 247 行 / 复杂度 18（阈值 80 行 / 15），而这三件事的变更动机
 * 完全不同 —— 改布局不该碰到滚到底的逻辑，改加厂商的方式也不该动布局。
 *
 * ## 拆出的边界
 *
 * - `useChatPageEffects`：滚到底、首次建群、**把「当前会话」对齐到「当前群」**。
 *   不产出 JSX，只是一串状态迁移。
 * - `useGroupMemberActions`：「把某家厂商加进群」这个跨层动作（组配置 + 当前会话）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { useChat } from './chat-logic';
import type { useChatGroups } from './chat-groups-logic';
import {
  buildMember,
  memberToAgent,
  missingFromTopic,
  unusedBuiltinProviders,
} from './group-member-logic';
import type { GroupMember } from './chat-contract';
import type { ChatGroupSummary } from './chat-contract';
import { parseMentions } from './chat-core';
import { pickBootGroup, shouldAdvanceReadPoint } from './chat-read-policy';
import { useChatScroll } from './chat-scroll';
import { resolveGroupSession } from './chat-session-sync';
import { getBridge, getGroupsBridge } from './chat-bridge-types';
import { attachmentLimitError, mergeAttachments, type PendingAttachment } from './chat-attachments';

/**
 * 「当前会话」对齐「当前群」。
 *
 * ## 为什么不再由点击驱动
 *
 * 2026-11-25 起一个群就是一个会话（用户：每个群组点进去就是一个聊天会话），
 * 「哪个群 + 哪个会话」不再是两个可独立选择的状态，而是一个状态的两个投影。
 * 于是它被写成幂等的对齐：只要当前会话不属于当前群，就切到该群的会话；
 * 该群还没有会话，就建一个；**群没了就把会话撤掉**。
 *
 * 写成 effect 而不是「点群名的回调」之后，几条以前要各自补的分支自动收敛：
 * 删掉当前群后落回列表头、删光所有群后清场、以及页面上任何一处
 * 改了 activeGroupId。
 *
 * ## 两个 ref 各自防什么
 *
 * - `attemptedRef`：每个群只自动补建一次会话。它同时挡两件事 ——
 *   建会话期间 `loading` 会翻两次（不挡就会建出两个会话），
 *   以及「建完仍拿不到属于该群的会话」时 effect 反复重试（会没完没了地建）。
 *   用户点「重试」才清空，失败就该停下来说清楚，不该自己空转。
 */
export function useSessionSync(opts: {
  activeGroupId: string | null;
  chat: ReturnType<typeof useChat>;
}): { retry: () => void } {
  const { activeGroupId, chat } = opts;
  const { sessions, activeId, loading, openSession, createSession, clearSession } = chat;
  const [retryTick, setRetryTick] = useState(0);
  const attemptedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    // 列表还在拉的时候判定没有意义（首帧 `activeGroupId` 必然是 null）
    if (loading) return;
    // 判定规则见 `chat-session-sync.ts`：属于本群就不动；没有群则要求清场
    const action = resolveGroupSession({ sessions, activeId, groupId: activeGroupId });
    /*
     * 换会话前清掉上一条错误横幅。
     *
     * `error` 是**页面级一份**，不是每会话一份：不清的话，「参谋只做判断…」
     * 这种属于上一个会话的失败，会一直挂在你点开的下一个群顶上 —— 用户看到
     * 的是「每个群都报同一句话」，而其实那些群根本没发过消息（2026-12-04
     * 截图现场：切到技术部，顶栏仍是参谋那句拒绝）。
     *
     * 只在真的要换会话时清：同一会话内的重载（重试 / 刷新成员）不该把
     * 用户刚看到的失败原因抹掉。
     */
    if (action.kind !== 'keep') chat.setError(null);

    if (action.kind === 'clear') {
      // 群被删光：数据库删群时已连带删掉组内会话，界面上那份必须跟着撤，
      // 否则会出现「群聊（0）」旁边挂着一屏旧聊天记录（2026-11-26 用户截图）
      clearSession();
      return;
    }
    if (action.kind === 'open') {
      void openSession(action.sessionId);
      return;
    }
    // 走到这里说明这个群还没有会话（刚建的群 / 会话被删了）：补建一个
    const gid = activeGroupId;
    if (action.kind === 'create' && gid && !attemptedRef.current.has(gid)) {
      attemptedRef.current.add(gid);
      void createSession(gid);
    }
  }, [
    activeGroupId,
    activeId,
    loading,
    sessions,
    openSession,
    createSession,
    clearSession,
    retryTick,
  ]);

  /** 会话没落成时给用户一条出路（不重建不会自己好，而这里又不该有「新话题」入口） */
  const retry = useCallback(() => {
    attemptedRef.current.clear();
    setRetryTick((n) => n + 1);
  }, []);

  return { retry };
}

/**
 * 窗口是否可见（`document.visibilityState`）。
 *
 * 只在这里读一次、以状态发布，避免每个用到「读没读」的地方各自挂监听
 * —— 监听一多，顺序就没人说得清。非浏览器环境（node 测试 / SSR）没有
 * 「用户在别的应用里」这回事，一律视为可见。
 */
function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = (): void => setVisible(document.visibilityState !== 'hidden');
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  return visible;
}

/**
 * 群行第二行要显示「最后一条发言」，消息一变就得重算一次群摘要。
 *
 * 只在**条数**变化时拉：流式增量的每个字都拉会把 IPC 打满，而预览本来
 * 也只需要「说完的那一句」。首帧跳过，避免一进页面就多打一次查询。
 *
 * 顺带把「当前打开着的群」标成已读：用户正看着它，新消息一落库就推进
 * 已读位点。否则切到别的群时，侧边栏会给自己刚读完的群亮红点 ——
 * 看上去就是「明明刚看完，却说有新消息」。
 *
 * **但只在窗口可见时推进**：最小化或切到别的应用时 Agent 还在说话，
 * 用户没看见，不能替他清红点（口径见 `chat-read-policy.ts`）。
 * 窗口重新可见时 effect 会重跑一次，那一刻把当前群补标成已读 ——
 * 用户回来了，消息就在眼前，这才是「读到」。
 */
function useGroupPreviewSync(opts: {
  reload: () => Promise<void>;
  messageCount: number;
  activeGroupId: string | null;
  documentVisible: boolean;
}): void {
  const { reload, messageCount, activeGroupId, documentVisible } = opts;
  const syncedRef = useRef(false);
  useEffect(() => {
    if (!syncedRef.current) {
      syncedRef.current = true;
      return;
    }
    if (activeGroupId && shouldAdvanceReadPoint({ activeGroupId, documentVisible })) {
      void getGroupsBridge()?.markRead(activeGroupId);
    }
    void reload();
  }, [messageCount, reload, activeGroupId, documentVisible]);
}

/** 页面级副作用与选中逻辑（滚到底 / 首次建群 / 成员刷新 + 会话对齐） */
export function useChatPageEffects(opts: {
  groups: ReturnType<typeof useChatGroups>;
  chat: ReturnType<typeof useChat>;
}) {
  const { groups, chat } = opts;

  // 滚到底的策略收在 `chat-scroll.ts`：装载历史要「立刻停住」，追加一句才平滑滚。
  // 写成同一行 smooth 会让「点进有记录的群」变成一段自动翻阅动画（2026-12 报障）。
  const scrollRef = useChatScroll({
    sessionId: chat.activeId,
    messages: chat.messages,
    streaming: chat.streaming,
    thinking: chat.thinking,
  });

  /**
   * 进页面时只做一件事：已有群但还没选中，就选中最近活跃的那个。
   *
   * ## 建群必须是用户点出来的（2026-12-02）
   *
   * 这里原先还有一条「一个群都没有 → 建一个默认群聊」。它错在**触发条件**：
   * 这是页面挂载时的副作用，而页面会反复挂载 —— 点 Shield、再点 Agent 回来，
   * 只要那一刻列表是空的，就会凭空多出一个用户没建过的群。
   *
   * 用户删光群之后切一次页面就冒出一个「默认群聊」，那不是「方便」，
   * 是**违背删除**：他刚表达完「我不想要这些群」，程序立刻替他建了一个。
   *
   * 而且空态本来就不缺入口：左侧 `GroupSidebar` 的「创建 Agent 群聊」是
   * 一颗真按钮（`onCreateGroup`），中间区也写着「创建一个 Agent 群聊」。
   * 自动建群省不掉任何一步，只是把用户的动作换成程序的动作。
   *
   * 所以现在只剩自动**选中**：那是「别让用户还得猜要点左边」，
   * 不产生任何他不想要的数据，删了也能靠列表本身说清楚。
   */
  const activeGroupId = groups.activeGroupId;
  useEffect(() => {
    if (groups.loading || chat.loading) return;
    if (groups.groups.length === 0) return;
    if (activeGroupId === null) {
      // 跳过有未读的群（口径见 `pickBootGroup`）：冷启动的自动选中不是「读」动作，
      // 全都有未读时停在列表，让红点由用户自己消化
      const bootId = pickBootGroup(groups.groups);
      if (bootId) groups.selectGroup(bootId);
    }
  }, [groups, chat.loading, activeGroupId]);

  // 选中群变化时把成员拉下来（徽标与「已加入」状态都依赖它）。
  // 依赖的是 loadMembers 这个函数本身（useCallback，身份稳定）而不是 groups 对象：
  // useChatGroups 每次渲染都返回新对象，写进依赖数组会让这个 effect 每渲染跑一次，
  // 每次 setMembers 又是新数组 → 再渲染 → 再请求，成了不显眼的死循环。
  useEffect(() => {
    if (activeGroupId) void groups.loadMembers(activeGroupId);
  }, [activeGroupId, groups.loadMembers]);

  const { retry } = useSessionSync({ activeGroupId, chat });
  const documentVisible = useDocumentVisible();
  useGroupPreviewSync({
    reload: groups.reload,
    messageCount: chat.messages.length,
    activeGroupId,
    documentVisible,
  });

  return { scrollRef, retry };
}

/**
 * 页面的派生数据与回调（从 ChatPage 组件体拆出）。
 *
 * ChatPage 曾到 121 行（阈值 80），其中一半是「从几个 hook 里算出
 * 界面要用的几个值」—— 这些没有 JSX、也不产生副作用，留在组件体里
 * 会把「这个页面长什么样」淹掉。
 */
export function useChatPageDerived(opts: {
  groups: ReturnType<typeof useChatGroups>;
  chat: ReturnType<typeof useChat>;
  draft: string;
  mention: string[];
  /**
   * 待发附件（草稿态）。
   *
   * 它的状态住在 `usePageState` 而不是这里：输入框、附件条、发送回调三处都要读它，
   * 而本 hook 只算派生值。清空发生在**发送成功之后**（见 `send` 的注释）。
   */
  attachments: PendingAttachment[];
  setDraft: (v: string) => void;
  setMention: (v: string[]) => void;
  setAttachments: (v: PendingAttachment[]) => void;
}): {
  activeGroup: ChatGroupSummary | null;
  missing: GroupMember[];
  send: () => void;
} {
  const { groups, chat, draft, mention, attachments, setDraft, setAttachments } = opts;

  const activeGroup = useMemo(
    () => groups.groups.find((g) => g.id === groups.activeGroupId) ?? null,
    [groups.groups, groups.activeGroupId],
  );

  // 群里加了但本会话里没有的厂商：会话是建它那一刻的快照，必须提示
  const missing = useMemo(
    () => missingFromTopic(groups.members, chat.agents),
    [groups.members, chat.agents],
  );

  /**
   * 发送。
   *
   * ## 为什么草稿清得**早于**服务端确认
   *
   * 与「文档一键进群」的取舍一致：输入框是用户的草稿区，点了发送就该空掉 ——
   * 留着不清会让人觉得没发出去而再点一次（那就是两条一样的消息）。
   * 失败时主进程会在消息区顶上给出错误条，用户能看见，也留着自己刚打的字
   * 在聊天记录里（落库先于讨论，正文不会丢）。
   *
   * ## 为什么允许「只有附件、没有正文」
   *
   * 「拍张图问这是什么」「这段日志你看看」是真实用法，此时打一句正文是多余的。
   *
   * ## 为什么 @ 选人**不**跟着清空
   *
   * 草稿是「这一条写什么」，发完就该空；而「只问某一家」是用户对这一段的偏好
   * （2026-11-28 反馈：每发一条都要重选一次很麻烦）。所以正文与附件清空、
   * @ 选人保留 —— 想改回「所有Agent」点一下下拉即可，且它会随 `chat-prefs` 记住。
   */
  const send = useCallback(() => {
    const text = draft.trim();
    if (chat.running) return;
    if (text === '' && attachments.length === 0) return;
    // @ 既可能来自成员条多选，也可能来自正文里的 @名字，两者合并
    const all = [...new Set([...mention, ...parseMentions(text, chat.agents)])];
    dispatchPageSend({
      chat,
      groups,
      text,
      mention: all,
      attachments,
      setDraft,
      setAttachments,
    });
  }, [draft, chat, mention, attachments, groups, setDraft, setAttachments]);

  return { activeGroup, missing, send };
}

/**
 * 真正发出去：定档位、清草稿。
 *
 * 从页面的派生 hook 里挪出来，是因为它讲的是「发送这一步怎么走」，
 * 与「这个页面要算哪些派生值」是两件事；混在一起时那个 hook 会被
 * 一条 `if (chat.running) return` 之外的细节撑过门禁。
 *
 * ## 参谋单聊**不带模式**（`null`）
 *
 * 模式是应用级偏好（`chat-prefs`），用户只要在项目群里选过一次「执行」
 * 或「流水线」，进参谋时这个值会原样跟过来；而参谋界面把模式切换器藏了
 * （单聊没有「这一轮在干什么」），于是主进程的 `staffModeRejection` 一拦，
 * 用户在参谋里既发不出去、也找不到改回去的入口 —— 永久卡死。
 *
 * 军规不变：主进程那条拒绝仍然保留（参谋不该有写盘能力）。这里做的是
 * 「不把项目群的偏好带给参谋」，而不是放宽判定。
 */
function dispatchPageSend(input: {
  chat: ReturnType<typeof useChat>;
  groups: ReturnType<typeof useChatGroups>;
  text: string;
  mention: string[];
  attachments: PendingAttachment[];
  setDraft: (v: string) => void;
  setAttachments: (v: PendingAttachment[]) => void;
}): void {
  const { chat, groups, text, mention, attachments, setDraft, setAttachments } = input;
  const solo = groups.staff?.id === groups.activeGroupId;
  void chat.send({ text, mention, attachments, sendMode: solo ? null : chat.mode });
  setDraft('');
  setAttachments([]);
}

/**
 * 选附件与移除附件（输入框的两个动作）。
 *
 * ## 为什么「选中」这一步不落盘
 *
 * 用户挑了 5 张图、最后只发了 1 张，剩下 4 张不该在磁盘上留副本；
 * 真正的拷贝发生在发送时（`chat:send` 里做）。所以这里只是把
 * 「源文件路径 + 预览」放进草稿。
 *
 * ## 为什么被拒的文件要说出来
 *
 * 原生对话框一次可选多个，其中超限的会被跳过。静默跳过时用户只会看到
 * 「我选了 3 个，进来 2 个」，然后怀疑是程序坏了。
 */
export function useAttachmentDraft(opts: {
  attachments: PendingAttachment[];
  setAttachments: (v: PendingAttachment[]) => void;
  setError: (msg: string | null) => void;
}): {
  picking: boolean;
  pick: () => void;
  remove: (path: string) => void;
} {
  const { attachments, setAttachments, setError } = opts;
  const [picking, setPicking] = useState(false);
  // 读 ref 而不是把 attachments 写进依赖：`pick` 会被传给深层控件，
  // 身份每渲一次都变会让那个按钮每次都重建（并让 SSR 断言抓到不同的闭包）
  const latest = useRef(attachments);
  latest.current = attachments;

  const pick = useCallback(() => {
    const bridge = getBridge();
    if (!bridge || picking) return;
    setPicking(true);
    void bridge
      .pickAttachments()
      .then((res) => {
        if (!res.ok) {
          setError(res.error ?? '选择文件失败');
          return;
        }
        const picked = res.attachments ?? [];
        if (picked.length > 0) {
          const merged = mergeAttachments(latest.current, picked);
          const overflow = attachmentLimitError(latest.current.length + picked.length);
          setAttachments(merged);
          if (overflow) setError(overflow);
        }
        // 被跳过的文件（太大 / 不可读）逐个说明，不静默吞掉
        if (res.rejected && res.rejected.length > 0) {
          setError(`以下文件没有加进来：${res.rejected.join('；')}`);
        }
      })
      .finally(() => setPicking(false));
  }, [picking, setAttachments, setError]);

  const remove = useCallback(
    (path: string) => {
      setAttachments(latest.current.filter((a) => a.path !== path));
    },
    [setAttachments],
  );

  return { picking, pick, remove };
}

/**
 * 「把某家厂商加进群」这个动作的两面。
 *
 * ## 为什么必须写两处
 *
 * 1. 组配置（`chat_group_member`）—— 这个群今后的会话都带上它
 * 2. 当前会话（`chat_agent`）—— 用户点了就期待立刻能 @ 到它
 *
 * 只写一处的话，表现为「加完这家立刻能用，但它不在群里」，
 * 而用户完全看不出这两件事是关联的。所以这里把它做成一个不可分的动作。
 */
export function useGroupMemberActions(opts: {
  chat: ReturnType<typeof useChat>;
  groups: ReturnType<typeof useChatGroups>;
  groupMembers: readonly { key: string; provider: string }[];
  /**
   * 当前选中的是不是参谋单聊。
   *
   * 参谋不是「群里的一个成员」，它的档案只该给它自己读（16 号稿 §2.1 S3）。
   * 2026-12-02 实测：Claude 被邀进参谋群后照常发言，全程没有任何报错。
   *
   * 这里拦的是**动作本身**，不是「界面不画入口」那种软限制：即便将来某个新
   * 界面又摆出一颗「加入」按钮，也走不到写库那一步。另外两道防线分别守在
   * IPC（`chatGroups:upsertMember` / `setProviders` 直接拒绝）和轮次层
   * （档案只发给参谋本人，见 `staff-speaker-scope.ts`）—— 三处各管各的，
   * 因为这条链上漏任何一环的后果都是档案进第三方模型的上下文。
   */
  isSolo?: boolean;
}) {
  const { chat, groups, groupMembers, isSolo = false } = opts;

  const addProvider = useCallback(
    async (provider: string) => {
      if (isSolo) return;
      const groupId = chat.activeGroupId;
      if (!groupId) return;

      const member = buildMember(provider, groupMembers);
      const ok = await groups.saveMember(groupId, member);
      if (!ok) return;
      // 组配置写完，同一位成员也要进当前话题（会话内是另一张表）
      if (chat.activeId) await chat.saveAgent(memberToAgent(member));
    },
    [chat, groups, groupMembers, isSolo],
  );

  /**
   * 移除参与者：组配置与当前会话**两张表都要删**。
   *
   * 只删会话表，用户下次进这个群时会被组配置重新种回来（「删了又冒出来」）；
   * 只删组配置，当前会话里这位还在，@ 依旧能选中它。所以这是一个动作的两面。
   * `chat.removeAgent` 内部只删会话表，这里补上组配置那一半。
   * 顺序：先删会话（当前立刻生效），再删组配置；会话删除失败就停，避免
   * 「组里没了但当前还在」这种更难解释的状态。
   */
  const removeAgent = useCallback(
    async (agentKey: string): Promise<boolean> => {
      const sessionOk = await chat.removeAgent(agentKey);
      if (!sessionOk) return false;
      const groupId = chat.activeGroupId;
      if (!groupId) return true;
      return groups.removeMember(groupId, agentKey);
    },
    [chat, groups],
  );

  /** 还没加入群的内置厂商：面板「一键补齐」区的数据源 */
  const unusedProviders = unusedBuiltinProviders(groupMembers);

  return { addProvider, removeAgent, unusedProviders };
}
