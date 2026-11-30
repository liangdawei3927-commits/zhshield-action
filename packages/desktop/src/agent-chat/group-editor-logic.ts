/**
 * 群设置弹窗的纯逻辑（默认值 / 校验 / 只提交真正改动的字段）。
 *
 * 单独成模块的理由和 `group-name.ts` 一样：这几条判断有三个消费方 ——
 * 弹窗的保存按钮是否置灰、提交时给主进程什么、以及测试。
 * 三处各写一遍，必然出现「按钮能点但提交被判非法」这种自相矛盾。
 *
 * 提交策略是**只给改动项**：
 * - 名字用 `normalizeGroupName` 判「是否真的改了」（只多打空格不算改）
 * - 公告去掉首尾空行后与旧值比较
 * - 成员列表与旧 providers 集合比较
 * 一项都没改时 `patch` 为空且 `providers` 为 null —— 调用方据此直接关弹窗，
 * 不发请求（发了也只是往数据库写一遍同样的值，还会把列表顺序搅动一次）。
 */
import type { ChatGroupSummary } from './chat-contract';
import { GROUP_NAME_MAX, normalizeGroupName } from './group-name';
import { uniqueGroupName } from './group-naming';
import { PROVIDER_CATALOG } from './provider-catalog';
import { normalizeProviderOrder } from './provider-order';

/** 公告长度上限：消息区顶部那块横幅最多显示三行，再多也只能展开看 */
export const ANNOUNCEMENT_MAX = 500;

export interface GroupEditorDraft {
  name: string;
  announcement: string;
  /** 勾选的厂商 id（顺序即侧边栏头像拼图的顺序） */
  providers: string[];
}

/**
 * 弹窗打开时的初值：新建**不预勾任何一家**，编辑回填现有值。
 *
 * 2026-11-26 用户要求取消默认勾选（原 Claude + Codex）。既然弹窗已有「全选」
 * 与逐家勾选，预勾反而像系统替用户做了决定、还容易漏看。空勾态由 `canSaveDraft`
 * 与 `AgentPickList` 的红字提示兜住，不会建出无人发言的空群。
 *
 * 注意这里与 `DEFAULT_GROUP_PROVIDERS` 刻意分开：后者是**无人值守链路**（冷启动
 * 自动建群 / 多 Agent 核实）的兜底，那些场景没有用户可问，必须给一家能跑的；
 * 弹窗是有人在场的选择，默认留空才符合「用户自己定」。
 */
export function initialDraft(
  group: ChatGroupSummary | null,
  /**
   * 已有群名（新建时用来避开重名）。
   *
   * 不传时退回固定默认名 —— 既有测试与 SSR 单渲染都走这条，它们没有群列表。
   * 线上会传：否则用户在弹窗里看到「新群聊」，保存后主进程把它改成
   * 「新群聊 · Claude/Codex」，名字在眼皮底下变了一次。
   */
  existingNames: readonly string[] = [],
): GroupEditorDraft {
  if (!group) {
    // 厂商留空的理由见上方注释；那一段名字由序号区分（`新群聊 2`），
    // 不写成「· Agent 群」—— 用户马上要勾人，别把「还没选」写进名字
    return {
      name: uniqueGroupName('新群聊', existingNames.map((name) => ({ name })), [], GROUP_NAME_MAX),
      announcement: '',
      providers: [],
    };
  }
  return { name: group.name, announcement: group.announcement, providers: [...group.providers] };
}

/** 只保留目录里存在的厂商并去重（保持勾选顺序） */
export function cleanProviders(list: readonly string[]): string[] {
  const known = PROVIDER_CATALOG.map((p) => p.id);
  return list.filter((id, i) => known.includes(id) && list.indexOf(id) === i);
}

/**
 * 勾选 / 取消一家厂商，返回新的 draft。
 *
 * 做成纯函数而不是组件里的 setDraft 闭包：勾选语义（保序、可重复点）
 * 与「提交什么」同属一组规则，放一起才能一起测。
 */
export function toggleProvider(draft: GroupEditorDraft, id: string): GroupEditorDraft {
  const providers = draft.providers.includes(id)
    ? draft.providers.filter((p) => p !== id)
    : [...draft.providers, id];
  return { ...draft, providers };
}

/** 目录里的全部厂商 id（顺序即头像拼图顺序），全选按钮的数据源 */
export const ALL_PROVIDER_IDS: readonly string[] = PROVIDER_CATALOG.map((p) => p.id);

/**
 * 是否已把目录里的厂商全勾上。
 *
 * 判「目录里每家都在」而不是比数组长度：chosen 可能混进历史脏数据（未知厂商），
 * 长度相等会误判成全选，全选按钮的文案就跟着错。
 */
export function allProvidersSelected(chosen: readonly string[]): boolean {
  return ALL_PROVIDER_IDS.every((id) => chosen.includes(id));
}

/**
 * 全选 / 取消全选，返回新的 draft。
 *
 * 全选按**当前侧边栏顺序**铺开（默认取目录顺序），这样群内头像拼图的次序
 * 与用户拖出来的次序一致；取消全选直接清空 —— 提交校验会在 `planGroupSave`
 * 里拦住「一个都没勾」。纯函数，不改原对象。
 *
 * 传入的顺序经 `normalizeProviderOrder` 补齐/去重：就算外部顺序是脏的，
 * 全选也不会漏掉某一家（漏一家等于用户拉进群的人少一个）。
 */
export function setAllProviders(
  draft: GroupEditorDraft,
  selected: boolean,
  ids: readonly string[] = ALL_PROVIDER_IDS,
): GroupEditorDraft {
  return { ...draft, providers: selected ? normalizeProviderOrder(ids) : [] };
}

/** 两个集合是否等价（顺序无关：勾选顺序变了但成员没变，不该发请求） */
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((v, i) => v === sortedB[i]);
}

export interface GroupSavePlan {
  /** 只含真正改动的字段；空对象 = 不需要更新群信息 */
  patch: { name?: string; announcement?: string };
  /** `null` = 成员不用改；数组 = 要写到组的成员列表 */
  providers: string[] | null;
  /** 非空 = 弹窗不该提交，把这句话显示出来 */
  error: string | null;
}

/**
 * 把弹窗里的输入折算成一次提交。
 *
 * `group` 为 null 表示新建：此时名字必须非空、成员必须非空，
 * 且两项都要提交（不存在「没改」这个状态）。
 */
export function planGroupSave(
  draft: GroupEditorDraft,
  group: ChatGroupSummary | null,
): GroupSavePlan {
  const providers = cleanProviders(draft.providers);
  if (providers.length === 0) {
    return { patch: {}, providers: null, error: '群里至少要留一个 Agent' };
  }

  const patch: { name?: string; announcement?: string } = {};
  const name = normalizeGroupName(draft.name, group?.name ?? '');
  if (draft.name.trim() === '') {
    return { patch: {}, providers: null, error: '群名不能为空' };
  }
  if (name) patch.name = name;

  const announcement = draft.announcement.trim().slice(0, ANNOUNCEMENT_MAX);
  if (group === null) {
    if (announcement !== '') patch.announcement = announcement;
  } else if (announcement !== group.announcement.trim()) {
    patch.announcement = announcement;
  }

  const providersChanged =
    group === null || !sameMembers(providers, cleanProviders(group.providers));
  return { patch, providers: providersChanged ? providers : null, error: null };
}

/** 保存按钮是否可点：名字非空 + 至少勾一家（与 `planGroupSave` 的 fatal 判据一致） */
export function canSaveDraft(draft: GroupEditorDraft): boolean {
  return draft.name.trim() !== '' && cleanProviders(draft.providers).length > 0;
}

/** 群名输入上限，供 input 的 maxLength 用（与规整逻辑同源，别各写一个数） */
export const NAME_MAX = GROUP_NAME_MAX;
