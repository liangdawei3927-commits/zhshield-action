/**
 * 群聊组的状态容器（二级侧边栏的数据与动作）。
 *
 * ## 为什么单独成 hook 而不是塞进 useChat
 *
 * 两者的生命周期不同：组列表在整个页面存活期间都要在（切群时侧边栏不能闪），
 * 而会话内容随所选群整体替换。塞在一起会让「切群」触发整棵侧边栏重算，
 * 也会让那个 hook 变成第二个巨型闭包（重构门禁实测过某 hook 复杂度 28，阈值 15）。
 *
 * ## 一条容易忽略的纪律
 *
 * 任何写操作（建组 / 改名 / 删组 / 改成员）之后都要重新拉一次组列表。
 * 组摘要里的 `providers` 是**主进程聚合的**，本地改完不重拉，
 * 侧边栏会显示旧的厂商徽标 —— 例如刚把 Codex 拉进群，行上却没有它的色点。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChatGroupSummary, GroupMember } from './chat-contract';
import { getGroupsBridge } from './chat-logic';

/** 新建群聊时的一次性配置（对着弹窗的三个格子） */
export interface NewGroupOptions {
  name?: string;
  announcement?: string;
  /** 邀请哪几家；省略 = 内置默认（Claude + Codex） */
  providers?: string[];
}

export interface ChatGroupsState {
  groups: ChatGroupSummary[];
  loading: boolean;
  error: string | null;
  /** 当前选中的组（二级侧边栏高亮项） */
  activeGroupId: string | null;
  selectGroup: (id: string | null) => void;
  reload: () => Promise<void>;
  createGroup: (opts?: NewGroupOptions) => Promise<ChatGroupSummary | null>;
  /** 改群名 / 群公告；只给其中一项时另一项不动 */
  updateGroup: (id: string, patch: { name?: string; announcement?: string }) => Promise<boolean>;
  renameGroup: (id: string, name: string) => Promise<boolean>;
  /** 邀请 / 移出 Agent：整组厂商列表一次提交 */
  setGroupProviders: (id: string, providers: string[]) => Promise<boolean>;
  removeGroup: (id: string) => Promise<boolean>;
  /** 某组的成员（按需加载：不展开时不请求） */
  members: GroupMember[];
  loadMembers: (groupId: string) => Promise<void>;
  saveMember: (groupId: string, member: GroupMember) => Promise<boolean>;
  removeMember: (groupId: string, agentKey: string) => Promise<boolean>;
  setError: (msg: string | null) => void;
  /**
   * 参谋群（迁移 025）。
   *
   * 它**不在 `groups` 里**——`listChatGroups` 永久排除它，因为它不属于任何项目。
   * 侧边栏把它渲染成列表上方一个固定项，与项目群分开。
   */
  staff: ChatGroupSummary | null;
}

/**
 * 组的写操作（建 / 改名 / 删）。
 *
 * 从 `useChatGroups` 拆出的理由不只是行数：这三个动作的共同点是
 * **都要重拉列表或调整选中项**，而读操作不碰这些。混在一个闭包里时，
 * 每次改一处都要重新确认「另一个动作会不会受影响」。
 */
/**
 * 「调用 bridge 写操作 → 检查结果 → 重拉列表」的通用骨架。
 *
 * 改群设置、邀请 Agent、改群名三个动作原本各写一遍同样的 8 行（连
 * `setError(res.error ?? ...)` 都一样），差别只有调用哪个方法和失败文案。
 * 收成一处后新增写操作只需给一行配置。
 */
async function runGroupWrite(
  invoke: (bridge: NonNullable<ReturnType<typeof getGroupsBridge>>) => Promise<{ ok: boolean; error?: string }>,
  failMessage: string,
  ctx: { setError: (v: string | null) => void; reload: () => Promise<void> },
): Promise<boolean> {
  const bridge = getGroupsBridge();
  if (!bridge) return false;
  const res = await invoke(bridge);
  if (!res.ok) {
    ctx.setError(res.error ?? failMessage);
    return false;
  }
  await ctx.reload();
  return true;
}

function useGroupMutations(opts: {
  projectPath: string;
  setGroups: React.Dispatch<React.SetStateAction<ChatGroupSummary[]>>;
  setActiveGroupId: React.Dispatch<React.SetStateAction<string | null>>;
  setError: (v: string | null) => void;
  reload: () => Promise<void>;
}) {
  const { projectPath, setGroups, setActiveGroupId, setError, reload } = opts;
  const writeCtx = useMemo(() => ({ setError, reload }), [setError, reload]);

  const createGroup = useCallback(
    async (opts?: NewGroupOptions) => {
      const bridge = getGroupsBridge();
      if (!bridge) return null;
      setError(null);
      const res = await bridge.create({
        projectPath: projectPath || null,
        name: opts?.name,
        announcement: opts?.announcement,
        providers: opts?.providers,
      });
      if (!res.ok || !res.group) {
        setError(res.error ?? '新建群聊失败');
        return null;
      }
      // 新组排最前（主进程已按最近活动排序）：直接把摘要插到队首，
      // 省掉一次整表重拉，也让侧边栏立刻出现新行
      const created = res.group;
      setGroups((prev) => [created, ...prev]);
      setActiveGroupId(created.id);
      return created;
    },
    [projectPath, setGroups, setActiveGroupId, setError],
  );

  const updateGroup = useCallback(
    (id: string, patch: { name?: string; announcement?: string }) =>
      runGroupWrite((b) => b.update({ groupId: id, ...patch }), '保存群设置失败', writeCtx),
    [writeCtx],
  );

  const setGroupProviders = useCallback(
    (id: string, providers: string[]) =>
      runGroupWrite((b) => b.setProviders({ groupId: id, providers }), '邀请 Agent 失败', writeCtx),
    [writeCtx],
  );

  const renameGroup = useCallback(
    (id: string, name: string) =>
      runGroupWrite((b) => b.rename({ groupId: id, name }), '改群名失败', writeCtx),
    [writeCtx],
  );

  const removeGroup = useCallback(
    async (id: string) => {
      const bridge = getGroupsBridge();
      if (!bridge) return false;
      const res = await bridge.remove(id);
      if (!res.ok) {
        setError(res.error ?? '删除群聊失败');
        return false;
      }
      // 选中项被删时要落回列表头，否则主区会停留在一个已不存在的组上
      setGroups((prev) => {
        const next = prev.filter((g) => g.id !== id);
        setActiveGroupId((cur) => (cur === id ? (next[0]?.id ?? null) : cur));
        return next;
      });
      return true;
    },
    [setGroups, setActiveGroupId, setError],
  );

  return { createGroup, updateGroup, setGroupProviders, renameGroup, removeGroup };
}

/** 组成员的读写（组成员变了要同步刷新组摘要里的厂商徽标） */
function useMemberActions(opts: {
  setMembers: React.Dispatch<React.SetStateAction<GroupMember[]>>;
  setError: (v: string | null) => void;
  reload: () => Promise<void>;
}) {
  const { setMembers, setError, reload } = opts;

  const loadMembers = useCallback(
    async (groupId: string) => {
      const bridge = getGroupsBridge();
      if (!bridge) return;
      const res = await bridge.members(groupId);
      if (res.ok) setMembers(res.members);
      else setError(res.error ?? '读取群成员失败');
    },
    [setMembers, setError],
  );

  const saveMember = useCallback(
    async (groupId: string, member: GroupMember) => {
      const bridge = getGroupsBridge();
      if (!bridge) return false;
      const res = await bridge.upsertMember({ ...member, groupId });
      if (!res.ok) {
        setError(res.error ?? '保存成员失败');
        return false;
      }
      await loadMembers(groupId);
      await reload();
      return true;
    },
    [loadMembers, reload, setError],
  );

  const removeMember = useCallback(
    async (groupId: string, agentKey: string) => {
      const bridge = getGroupsBridge();
      if (!bridge) return false;
      const res = await bridge.removeMember({ groupId, agentKey });
      if (!res.ok) {
        setError(res.error ?? '移除成员失败');
        return false;
      }
      await loadMembers(groupId);
      await reload();
      return true;
    },
    [loadMembers, reload, setError],
  );

  return { loadMembers, saveMember, removeMember };
}

export function useChatGroups(projectPath: string): ChatGroupsState {
  const [groups, setGroups] = useState<ChatGroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [staff, setStaff] = useState<ChatGroupSummary | null>(null);

  const reload = useCallback(async () => {
    const bridge = getGroupsBridge();
    if (!bridge) {
      setError('当前版本未启用群聊组接口，请重启应用。');
      setLoading(false);
      return;
    }
    const res = await bridge.list(projectPath || null);
    if (res.ok) setGroups(res.groups);
    else setError(res.error ?? '读取群聊列表失败');
    // 参谋单独取：主进程在启动时保证它存在（`ensureStaffGroup`），
    // 取不到说明还没初始化完，这一轮就不显示，下一轮 reload 再试。
    const staffRes = await bridge.staff();
    setStaff(staffRes.ok ? (staffRes.group ?? null) : null);
    setLoading(false);
  }, [projectPath]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const { createGroup, updateGroup, setGroupProviders, renameGroup, removeGroup } =
    useGroupMutations({
      projectPath,
      setGroups,
      setActiveGroupId,
      setError,
      reload,
    });
  const memberApi = useMemberActions({ setMembers, setError, reload });

  /**
   * 选中群 = 进群读消息。
   *
   * 顺序是「先本地清红点、再写已读位点」：等列表重新拉回来才清的话，
   * 点下去会有一段红点仍亮着的空档，看起来像点了没反应。写库失败不回滚本地 ——
   * 下次 reload 会按库里的真实位点重算，未读不会因此被永久吞掉。
   */
  const selectGroup = useCallback((id: string | null) => {
    setActiveGroupId(id);
    if (id === null) return;
    setGroups((prev) => prev.map((g) => (g.id === id && g.unread ? { ...g, unread: false } : g)));
    void getGroupsBridge()?.markRead(id);
  }, []);

  return {
    groups,
    loading,
    error,
    activeGroupId,
    selectGroup,
    reload,
    createGroup,
    updateGroup,
    setGroupProviders,
    renameGroup,
    removeGroup,
    members,
    ...memberApi,
    setError,
    staff,
  };
}
