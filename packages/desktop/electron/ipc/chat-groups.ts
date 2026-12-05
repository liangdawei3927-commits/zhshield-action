/**
 * 群聊组 CRUD 的 IPC（016 起）。
 *
 * ## 二级侧边栏要什么，这里就给什么
 *
 * 侧边栏每个组要显示：组名、有几个话题、拉进了哪几家、最后一次动是什么时候。
 * 这些都在主进程聚合好再回传（`chatGroups:list`），而不是让渲染层拿全量会话
 * 自己 groupBy —— 同一份聚合逻辑写两处必然对不上。
 *
 * ## 新建组时默认拉谁
 *
 * 取 `DEFAULT_GROUP_PROVIDERS`（Claude + Codex），不是全量五家：
 * 全拉会让第一次发言就撞上未登录的那几家。这条规则住在渲染层的
 * `provider-catalog.ts` 里（它是展示真源），这里 import 它即可 ——
 * 主进程本来就在 import 渲染层的 `chat-core.ts`（纯逻辑，无 React 依赖）。
 */
import { ipcMain } from 'electron';
import {
  createChatGroup,
  deleteChatGroup,
  deleteChatGroupMember,
  hasUnreadAgentMessage,
  lastGroupMessage,
  listChatGroupMembers,
  listChatGroups,
  listGroupSessions,
  getStaffGroup,
  markChatGroupRead,
  renameChatGroup,
  updateChatGroupMeta,
  upsertChatGroupMember,
} from '@zh/db';
import type { ChatGroupRow } from '@zh/db';
import { BUILTIN_AGENTS } from '../../src/agent-chat/chat-core';
import {
  DEFAULT_GROUP_PROVIDERS,
  PROVIDER_CATALOG,
  providerDisplayName,
} from '../../src/agent-chat/provider-catalog';
import { uniqueGroupName } from '../../src/agent-chat/group-naming';
import { GROUP_NAME_MAX } from '../../src/agent-chat/group-name';
import type { ChatGroupSummary, GroupMember } from '../../src/agent-chat/chat-contract';
import { defaultRoleForJoin, normalizeChatAgentRole } from '../../src/agent-chat/chat-role';
import { toGroupMember } from './chat-agents';
import { STAFF_AGENT_KEY, ensureStaffGroup, isStaffGroupId } from './staff-group';
import { getDb, requireDbReady } from '../ipc-context';

function newGroupId(): string {
  return `grp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 参谋群拒绝任何成员变更时给出的那句话。
 *
 * ## 为什么在 IPC 层再拦一次（界面已经不给入口了）
 *
 * 界面那一层只能保证「用户按正常路径点不到」，保证不了「调用不存在」：
 * 残留的 `showAgents` 状态、将来新加的入口、渲染层某个没判 `solo` 的分支，
 * 都能走到这里。2026-12-02 现场就进过两次（先是 GLM，后是 Claude）。
 *
 * 档案本身现在已经在轮次层按发言人过滤（`staff-speaker-scope.ts`），所以
 * 放行一次不再等于把档案发给第三方模型；但后果仍然是坏的：参谋会话里多出
 * 一个既没有档案、又不知道自己该以什么身份说话的人在发言，用户面对的是
 * 一个冒名的「参谋」。宁可让这个动作静默失败，也不要产生这种状态。
 */
const STAFF_MEMBERS_LOCKED = '参谋是一对一对话，不能添加或移除成员';

/** 参谋群本身也不可删：它没有恢复入口，删掉等于这个功能消失 */
const STAFF_GROUP_LOCKED = '参谋是常驻角色，不能删除';

/** 该组是不是参谋群（组不存在时按「不是」处理，让上游给出自己的错误） */
function lockedStaffGroup(db: NonNullable<ReturnType<typeof getDb>>, groupId: string): boolean {
  return isStaffGroupId(db, groupId);
}

/**
 * 组摘要：把「哪几家、最后一次动、最后一句说了什么」一次算好。
 *
 * `providers` 去重但保序：侧边栏画成员头像拼图时，用户认的是「顺序稳定」，
 * 用 Set 直接转数组会按插入序变化而不易察觉地跳位。
 *
 * `lastMessage` 的作者名在这里定死：人类发言显示「我」（渲染层拿不到
 * 「谁是人类」以外的信息），AI 发言用它在本会话里的展示名，缺失时回落 author_key。
 */
function summarize(
  db: NonNullable<ReturnType<typeof getDb>>,
  group: ChatGroupRow,
): ChatGroupSummary {
  const sessions = listGroupSessions(db, group.id);
  const members = listChatGroupMembers(db, group.id);
  const providers: string[] = [];
  for (const m of members) {
    if (!providers.includes(m.provider)) providers.push(m.provider);
  }
  // 最近活动取「组自身的 updated_at」与「最新会话 updated_at」的较大者：
  // 只开会话不发一言时，组也需要往上浮，否则用户新建的话题看不见
  const latestSession = sessions[0]?.updated_at ?? '';
  const last = lastGroupMessage(db, group.id);
  return {
    id: group.id,
    name: group.name,
    // 行里带的就是真值（迁移 025 之前的老行没有该列时按 project 算），
    // 不在渲染层用 id 猜：`staff-group` 这个固定 id 是主进程的约定，
    // 把它抄到渲染层会让「参谋」这个概念多一处必须同步的字面量
    kind: group.kind === 'staff' ? 'staff' : 'project',
    announcement: group.announcement ?? '',
    project_id: group.project_id,
    sessionCount: sessions.length,
    providers,
    lastActiveAt: latestSession > group.updated_at ? latestSession : group.updated_at,
    lastMessage: last
      ? {
          authorName: last.author_kind === 'user' ? '我' : (last.author_name ?? 'AI'),
          text: last.content,
          createdAt: last.created_at,
        }
      : null,
    // 逐条比较「上次读到哪」而不是只看最后一条：最后一句若是自己发的，
    // 前面 Agent 的话仍然算未读（详见 `hasUnreadAgentMessage` 的口径）
    unread: hasUnreadAgentMessage(db, group.id, group.last_read_at),
    created_at: group.created_at,
    updated_at: group.updated_at,
  };
}

/** 内置厂商 id 白名单：渲染层传来的值不可全信，未知厂商会变成跑不起来的成员 */
const KNOWN_PROVIDERS: readonly string[] = PROVIDER_CATALOG.map((p) => p.id);

/**
 * 把组的「内置成员」对齐到给定厂商列表（建群与「邀请 Agent」共用）。
 *
 * 两步而非一步替换：**先补后删**。中途任何一步抛错时，最坏结果是「多留一个成员」，
 * 而不是「先把人全删了、再补的时候失败」—— 后者会让用户在界面上看到一个空群。
 *
 * **只动内置成员**（`agent_key === provider` 的那批）。自定义成员是用户在
 * Agent 编辑器里建的（`custom_<n>`），它们的 provider 与别人可能相同；
 * 按 provider 一刀切会把它们连带删掉，且用户完全看不出是谁干的。
 *
 * 角色只在**新增**成员时按预设算：upsert 是全列覆盖，若每次都重算，
 * 用户手改过的角色会被下一次编辑群设置悄悄改回去，界面上看不到原因。
 */
function syncProviders(
  db: NonNullable<ReturnType<typeof getDb>>,
  groupId: string,
  providers: readonly string[],
): void {
  const wanted = providers.filter(
    (p, i) => KNOWN_PROVIDERS.includes(p) && providers.indexOf(p) === i,
  );
  wanted.forEach((provider, index) => {
    const tpl = BUILTIN_AGENTS.find((a) => a.provider === provider);
    const agentKey = tpl?.key ?? provider;
    const existing = listChatGroupMembers(db, groupId).find((m) => m.agent_key === agentKey);
    upsertChatGroupMember(db, {
      groupId,
      agentKey,
      provider,
      model: tpl?.model ?? null,
      name: tpl?.name ?? provider,
      duty: tpl?.duty ?? '',
      role: existing?.role ?? defaultRoleForJoin(provider, wanted.filter((p) => p !== provider)),
      systemPrompt: tpl?.systemPrompt ?? '',
      sortOrder: index,
    });
  });
  for (const m of listChatGroupMembers(db, groupId)) {
    if (m.agent_key !== m.provider) continue;
    if (wanted.includes(m.provider)) continue;
    deleteChatGroupMember(db, groupId, m.agent_key);
  }
}

/**
 * 群组的读与建。
 *
 * 原先把 7 个 handler 挤在 `registerGroupCrud` 一个函数里（100 行、圈复杂度 16），
 * 按「读建 / 改属性 / 成员」拆开，每段只看一件事。
 */
function registerGroupReadCreate(): void {
  ipcMain.handle('chatGroups:list', async (_e, projectPath?: string | null) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, groups: [], error: '数据库不可用' };
    const groups = listChatGroups(db, projectPath ?? undefined).map((g) => summarize(db, g));
    // 按最近活动排序：二级侧边栏里用户最先想点的是刚聊过的那个
    groups.sort((a, b) => (a.lastActiveAt < b.lastActiveAt ? 1 : -1));
    return { ok: true, groups };
  });

  // 参谋群单独取：它被 `listChatGroups` 永久排除（迁移 025），
  // 走列表拿不到。这条通道是它唯一的读取入口，界面据此渲染固定项。
  //
  // ## 取不到就补建（2026-12-02）
  //
  // 原先取不到直接返回错误，理由是「启动时 `ensureStaffGroup` 已经建过」。
  // 但那条冷启动只跑**一次**，在 `registerChatIpc` 里。用户在本次运行期间
  // 删掉参谋群之后，直到重启都不会有任何路径把它建回来：读取接口只读、
  // 建群接口建的是项目群、界面上的参谋项跟着消失，用户当场就被卡死。
  //
  // 用户实测踩到：删掉参谋之后问「怎么能添加出来」，答案是「只能重启」。
  // 一个角色该不该存在，不该由「有没有重启过」决定。
  //
  // 补建仍然是幂等的（`ensureStaffGroup` 内部就是「有就返回」），
  // 所以这里读不到时调它一次，相当于把冷启动那条逻辑挪到需要的地方。
  ipcMain.handle('chatGroups:staff', async () => {
    const db = await requireDbReady();
    if (!db) return { ok: false, error: '数据库不可用' };
    const group = getStaffGroup(db) ?? ensureStaffGroup(db);
    if (!group) return { ok: false, error: '参谋群尚未初始化' };
    return { ok: true, group: summarize(db, group) };
  });

  registerGroupCreate();
}

/**
 * 新建组。
 *
 * 单独成函数：它的入参类型与重名逻辑占掉近 50 行，和 list/staff 两条只读通道
 * 放一起会把 `registerGroupReadCreate` 顶过 80 行（阈值）。只读与「写一个组」
 * 本来就是两件事，拆开更贴门禁的口径。
 */
function registerGroupCreate(): void {
  ipcMain.handle(
    'chatGroups:create',
    async (
      _e,
      payload:
        | {
            projectPath?: string | null;
            name?: string;
            announcement?: string;
            providers?: string[];
            kind?: 'project' | 'staff';
          }
        | undefined,
    ) => {
      const db = await requireDbReady();
      if (!db) return { ok: false, error: '数据库不可用' };

      const providers = payload?.providers ?? DEFAULT_GROUP_PROVIDERS;
      if (providers.length === 0) return { ok: false, error: '群里至少要留一个 Agent' };

      // 重名时自动区分（13 号稿 §1.4）。放在主进程而不是弹窗里，
      // 是因为「无人值守建群」不经过弹窗：冷启动默认群、多 Agent 核实群都走这里，
      // 两处各写一遍必然有一天对不上。
      const projectPath = payload?.projectPath ?? null;
      const desired = payload?.name?.trim() || '新群聊';
      const name = uniqueGroupName(
        desired,
        listChatGroups(db, projectPath ?? undefined),
        providers.map(providerDisplayName),
        GROUP_NAME_MAX,
      );
      const kind = payload?.kind === 'staff' ? 'staff' : 'project';
      const group = createChatGroup(db, {
        id: newGroupId(),
        projectId: kind === 'staff' ? null : projectPath,
        name,
        announcement: payload?.announcement ?? '',
        kind,
      });
      // 成员直接落库：空组在界面上没有任何可发言的人，用户会以为功能坏了。
      //
      // 参谋群例外：`syncProviders` 会用 `BUILTIN_AGENTS` 的模板覆盖 name / duty /
      // systemPrompt / role，参谋的人格会被换成通用群聊模板（17 号稿 §C.10 第 2 条）。
      // 它的成员由 `ensureStaffGroup` 自己写。
      if (kind !== 'staff') syncProviders(db, group.id, providers);
      return { ok: true, group: summarize(db, group) };
    },
  );
}

/** 改群名 / 群公告 / 成员 / 删除 */
function registerGroupMutations(): void {
  registerGroupMetaMutations();
  registerGroupDelete();
}

/**
 * 改名 / 公告 / 成员 / 已读：不动组本体，只改属性。
 *
 * 从 `registerGroupMutations` 拆出来单独一个注册器：参谋群的两处守卫（成员锁定、
 * 不可删）带着大段说明，把一张注册表撑到 85 行（阈值 80）。按「改属性」与
 * 「删本体」两件事分开，正好各归各的，也不改变任何注册顺序与行为。
 */
function registerGroupMetaMutations(): void {
  /**
   * 改群名 / 群公告（弹窗一次提交）。
   *
   * 与 `chatGroups:rename` 并存：改名是既有调用路径，保留它不必让老调用方改协议；
   * 而「公告」只走这里。两项都给才写两项，只给一项时另一项不动。
   */
  ipcMain.handle(
    'chatGroups:update',
    async (_e, payload: { groupId: string; name?: string; announcement?: string }) => {
      const db = await requireDbReady();
      if (!db) return { ok: false, error: '数据库不可用' };
      const name = payload.name?.trim();
      if (payload.name !== undefined && !name) return { ok: false, error: '群名不能为空' };
      updateChatGroupMeta(db, payload.groupId, {
        ...(name === undefined ? {} : { name }),
        ...(payload.announcement === undefined ? {} : { announcement: payload.announcement }),
      });
      return { ok: true };
    },
  );

  /** 邀请 / 移出 Agent：整组厂商列表一次提交（与弹窗的勾选一致） */
  ipcMain.handle(
    'chatGroups:setProviders',
    async (_e, payload: { groupId: string; providers: string[] }) => {
      const db = await requireDbReady();
      if (!db) return { ok: false, error: '数据库不可用' };
      if (payload.providers.length === 0) return { ok: false, error: '群里至少要留一个 Agent' };
      // 参谋群的成员锁死在 `chief` 一个：放行一次就等于把档案发给第三方模型
      if (lockedStaffGroup(db, payload.groupId)) {
        return { ok: false, error: STAFF_MEMBERS_LOCKED };
      }
      syncProviders(db, payload.groupId, payload.providers);
      return { ok: true };
    },
  );

  /**
   * 进群即读：推进已读位点，侧边栏红点随之消失。
   *
   * 只有这一个入口能推进 `last_read_at`。改名、拉人、列表刷新都不算「读」——
   * 否则用户没打开的群会被别人的操作顺手标成已读，红点就再也不会出现。
   */
  ipcMain.handle('chatGroups:markRead', async (_e, groupId: string) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, error: '数据库不可用' };
    markChatGroupRead(db, groupId);
    return { ok: true };
  });

  ipcMain.handle('chatGroups:rename', async (_e, payload: { groupId: string; name: string }) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, error: '数据库不可用' };
    const name = payload.name.trim();
    if (name === '') return { ok: false, error: '群名不能为空' };
    renameChatGroup(db, payload.groupId, name);
    return { ok: true };
  });
}

/**
 * 删组。
 *
 * **组内话题一并删除**（数据层实现），故界面必须先让用户确认。
 * 不留下 group_id 指向已消失组的孤儿会话：二级侧边栏只按组列会话，
 * 孤儿会话在界面上永远点不到，等于静默丢数据。
 */
function registerGroupDelete(): void {
  ipcMain.handle('chatGroups:delete', async (_e, groupId: string) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, error: '数据库不可用' };
    // 参谋不可删（2026-12-02）：
    //
    // 它不是一个用户建的群，是应用的一个固定角色（迁移 025 里单成员、永久存活）。
    // 别的群删掉是「我不想要它了」，参谋删掉只会得到「这个功能没了」——
    // 用户实测删完之后找不到任何恢复入口。
    //
    // 和成员锁定（`STAFF_MEMBERS_LOCKED`）同一口径：界面已经不画删除入口，
    // 但渲染层保证不了「调用不存在」，所以 IPC 这一层也拦。
    if (lockedStaffGroup(db, groupId)) {
      return { ok: false, error: STAFF_GROUP_LOCKED };
    }
    deleteChatGroup(db, groupId);
    return { ok: true };
  });
}

function registerGroupCrud(): void {
  registerGroupReadCreate();
  registerGroupMutations();
}

/** 组成员增删改查 */
function registerMemberIpc(): void {
  ipcMain.handle('chatGroups:members', async (_e, groupId: string) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, members: [], error: '数据库不可用' };
    const members: GroupMember[] = listChatGroupMembers(db, groupId).map(toGroupMember);
    return { ok: true, members };
  });

  ipcMain.handle('chatGroups:upsertMember', async (_e, payload: GroupMember & { groupId: string }) => {
    const db = await requireDbReady();
    if (!db) return { ok: false, error: '数据库不可用' };
    if (!payload.name.trim()) return { ok: false, error: '成员名不能为空' };
    if (!payload.provider.trim()) return { ok: false, error: '必须指定厂商通道' };
    // 同上：这是「邀请 Agent 进群」与「一键补齐」共用的写入口
    if (lockedStaffGroup(db, payload.groupId)) {
      return { ok: false, error: STAFF_MEMBERS_LOCKED };
    }

    const row = upsertChatGroupMember(db, {
      groupId: payload.groupId,
      agentKey: payload.key,
      provider: payload.provider,
      model: payload.model,
      name: payload.name.trim(),
      duty: payload.duty.trim(),
      role: normalizeChatAgentRole(payload.role),
      systemPrompt: payload.systemPrompt,
    });
    return { ok: true, member: toGroupMember(row) };
  });

  ipcMain.handle(
    'chatGroups:removeMember',
    async (_e, payload: { groupId: string; agentKey: string }) => {
      const db = await requireDbReady();
      if (!db) return { ok: false, error: '数据库不可用' };
      // 移除这一侧**故意放行**：已经混进去的成员得能清出去（2026-12-02 现场
      // 就有 GLM 和 Claude 两个）。锁住删除等于把用户的烂摊子锁死。
      // 只有参谋本人不许删 —— 删掉它，这个会话就没有说话的人了。
      if (
        lockedStaffGroup(db, payload.groupId) &&
        payload.agentKey === STAFF_AGENT_KEY
      ) {
        return { ok: false, error: '参谋不能被移出' };
      }
      deleteChatGroupMember(db, payload.groupId, payload.agentKey);
      return { ok: true };
    },
  );
}

export function registerChatGroupIpc(): void {
  registerGroupCrud();
  registerMemberIpc();
}
