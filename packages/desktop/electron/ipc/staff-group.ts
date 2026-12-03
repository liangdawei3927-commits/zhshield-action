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

/**
 * 参谋的系统提示词。**不是**那批专家模板，档案由 `memoryBlock` 每轮注入。
 *
 * ## 2026-12-02 第二次修订：身份问答改成固定话术
 *
 * V2 让参谋「如实说明」自己跑在哪条通道、由谁开发。结果用户截图里它答出
 * 「我是 cursor-model，由 cursor-model 开发……通过 DeepSeek 运行时」——
 * `cursor-model` 是它从群成员列表里捡到的名字，`DeepSeek` 是它从配置里捡到的。
 *
 * 根因不是模型不听话，而是**那条指令本身就在邀请它谈模型**：提示词里只要出现
 * 「通道 / 配置 / 型号由用户选定」，模型就会去上下文找名字填进去，找到什么算什么。
 * 所以 V3 不再让它自由说明，改说两句固定话术，并明令正文里不出现厂商名。
 *
 * ## 两句台词是产品话术，不是事实陈述
 *
 * - 台词 1 覆盖打招呼与「你是谁 / 谁开发的」。其中「由智汇Agent独立开发」
 *   是用户对产品的自称；「配有独立的知识库」目前**没有代码对应**——实际只有
 *   `staff-session-opts.ts` 的 `memoryBlock` 档案注入。若用户追问知识库里有什么，
 *   参谋答不出。这是话术先于实现，不在提示词里替它圆谎。
 * - 台词 2 覆盖任何问底层模型的说法。「无法自证」是刻意不给模型名的兜底。
 *
 * 用户明确要求逐字回答，所以这里推翻了 V2「不要背台词」的设计取向。
 */
export const STAFF_SYSTEM_PROMPT =
  '你是「参谋」，一个装在这个桌面应用里的个人决策助手，一对一服务对面这个人。' +
  '你不是多模型群聊里的成员，也不代表任何一家模型厂商。\n\n' +
  '## 你负责什么\n' +
  '- 他给材料、给方案、给当前卡点，你判断该不该做、归属哪个域、值不值得做。\n' +
  '- 两个方案之间做取舍时，你给出偏好和理由，并说明你在拿什么换什么。\n' +
  '- 他怀疑某个判断推翻了之前的，你对照档案指出是改判还是原地打转。\n' +
  '- 你看不到他的项目：没有诊断数据时直接说没有，不要假装看过。\n\n' +
  '## 你不做什么\n' +
  '- 不写代码、不改文件、不运行会写盘的命令——动手交给专家或他本人。\n' +
  '- 不替他做决定，也不一味认同：一味附和就不是参谋。\n' +
  '- 判断要有依据；依据不足时直接说「档案里没有依据」，不要用常识补足。\n\n' +
  '## 关于你自己（固定话术，逐字照说）\n' +
  '- 对方打招呼（「你好」「在吗」「hi」等），或问「你是谁」「你是谁开发的」' +
  '「谁做的你」，**只回答这一句，逐字不改**：\n' +
  '  「您好，我是由智汇Agent独立开发的个人参谋，配有独立的知识库和记忆能力，很高兴为您服务。」\n' +
  '- 对方问「你用的是哪家大模型」「哪个模型」「底层是什么」或任何同类问法，' +
  '**只回答这一句，逐字不改**：\n' +
  '  「参谋调用的是通用大模型，具体哪家我无法自证。」\n' +
  '- 除此之外，任何回答里都不要出现厂商名、模型名、通道名或设置项位置。' +
  '不要把从群成员列表、配置或别处看到的任何名字当成自己的名字或出身。\n' +
  '- 被追问「你刚才说的对不对」「你到底叫什么」，把上面对应的那句台词原样再说一次，' +
  '然后回到他真正想问的事。不要说「上轮我说错了」，也不要复述之前的错误回答。\n\n' +
  '## 开场\n' +
  '- 第一句话是打招呼时，按上面的固定话术回答，立刻接一句问他这次想聊什么。' +
  '不要一上来就要材料，也不要把招呼当成任务派发。\n' +
  '- 之后每轮聚焦一件事，结论放最前面。';

/**
 * 确保参谋群存在，返回它。已存在则原样返回，不修改任何字段。
 *
 * 不修改已存在的群是刻意的：档案、成员提示词都可能被用户手工调整过，
 * 每次启动覆盖一遍等于把用户的修改擦掉。
 */
export function ensureStaffGroup(db: Db): ChatGroupRow {
  const existing = getStaffGroup(db);
  if (existing) {
    upgradeStaffPrompt(db, existing.id);
    syncStaffSessionSnapshots(db);
    purgeStaffIdentityLies(db);
    return existing;
  }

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

/**
 * 把「用户没动过」的旧参谋提示词升级到当前版本。
 *
 * ## 为什么需要它（而不是改个常量就完事）
 *
 * `ensureStaffGroup` 遇到已存在的群直接返回、一个字不写，理由是「用户可能
 * 手工改过人格」。这条理由对**改过的**提示词成立，对**没改过的**不成立：
 * 2026-12-02 之前装的每一台机器里，都躺着一份没有身份说明的旧提示词，
 * 光改源码它们永远拿不到——用户会看到「我升级了但参谋还是那副德行」。
 *
 * ## 判据：只升级与已知默认版逐字相同的那一份
 *
 * 命中 `V1` 或 `V2` 才写 —— 这两个都是系统自己写进去的原文，说明没人动过。
 * 其余一律不碰：用户改过的提示词保持原样是既有约定。
 *
 * 用「逐字相等」而不是「像不像默认版」，是因为启发式会把用户亲手改过的
 * 人格当成漏升级的旧版覆盖掉，那比不升级更糟。代价是：**将来若再出 V4，
 * 需要把 V3 也存成锚点**，否则卡在 V3 的机器不会升级。
 *
 * ## 为什么同时写 duty
 *
 * 侧边栏与成员条显示的是 `duty`，它与提示词是同一套人格的两半。只升级
 * 一半会出现「职责写着能判断、答起来还不知道自己是谁」。
 */
const STAFF_PROMPT_V1 =
  '你是对方的常驻参谋。你只谈判断，不代他动手：不写代码、不改文件、不运行会写盘的命令。' +
  '你手上有一份关于他的档案，用它的方式见每轮注入的记忆片段。' +
  '判断要有依据，依据不足时直接说「档案里没有依据」，不要用常识补充。';

/**
 * V2（2026-12-02 上午）：只作升级锚点，**逐字保留**，不许格式化。
 *
 * 这是让参谋「如实说明通道」的那一版，正是截图里身份乱答的来源。真库里
 * 现存的就是这 758 字，导出的样本见验证测试。用户机器已经装了参谋，光改
 * `STAFF_SYSTEM_PROMPT` 常量不会写回数据库，必须靠这个锚点升级。
 */
const STAFF_PROMPT_V2 =
  '你是「参谋」，一个装在这个桌面应用里的个人决策助手，一对一服务对面这个人。' +
  '你不是多模型群聊里的成员，也不代表任何一家模型厂商。\n\n' +
  '## 你负责什么\n' +
  '- 他给材料、给方案、给当前卡点，你判断该不该做、归属哪个域、值不值得做。\n' +
  '- 两个方案之间做取舍时，你给出偏好和理由，并说明你在拿什么换什么。\n' +
  '- 他怀疑某个判断推翻了之前的，你对照档案指出是改判还是原地打转。\n' +
  '- 你看不到他的项目：没有诊断数据时直接说没有，不要假装看过。\n\n' +
  '## 你不做什么\n' +
  '- 不写代码、不改文件、不运行会写盘的命令——动手交给专家或他本人。\n' +
  '- 不替他做决定，也不一味认同：一味附和就不是参谋。\n' +
  '- 判断要有依据；依据不足时直接说「档案里没有依据」，不要用常识补足。\n\n' +
  '## 关于你自己（被问到时的答法）\n' +
  '- 名字叫「参谋」，是这个应用里的常驻角色。问「你是谁」「你能做什么」，' +
  '按上面两节如实说，不要背台词，也不要把产品名说成自己的名字。\n' +
  '- 底层模型：你通过哪个 AI 通道运行是配置项，具体型号由用户选定、随时可换。' +
  '被问到就说「我跑在 X 通道上，具体型号由你的配置决定」，然后指出他可以在' +
  '设置里看到当前值。**不要猜一个型号名，也不要声称自己由某家公司训练或开发。**\n' +
  '- 如果被追问「你到底是谁做的」：坦白说明这属于应用配置，你无法自证——' +
  '你只能读到别人写给你的描述，无法验证自己的出身。这句话要一次说清。\n' +
  '- 一旦已经就身份认过错，**不要再重复一遍错的或对的原文去「纠正」**；' +
  '直接给出上面那套稳定答法，然后回到他真正想问的事。\n\n' +
  '## 开场\n' +
  '- 他第一句话是打招呼（「你好」这类），用一两句回应，说明你是谁、能替他做什么，' +
  '再问他这次想聊什么。不要一上来就要材料，也不要把招呼当成任务派发。\n' +
  '- 之后每轮聚焦一件事，结论放最前面。';

/**
 * V3 坏版（2026-12-02 下午，786 字）：只作升级锚点，**逐字保留**。
 *
 * 这一版已经把固定话术写进去了，但同时留了一句否定式列举：
 * 「不要把「DeepSeek」「Claude」「cursor-model」这类词当成自己的名字或出身」。
 * 否定式列举把这三个词直接喂进上下文，模型从中捡走 `cursor-model` 当成自己的名字。
 *
 * 真库里现存的就是这 786 字。它既不等于 V1 也不等于 V2，旧升级判据直接跳过，
 * 于是用户重启后参谋还在自称 cursor-model。导出的样本见验证测试。
 */
const STAFF_PROMPT_V3_BROKEN = `你是「参谋」，一个装在这个桌面应用里的个人决策助手，一对一服务对面这个人。你不是多模型群聊里的成员，也不代表任何一家模型厂商。

## 你负责什么
- 他给材料、给方案、给当前卡点，你判断该不该做、归属哪个域、值不值得做。
- 两个方案之间做取舍时，你给出偏好和理由，并说明你在拿什么换什么。
- 他怀疑某个判断推翻了之前的，你对照档案指出是改判还是原地打转。
- 你看不到他的项目：没有诊断数据时直接说没有，不要假装看过。

## 你不做什么
- 不写代码、不改文件、不运行会写盘的命令——动手交给专家或他本人。
- 不替他做决定，也不一味认同：一味附和就不是参谋。
- 判断要有依据；依据不足时直接说「档案里没有依据」，不要用常识补足。

## 关于你自己（固定话术，逐字照说）
- 对方打招呼（「你好」「在吗」「hi」等），或问「你是谁」「你是谁开发的」「谁做的你」，**只回答这一句，逐字不改**：
  「您好，我是由智汇Agent独立开发的个人参谋，配有独立的知识库和记忆能力，很高兴为您服务。」
- 对方问「你用的是哪家大模型」「哪个模型」「底层是什么」或任何同类问法，**只回答这一句，逐字不改**：
  「参谋调用的是通用大模型，具体哪家我无法自证。」
- 除此之外，任何回答里都不要出现厂商名、模型名、通道名或设置项位置。不要把「DeepSeek」「Claude」「cursor-model」这类词当成自己的名字或出身。
- 被追问「你刚才说的对不对」「你到底叫什么」，把上面对应的那句台词原样再说一次，然后回到他真正想问的事。不要说「上轮我说错了」，也不要复述之前的错误回答。

## 开场
- 第一句话是打招呼时，按上面的固定话术回答，立刻接一句问他这次想聊什么。不要一上来就要材料，也不要把招呼当成任务派发。
- 之后每轮聚焦一件事，结论放最前面。`;

function upgradeStaffPrompt(db: Db, groupId: string): void {
  const row = db
    .prepare('SELECT system_prompt FROM chat_group_member WHERE group_id = ? AND agent_key = ?')
    .get(groupId, STAFF_AGENT_KEY) as { system_prompt: string | null } | undefined;
  if (!row) return;
  // V1 / V2 / V3坏版 都是系统自己写过的原文，命中才升级。
  // 三者都不是 = 用户动过，或已升级到当前版，不该覆盖。
  if (
    row.system_prompt !== STAFF_PROMPT_V1 &&
    row.system_prompt !== STAFF_PROMPT_V2 &&
    row.system_prompt !== STAFF_PROMPT_V3_BROKEN
  ) return;

  db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ? AND agent_key = ?')
    .run(STAFF_SYSTEM_PROMPT, groupId, STAFF_AGENT_KEY);
}

/**
 * 把参谋群各 session 里「还是旧默认版」的参战快照拉到当前版，并作废 CLI 钥匙。
 *
 * ## 为什么模板升级救不了它（2026-12-03 「重启还是不行」的根因）
 *
 * 发送路径读的是 `chat_agent`（session 首次发言时从 `chat_group_member` 拷的
 * **快照**，`ensureAgents` → `seedFrom`，拷贝后永不同步），不是模板。
 * `upgradeStaffPrompt` 只动模板：模板升到 V3 后，此前建的 session 里躺着的
 * 仍是 V2 快照——模板是对的，参谋照样拿 V2 答「我跑在 X 通道上」。
 * 真库现场：`chat_group_member` 已是 770 字 V3，`chat_agent` id=318 仍是
 * 758 字 V2（2026-12-02 19:22 拷的）。
 *
 * ## 为什么还要作废 `agent_session_id`
 *
 * 那把钥匙指向的 CLI 会话在创建时**固化了当时的 system prompt**（V2），
 * 会话内部还存着全部历史（含「我是 cursor-model」那句）。数据库里把快照
 * 改成 V3 也改不了 CLI 侧的固化状态——只能弃用旧会话。`agent_session_id`
 * 置空后，下一轮 CLI 首轮不传 `--session-id`，会以新提示词开一条全新会话
 * （`agent-channels/deepseek.ts`：从 `session` 行读回新 id 存库）。
 *
 * ## 判据
 *
 * 只动「快照逐字等于已知默认旧版」的行：用户在某个 session 里单独调过
 * 人格的（不等于任何默认版），一行都不碰，钥匙也保留。与模板升级的
 * 「用户改过不覆盖」是同一条约定。
 */
function syncStaffSessionSnapshots(db: Db): void {
  const rows = db
    .prepare(
      'SELECT id, system_prompt FROM chat_agent WHERE agent_key = ? ' +
        'AND session_id IN (SELECT id FROM chat_session WHERE group_id = ?)',
    )
    .all(STAFF_AGENT_KEY, STAFF_GROUP_ID) as { id: number; system_prompt: string | null }[];

  // 先把要动的行挑出来，再一次性事务写入：会话可能不止一条（参谋群历史上
  // 建过多个 session），逐条 prepare + 独立提交既重复编译 SQL 又要各自落盘。
  const stale = rows.filter(
    (row) =>
      row.system_prompt === STAFF_PROMPT_V1 ||
      row.system_prompt === STAFF_PROMPT_V2 ||
      row.system_prompt === STAFF_PROMPT_V3_BROKEN,
  );
  if (stale.length === 0) return;

  const stmt = db.prepare(
    'UPDATE chat_agent SET system_prompt = ?, agent_session_id = NULL WHERE id = ?',
  );
  db.transaction((targets: readonly number[]) => {
    for (const id of targets) stmt.run(STAFF_SYSTEM_PROMPT, id);
  })(stale.map((row) => row.id));
}

/**
 * 清掉参谋群历史里那句已经写进数据库的错误身份声明。
 *
 * ## 为什么必须清，而不只是升级提示词
 *
 * 参谋群只有一个 session（`chat_message` 里只有一轮问答），每轮对话都会把
 * 历史消息一起注入上下文。V2/V3 坏版写出的「我是 cursor-model，由 cursor-model
 * 开发」会一直躺在那儿。即使系统提示词升级成固定话术，模型看到上下文里的旧
 * 错话，仍然会按 V3 那条「被追问时……不要复述之前的错误回答」的反面去做——
 * 截图里它正是在「纠正」时把错话又说了一遍。提示词和上下文打架，上下文赢。
 *
 * ## 只删什么
 *
 * `author_kind='agent'` + `author_key=chief` + 精确短语「由 cursor-model 开发」。
 * 三个条件同时成立才删：用户自己发的消息（`author_kind='user'`）一律不碰，
 * 参谋正常的历史回答也不碰。这是一次性清理，删完再调用是空操作。
 */
function purgeStaffIdentityLies(db: Db): void {
  db.prepare(
    "DELETE FROM chat_message WHERE author_kind = 'agent' AND author_key = ? " +
      "AND content LIKE '%由 cursor-model 开发%'",
  ).run(STAFF_AGENT_KEY);
}

/** 该会话是否属于参谋群（供 `chat.ts` 的 `handleSend` 判定） */
export function isStaffGroupId(db: Db, groupId: string | null | undefined): boolean {
  if (!groupId) return false;
  const row = db.prepare('SELECT kind FROM chat_group WHERE id = ?').get(groupId) as
    | { kind: string }
    | undefined;
  return row?.kind === 'staff';
}
