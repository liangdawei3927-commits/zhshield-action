/**
 * ChatPage 的页面状态与行为（从组件体整体搬出）。
 *
 * ## 为什么再拆一次
 *
 * `ChatPage` 只剩布局之后仍然是 131 行（阈值 80）：六个 useState、三组 hook
 * 调用、两个回调，加上把十几个字段分发给四个子块。这些代码的变更动机跟
 * 「页面长什么样」无关 —— 新建群多一个字段、删群前多确认一次，都不该改布局。
 *
 * 搬出来之后组件体只剩四行装配（左两栏 / 中区 / 右栏目录 / 弹窗），
 * 读的人一眼能看出这个页面的骨架。
 *
 * ## 两层：状态 vs 行为
 *
 * - `usePageState`：**只有**变量（三组数据 hook + 六个 useState）。
 * - `useChatPageCore`：在状态之上挂副作用与动作（滚到底、会话对齐、建群/删群）。
 *
 * 分开的理由是门禁的行数（合成一个 100 行）也是真理由：状态那层全是
 * 「声明一个变量」，行为那层才有判断；混在一起读不出哪些字段是被谁改的。
 *
 * ## 返回的是「一个 vm」
 *
 * 子块（`chat-page-center.tsx` 与 `ChatPage.tsx` 里的 LeftPanes）都收同一个对象，
 * 而不是十几个 props：字段一多，props 列表就退化成「把父组件的局部变量抄一遍」，
 * 加一个字段要改三处签名。
 */

import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { useChat } from './chat-logic';
import { useChatGroups } from './chat-groups-logic';
import {
  useAttachmentDraft,
  useChatPageDerived,
  useChatPageEffects,
  useGroupMemberActions,
} from './chat-page-hooks';
import { loadChatMention, saveChatMention } from './chat-prefs';
import type { PendingAttachment } from './chat-attachments';
import { useVerifyLaunch } from '../agent-verify/use-verify-launch';
import type { GroupSavePlan } from './group-editor-logic';
import type { ChatGroupSummary } from './chat-contract';
import { useDocs } from '../docs/docs-logic';

/** 页面上的变量：三组数据 + 六个界面状态，没有任何判断 */
function usePageState(projectPath: string) {
  const t = useT();
  const groups = useChatGroups(projectPath);
  const chat = useChat(projectPath);
  const docs = useDocs(projectPath);
  const [draft, setDraft] = useState('');
  const [mention, setMention] = useState<string[]>(() => loadChatMention());
  // @ 选人是应用级偏好：选过就记住，发送后不重置回「所有Agent」（见 chat-prefs）。
  useEffect(() => {
    saveChatMention(mention);
  }, [mention]);
  /**
   * 待发附件（草稿态）。
   *
   * 放在页面层而不是 `ChatComposer` 内部：发送回调在页面层（要合并 @ 提及并清空
   * 整个草稿），附件必须与正文、@ 一起被清 —— 三者分开持有就会出现
   * 「正文清了、附件还挂着，下一条消息被莫名其妙带上几张图」。
   */
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  /**
   * 正在看大图的那一枚草稿附件；null = 浮层关闭。
   *
   * 放在页面层而不是 `ChatComposer` 内部：浮层必须挂在页面根节点
   * （输入卡片带 `transform`，`fixed` 后代会被它裁成卡片大小）。
   */
  const [attachmentPreview, setAttachmentPreview] = useState<PendingAttachment | null>(null);
  const [showAgents, setShowAgents] = useState(false);
  const [pendingRemoveGroup, setPendingRemoveGroup] = useState<ChatGroupSummary | null>(null);
  /**
   * 群设置弹窗：只做**新建**（栏头那颗「+」）。
   *
   * 2026-11-26 用户要求去掉群行行尾的铅笔（编辑入口），于是这里不再有
   * 「编辑某个已存在的群」这条路径 —— 弹窗组件本身仍收 `group` 参数、
   * 支持回填已有值，接新入口时不用重写，只是当前恒传 `null`。
   * 弹窗不许用 `window.prompt`（Electron 未实现）。
   */
  const [editorOpen, setEditorOpen] = useState(false);
  const [savingGroup, setSavingGroup] = useState(false);
  /** 中间显示正文还是对话流：点目录里的文件才打开，关掉即回到对话 */
  const [docOpen, setDocOpen] = useState(false);

  return {
    t,
    groups,
    chat,
    docs,
    draft,
    setDraft,
    mention,
    setMention,
    attachments,
    setAttachments,
    attachmentPreview,
    setAttachmentPreview,
    showAgents,
    setShowAgents,
    pendingRemoveGroup,
    setPendingRemoveGroup,
    editorOpen,
    openEditor: () => setEditorOpen(true),
    closeEditor: () => setEditorOpen(false),
    savingGroup,
    setSavingGroup,
    docOpen,
    setDocOpen,
  };
}

/**
 * 「保存新群」的落地。
 *
 * 失败**不关弹窗**：关掉等于把用户刚写的公告/成员名单扔掉，
 * 而他只会看到消息区顶上多了一行错误提示，不知道该重填哪些。
 *
 * 独立成 hook 而不是留在 `useChatPageCore` 里：它是页面里唯一带「保存中」
 * 与失败分支的动作，混在编排函数里会把那个函数推到 80 行以上。
 */
function useCreateGroup(
  groups: ReturnType<typeof useChatGroups>,
  setSavingGroup: (v: boolean) => void,
  closeEditor: () => void,
): (plan: GroupSavePlan) => Promise<void> {
  return useCallback(
    async (plan: GroupSavePlan): Promise<void> => {
      setSavingGroup(true);
      try {
        const created = await groups.createGroup({
          name: plan.patch.name,
          announcement: plan.patch.announcement,
          providers: plan.providers ?? undefined,
        });
        if (created) closeEditor();
      } finally {
        setSavingGroup(false);
      }
    },
    [groups, setSavingGroup, closeEditor],
  );
}

export function useChatPageCore(projectPath: string) {
  const state = usePageState(projectPath);
  const { groups, chat, docs, draft, mention, setDraft, setMention } = state;
  const { setSavingGroup, closeEditor } = state;

  /**
   * 「多Agent核实」的落地：取种子 → 建群 → 拉人 → 发提示词。
   *
   * 原先还必须排在 `useChatPageEffects` **之前**，好让那边读 `pending` ref
   * 抑制「自动建默认群」。2026-12-02 自动建群整条去掉之后，这个顺序约束
   * 不再存在 —— 现在没有任何一条路径会在挂载时替用户建群。
   */
  const verify = useVerifyLaunch({ chat, groups, projectPath });

  const { scrollRef, retry } = useChatPageEffects({ groups, chat });

  /**
   * 当前选中的是不是参谋单聊。
   *
   * 判定材料是「参谋群本身 + 当前选中项」，而不是去 `groups.groups` 里翻
   * `kind`：参谋被 `listChatGroups` 永久排除在那份列表之外（它不属于任何项目），
   * 翻列表永远翻不到它 —— 那样写出来的判断会「恒为 false 且不报错」，
   * 正是这次要修的那类问题。
   */
  const solo = groups.activeGroupId !== null && groups.staff?.id === groups.activeGroupId;

  const { addProvider, removeAgent, unusedProviders } = useGroupMemberActions({
    chat,
    groups,
    groupMembers: groups.members,
    isSolo: solo,
  });

  const { activeGroup, missing, send } = useChatPageDerived({
    groups,
    chat,
    draft,
    mention,
    attachments: state.attachments,
    setDraft,
    setMention,
    setAttachments: state.setAttachments,
  });

  const attach = useAttachmentDraft({
    attachments: state.attachments,
    setAttachments: state.setAttachments,
    setError: chat.setError,
  });

  /** 点文件 = 选中 + 在中间打开（两件事必须一起做，只有一份状态） */
  const openDoc = (path: string): void => {
    docs.selectFile(path);
    state.setDocOpen(true);
  };

  const createGroup = useCreateGroup(groups, setSavingGroup, closeEditor);

  return {
    ...state,
    verify,
    scrollRef,
    retry,
    solo,
    addProvider,
    removeAgent,
    unusedProviders,
    activeGroup,
    missing,
    send,
    openDoc,
    createGroup,
    attach,
    projectPath,
  };
}

/** 页面上下文的值类型：四个子块都收它，不再各自抄一遍 props */
export type ChatPageVm = ReturnType<typeof useChatPageCore>;
