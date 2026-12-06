/**
 * 参谋发送路径的两类状态提示：档案状态与同源冲突。
 *
 * ## 为什么从 `chat.ts` 拆出来
 *
 * `chat.ts` 已顶到 400 行代码门禁，而这两段都只做副作用：发送路径只负责
 * 「什么时候调」，提示内容与去重状态放这里，编排逻辑才不会被一堆文案挤出
 * 可读范围。
 *
 * ## 两类提示的共同纪律
 *
 * 都是状态型提示：持续成立时只发一次，状态变化才重发。否则用户三分钟就
 * 学会无视它们（与 `emitDone` 的失忆提示「一次只发一条」同一条理由）。
 */
import type { BrowserWindow } from 'electron';
import { getStaffGroup, listChatGroupMembers, listChatGroups } from '@zh/db';
import { sameOriginProviders, type StaffMemory } from './staff-session-opts';
import { STAFF_AGENT_KEY } from './staff-group';
import type { ChatEvent } from './chat-events-type';

type Db = NonNullable<Parameters<typeof getStaffGroup>[0]>;
type Emit = (win: BrowserWindow, event: ChatEvent) => void;

/** `staffRoundOpts` 的返回形状：只取提示需要的那一项，其余原样透传 */
interface StaffRoundParams {
  staffMemory?: StaffMemory;
}

/** 上一次已经提示过的档案状态：按会话记，只记「需要提示」的那两类 */
const lastMemoryNotice = new Map<string, 'missing' | 'truncated'>();

/**
 * 档案降级时说一声（24 号稿 R2 / 21 号稿缺口 2a）。
 *
 * ## 为什么必须提示
 *
 * 读不到档案时参谋照样正常回复，只是每句判断都会退化成「档案里没有依据」。
 * 这句话本身是真话，但它同时也是「功能坏了」的唯一表现 —— 用户无从分辨
 * 「档案里确实没这条」与「档案压根没读到」，因为界面完全一样。
 *
 * ## 为什么要去重
 *
 * 档案缺失会持续很多轮。每轮弹一条提示，用户三分钟就学会无视它，
 * 那时连「档案恢复了吗」也没人看（与 `emitDone` 里失忆提示「一次只发一条」
 * 是同一条理由）。故只在**状态变化**时提示：缺失首次出现提示一次，
 * 截断首次出现提示一次，恢复正常则清掉记录，下次再缺失会重新提示。
 *
 * ## 为什么这函数只做副作用、原样返回入参
 *
 * 它插在 `runAutoDiscussion(...)` 的展开位置：保持「群聊返回空对象」的语义
 * 不变，同时把「要不要提示」的判断留在发送路径上 —— 轮次层不知道
 * UI 长什么样，也不该知道。
 */
export function announceStaffMemory<T extends StaffRoundParams>(
  emit: Emit,
  win: BrowserWindow,
  sessionId: string,
  params: T,
): T {
  const memory = params.staffMemory;
  if (!memory) return params; // 群聊：什么都不做

  const current = memory.missing ? 'missing' : memory.truncated ? 'truncated' : null;
  if (current === null) {
    lastMemoryNotice.delete(sessionId);
    return params;
  }
  if (lastMemoryNotice.get(sessionId) === current) return params;
  lastMemoryNotice.set(sessionId, current);

  emit(win, {
    type: 'notice',
    level: 'info',
    message:
      current === 'missing'
        ? '参谋的档案没读到（目录不存在或索引为空），这一轮起它只能凭通用常识判断，' +
          '结论的可靠性会下降。档案恢复后这条提示会消失。'
        : `参谋的档案索引超过 ${memory.maxLines} 行上限，本轮只注入了前 ${memory.maxLines} 行。` +
          '要点在完整依据里的话，先在档案里把索引精简一下。',
  });
  return params;
}

/** 上一次提示过的冲突集合：按会话记；集合没变就不重复提示 */
const lastInterventionNotice = new Map<string, string>();

/**
 * 谏言：档案里命中的改判 / 矛盾条目主动说一声（26 号稿 S3）。
 *
 * ## 为什么值得主动提示
 *
 * 检索层已经把冲突条目排到最前并注入正文（`staff-retrieval.ts` 的
 * 冲突 > 同场景 > 同标签 > 时间近），但「有冲突」这件事只存在于正文里：
 * 模型可能读懂了也可能读漏了，用户更无从知道这条改判被参谋看没看到。
 * 把命中事实摆到界面上，用户才有机会追问「那你觉得现在算数吗」。
 *
 * ## 为什么按「集合变化」去重，而不是每轮一条
 *
 * 同一批冲突条目会在连续多轮里反复命中（用户还在聊同一件事）。每轮弹一条
 * 等于教用户无视通知（与档案缺失提示同一条理由）。判据取已提示过的
 * entryId 集合：集合不变不提示；出现**新**冲突才补一条。没有冲突时清记录，
 * 下次再命中会重新提示。
 *
 * ## 为什么只提示、不改提示词
 *
 * 冲突条目的正文已在注入里（模型看得到，注入顺序也靠前）；这里再加一段
 * 提示词只会和档案段的「引用前先看来源标记」规则打架。提示词管判断纪律，
 * 界面管可见性，两边不重复说同一件事。
 */
export function announceStaffIntervention<
  T extends { staffConflicts?: readonly { entryId: string; summary: string; date: string }[] },
>(emit: Emit, win: BrowserWindow, sessionId: string, params: T): T {
  const conflicts = params.staffConflicts ?? [];
  if (conflicts.length === 0) {
    lastInterventionNotice.delete(sessionId);
    return params;
  }
  const key = conflicts.map((c) => c.entryId).sort().join(',');
  if (lastInterventionNotice.get(sessionId) === key) return params;
  lastInterventionNotice.set(sessionId, key);

  const latest = [...conflicts].sort((a, b) => b.date.localeCompare(a.date))[0];
  const latestNote = latest ? `（最近一条：${latest.date} ${latest.summary}）` : '';
  emit(win, {
    type: 'notice',
    level: 'info',
    message: `档案里有 ${conflicts.length} 条与当前话题相关的改判 / 矛盾记录${latestNote}`,
  });
  return params;
}

/**
 * 态势卡首次生效时的一次性说明（26 号稿 S1.5）。
 *
 * ## 为什么必须让用户知道
 *
 * S1 起参谋每轮会收到本机项目的诊断摘要（评分、扫描、技术债、最近结论），
 * 而参谋固定跑在第三方厂商通道上——**注入即发送**。用户有权在一开始就
 * 知道"这个开关存在、怎么关"。不说的话，等哪天发现聊天里冒出了项目分，
 * 第一反应是"它怎么知道"。
 *
 * ## 为什么「只出现一次」而不是每次
 *
 * 它与档案缺失提示不同：那是**故障态**，要持续可见；这是一条**告知**，
 * 说清楚一次就够了。反复弹等于教用户无视通知（与 `announceStaffMemory`
 * 同一条理由）。「只提示一次」的判据落盘在档案目录（`situation-notice.json`，
 * 见 `staff-session-opts.ts` 的 `claimSituationNotice`），重启不重复。
 *
 * ## 为什么只做副作用、原样返回入参
 *
 * 与 `announceStaffMemory` 同型：插在 `runAutoDiscussion` 的参数展开链上，
 * 群聊侧字段缺省 = 什么都不做，语义不变。
 */
export function announceStaffSituation<T extends { staffSituationNotice?: boolean }>(
  emit: Emit,
  win: BrowserWindow,
  params: T,
): T {
  if (params.staffSituationNotice !== true) return params;
  emit(win, {
    type: 'notice',
    level: 'info',
    message:
      '参谋现在每轮能看到本机项目的诊断摘要（评分 / 扫描结论 / 技术债 / 最近讨论），' +
      '会随对话发给你配置的参谋模型；只含摘要，不含源码与文件路径。' +
      '不需要的话，可以在档案目录的 config.json 里把 situation.enabled 设为 false。' +
      '这条说明只出现一次。',
  });
  return params;
}

/** 上一次提示过的同源冲突：按会话记，冲突解除后清除，重新出现会再提示 */
const lastSameOriginNotice = new Map<string, string>();

/**
 * 三段参谋提示的**唯一入口**：档案状态 → 谏言 → 态势告知。
 *
 * ## 为什么合并成一个函数
 *
 * 三段的调用顺序在 `chat.ts` 里曾是一条嵌套调用链（每加一段再包一层），
 * 那会把 `handleSend` 顶过 80 行门禁，也让「先说什么后说什么」散落在
 * 参数位置里。顺序本身是有语义的：档案缺失（故障态）最先说，谏言（话题
 * 相关）其次，态势告知（一次性）最后 —— 用户注意力有限，故障优先。
 *
 * 入参只要求各段需要的最小形状；群聊侧字段全缺省 = 三段都静默。
 */
export interface StaffNoticeParams {
  staffMemory?: StaffMemory;
  staffConflicts?: readonly { entryId: string; summary: string; date: string }[];
  staffSituationNotice?: boolean;
}

export function announceStaffNotices<T extends StaffNoticeParams>(
  emit: Emit,
  win: BrowserWindow,
  sessionId: string,
  params: T,
): T {
  const afterMemory = announceStaffMemory(emit, win, sessionId, params);
  const afterIntervention = announceStaffIntervention(emit, win, sessionId, afterMemory);
  return announceStaffSituation(emit, win, afterIntervention);
}

/**
 * 参谋与群内专家同源时提示一次（16 号稿 §8.1 硬规则）。
 *
 * ## 为什么只提示、不自动换 provider
 *
 * 参谋的 CLI 会话钥匙绑定在原厂商，静默切换会让上下文归零，用户只会看到
 * 「参谋突然变了一个人」。换厂商必须是用户的显式操作；这里先把「独立视角
 * 其实不成立」这件事变得可见。
 *
 * ## 为什么去重
 *
 * 同源是配置状态，会在很多轮里持续成立。每轮一条提示等于教用户无视它
 * （与档案缺失提示同一条理由）。冲突解除后清记录，再出现再提示一次。
 */
export interface StaffOriginNoticeOpts {
  emit: Emit;
  win: BrowserWindow;
  db: Db;
  sessionId: string;
  isStaff: boolean;
}

export function announceStaffSameOrigin(opts: StaffOriginNoticeOpts): void {
  const { emit, win, db, sessionId, isStaff } = opts;
  if (!isStaff) return;
  const staffGroup = getStaffGroup(db);
  if (!staffGroup) return;
  const staffMember = listChatGroupMembers(db, staffGroup.id).find(
    (m) => m.agent_key === STAFF_AGENT_KEY,
  );
  const staffProvider = staffMember?.provider ?? '';
  if (staffProvider.trim() === '') return;

  // `listChatGroups` 已排除参谋群：这里拿到的全是项目群的专家
  const others = listChatGroups(db).flatMap((g) => listChatGroupMembers(db, g.id));
  const conflicts = sameOriginProviders(staffProvider, others.map((m) => m.provider));
  if (conflicts.length === 0) {
    lastSameOriginNotice.delete(sessionId);
    return;
  }

  const key = conflicts.join(',');
  if (lastSameOriginNotice.get(sessionId) === key) return;
  lastSameOriginNotice.set(sessionId, key);
  emit(win, {
    type: 'notice',
    level: 'info',
    message:
      `参谋当前与群内专家同源（${key}）：它和专家可能共享同一批盲区，` +
      '独立视角这一项不成立。建议给参谋或专家换一个厂商。',
  });
}
