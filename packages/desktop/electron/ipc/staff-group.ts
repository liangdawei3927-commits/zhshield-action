/**
 * 参谋群：**唯一**一个不属于任何项目、单成员、永久存活的群（迁移 025）。
 *
 * ## 为什么不复用 `chatGroups:create`
 *
 * 那条路径会走 `syncProviders`（`chat-groups.ts:109`），而它用 `BUILTIN_AGENTS`
 * 的模板覆盖成员的 `name` / `duty` / `systemPrompt` / `role`。参谋的人格是
 * `chief-of-staff/profile/` 里的档案，不是 DeepSeek 那条通用群聊模板
 * （`chat-core.ts:197`）。若让同步逻辑跑一遍，参谋的人格会在**建群那一瞬间**
 * 被替换成「你正在一个多模型群聊里…」，而且用户看不出原因——这属于
 * `17-号稿 §C.10` 记的静默失败第 2 条。
 *
 * 所以这里直接 `upsertChatGroupMember` 写入，绕开同步。
 *
 * ## 为什么幂等
 *
 * 每次应用启动都会调一次。若不做「存在即返回」，重装、崩溃重开、多窗口
 * 同时启动都会各建一个参谋群，然后用户会看到好几个「参谋」。
 */
import type { ChatGroupRow } from '@zh/db';
import { createChatGroup, getStaffGroup, upsertChatGroupMember } from '@zh/db';

/**
 * 与仓库其余文件同一写法：从函数的入参反推 db 类型，而不是直接 import
 * `better-sqlite3`——那个包在 desktop 侧没有类型声明，直接 import 会编译失败。
 */
type Db = NonNullable<Parameters<typeof getStaffGroup>[0]>;

/** 参谋群的固定标识。用常量而不是随机 uuid：全局唯一，且出问题时一眼能认出来 */
export const STAFF_GROUP_ID = 'staff-group';

/** 参谋成员的固定 key，与 `BUILTIN_AGENTS` 里的 key 不冲突 */
export const STAFF_AGENT_KEY = 'chief';

/** 参谋的系统提示词。**不是**那批专家模板，档案由 `memoryBlock` 每轮注入 */
const STAFF_SYSTEM_PROMPT =
  '你是对方的常驻参谋。你只谈判断，不代他动手：不写代码、不改文件、不运行会写盘的命令。' +
  '你手上有一份关于他的档案，用它的方式见每轮注入的记忆片段。' +
  '判断要有依据，依据不足时直接说「档案里没有依据」，不要用常识补充。';

/**
 * 确保参谋群存在，返回它。已存在则原样返回，不修改任何字段。
 *
 * 不修改已存在的群是刻意的：档案、成员提示词都可能被用户手工调整过，
 * 每次启动覆盖一遍等于把用户的修改擦掉。
 */
export function ensureStaffGroup(db: Db): ChatGroupRow {
  const existing = getStaffGroup(db);
  if (existing) return existing;

  const group = createChatGroup(db, {
    id: STAFF_GROUP_ID,
    projectId: null,
    name: '参谋',
    kind: 'staff',
  });

  upsertChatGroupMember(db, {
    groupId: group.id,
    agentKey: STAFF_AGENT_KEY,
    provider: 'deepseek',
    // 模型跟随 dsh profile（`agent-default-model`），不在这里写死：
    // 写死会让换模型变成改代码，而它本该是用户配置
    model: null,
    name: '参谋',
    duty: '常驻参谋：只谈判断，不代你动手',
    systemPrompt: STAFF_SYSTEM_PROMPT,
    // 复用 advisor：权限上只读、只给判断，正是参谋要的（16 号稿附录 B）
    role: 'advisor',
    sortOrder: 0,
  });

  return getStaffGroup(db) ?? group;
}

/** 该会话是否属于参谋群（供 `chat.ts` 的 `handleSend` 判定） */
export function isStaffGroupId(db: Db, groupId: string | null | undefined): boolean {
  if (!groupId) return false;
  const row = db.prepare('SELECT kind FROM chat_group WHERE id = ?').get(groupId) as
    | { kind: string }
    | undefined;
  return row?.kind === 'staff';
}
