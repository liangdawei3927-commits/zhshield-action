/**
 * 参与者运行状态机（13 号稿 2.1 五态）。
 *
 * ## 为什么状态必须由事件驱动，不能由界面自己「猜」
 *
 * 需求稿零、原则 1：状态来自后端事件，不靠前端定时器假装。反例很具体 ——
 * 用户点「发送」的瞬间就把某家标成「工作中」，而它其实连不上 CLI，
 * 于是界面一直闪、用户等着它干活，实际一个 token 都没产出。
 * 所以 `working` 的起点是 `agent-start`（请求已受理并开跑），不是点发送。
 *
 * ## 为什么 stalled 不闪烁
 *
 * 闪烁只回答「在不在工作」。流已经开始但长时间没有新内容，说明它可能卡住了 ——
 * 这时继续闪就是谎报「还在工作」。`stalled` 因此**停止闪烁**，改成琥珀色常亮
 * 加「暂无响应」，让用户能自己决定要不要中止。
 *
 * ## 为什么每轮要重置
 *
 * 上一轮的 `done` 若跨轮保持，第二轮里就看不出谁在工作：整条成员栏全是常亮的
 * 完成态，与实际正在生成的那一家混在一起。`round-phase` 到新一轮时把
 * done / failed / stalled 全部退回 idle，正在跑的会立刻被 agent-start 再标回 working。
 */
import type { ChatAgent } from './chat-core';

/** 五态（13 号稿 2.1） */
export type AgentRunStatus = 'idle' | 'working' | 'done' | 'stalled' | 'failed';

/** 一条状态记录：状态本身 + 最近一次事件时刻（stalled 判定用） */
export interface AgentStatusEntry {
  state: AgentRunStatus;
  /** 最近一次真实事件的时间戳（毫秒）；idle 时为 0 */
  at: number;
}

export type AgentStatusMap = Record<string, AgentStatusEntry>;

/**
 * 停滞判定阈值（13 号稿未决 5）。
 *
 * 取调用硬超时的一半：`CALL_TIMEOUT_MS` 是 180 秒，到那里就是 failed 了；
 * 90 秒没有任何新增内容足以说明它大概率卡住，而这时用户还有时间自己中止，
 * 不必干等到硬超时。两个数必须成比例地一起改 —— 停滞阈值不能超过硬超时，
 * 否则 stalled 永远不会先于 failed 出现，这个状态就成了死代码。
 */
export const AGENT_STALL_MS = 90_000;

/** 参与者全表 → 初始状态（全员 idle） */
export function initialAgentStatus(agents: readonly ChatAgent[]): AgentStatusMap {
  const map: AgentStatusMap = {};
  for (const a of agents) map[a.key] = { state: 'idle', at: 0 };
  return map;
}

/** 单个状态迁移：只改这一个参与者，其余原样（返回新对象，不原地改） */
export function setOne(
  map: AgentStatusMap,
  key: string,
  state: AgentRunStatus,
  at = Date.now(),
): AgentStatusMap {
  return { ...map, [key]: { state, at } };
}

/** 请求已受理、开始生成 */
export function markWorking(map: AgentStatusMap, key: string, at = Date.now()): AgentStatusMap {
  return setOne(map, key, 'working', at);
}

/**
 * 发言结束。
 *
 * `failed` 直接来自这一轮的成败，不由界面推断：正文为空、进程报错、超时，
 * 主进程都已经判在 `agent-done.failed` 里了。
 */
export function markFinished(
  map: AgentStatusMap,
  key: string,
  failed: boolean,
  at = Date.now(),
): AgentStatusMap {
  return setOne(map, key, failed ? 'failed' : 'done', at);
}

/**
 * 活动心跳：收到该参与者的任何真实事件（增量正文 / 工具进度 / 待办更新）时刷新计时。
 *
 * ## 为什么必须有这一步
 *
 * 停滞的口径是「多久没有新内容」（13 号稿 2.3），所以计时起点必须是**最后一个
 * 真实事件**，而不是 `agent-start`。漏掉这一步时，一家持续输出十几分钟的 Agent
 * 会被看门狗从开跑时刻算起、到 90 秒就标成「暂无响应」—— 界面上明明还在滚字。
 *
 * ## 为什么 stalled 要升回 working
 *
 * 停顿超过阈值后又来了增量，说明它没卡住。不升回去，一次误判会一直挂到
 * `agent-done`，用户在整个生成期都看到一句「暂无响应」。
 *
 * ## 为什么 done / failed / idle 不动
 *
 * 它们是终态或未开跑。迟到的增量事件不能把已经结束的一家「复活」成 working，
 * 也不能让没参与的成员凭空开始闪。
 */
export function touchAgent(map: AgentStatusMap, key: string, at = Date.now()): AgentStatusMap {
  const entry = map[key];
  if (!entry || entry.state === 'done' || entry.state === 'failed' || entry.state === 'idle') {
    return map;
  }
  return { ...map, [key]: { state: 'working', at } };
}

/**
 * 把长时间没有新增内容的 `working` 降为 `stalled`。
 *
 * 只动 `working`：`done` / `failed` 是终态，`idle` 本来就没在工作。
 * `at` 由调用方传入（测试要能造「已经过去 10 分钟」而不真等），
 * 生产侧传 `Date.now()`。
 */
export function demoteStalled(
  map: AgentStatusMap,
  now: number,
  thresholdMs: number = AGENT_STALL_MS,
): AgentStatusMap {
  let changed = false;
  const next: AgentStatusMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry.state === 'working' && now - entry.at >= thresholdMs) {
      next[key] = { state: 'stalled', at: entry.at };
      changed = true;
    } else {
      next[key] = entry;
    }
  }
  // 没有变化就返回原对象：这个函数被定时器每秒调用一次，
  // 无谓地换成新对象会让整棵成员条每帧重渲染
  return changed ? next : map;
}

/**
 * 新一轮开始：把上一轮的终态退回 idle（13 号稿 2.2「按轮重置」）。
 *
 * `working` 保留：并发档里 `round-phase` 之后紧跟着就是各家的 `agent-start`，
 * 中间若把 working 打回 idle，成员条会闪一下灰，看起来像「刚跑起来又停了」。
 */
export function resetRoundStatus(map: AgentStatusMap): AgentStatusMap {
  let changed = false;
  const next: AgentStatusMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry.state === 'done' || entry.state === 'failed' || entry.state === 'stalled') {
      next[key] = { state: 'idle', at: 0 };
      changed = true;
    } else {
      next[key] = entry;
    }
  }
  return changed ? next : map;
}

/**
 * 整体失败 / 用户中止：全部回 idle（13 号稿 2.2）。
 *
 * 中止与失败共用同一个落点：`failed` 有独立文案（红 + 文字）**只在单家失败**时用；
 * 整轮被中止不是某一家的错，给全员标红会让用户误以为这五家都出故障了。
 */
export function resetAllIdle(map: AgentStatusMap): AgentStatusMap {
  let changed = false;
  const next: AgentStatusMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry.state !== 'idle') {
      next[key] = { state: 'idle', at: 0 };
      changed = true;
    } else {
      next[key] = entry;
    }
  }
  return changed ? next : map;
}

/**
 * 一轮收尾：还停在 `working` 的退回 idle，`done` / `failed` 保留。
 *
 * 与 `resetAllIdle` 的差别就在这一条：`done` 是用户要看的「这一轮它答完了」，
 * 一轮结束立刻抹掉等于把刚发生的事实藏起来；而 `working` 留到下一轮就会
 * 一直闪 —— 那正是「中止后不得留任何闪烁」（13 号稿 2.2）要防的。
 */
export function leaveWorking(map: AgentStatusMap): AgentStatusMap {
  let changed = false;
  const next: AgentStatusMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry.state === 'working' || entry.state === 'stalled') {
      next[key] = { state: 'idle', at: 0 };
      changed = true;
    } else {
      next[key] = entry;
    }
  }
  return changed ? next : map;
}

/** 状态显示名：除颜色外必须有文字（13 号稿 2.5 无障碍） */
export function agentStatusLabel(state: AgentRunStatus): string {
  if (state === 'working') return '工作中';
  if (state === 'done') return '已完成';
  if (state === 'stalled') return '暂无响应';
  if (state === 'failed') return '失败';
  return '空闲';
}

/**
 * 是否闪烁。
 *
 * 只有 `working` 闪。`stalled` 明确不闪 —— 这是本状态存在的理由：
 * 一直闪等于谎报还在工作。
 */
export function agentStatusPulses(state: AgentRunStatus): boolean {
  return state === 'working';
}

/**
 * 状态 → 徽标包裹层的颜色类。
 *
 * ## idle 为什么不再降饱和（2026-12-01 用户报障）
 *
 * 原话：「各家的 Agent 不应该是灰色的……不然用户以为是不能用了呢？」。
 * 那时 idle 给的是 `opacity-40 grayscale`，整排 LOGO 被滤成灰块，名称也压成次级灰。
 * 问题是**休眠本来就是常态**：一个界面在没有任何事发生时把七个品牌全部画成
 * 故障色，用户第一反应必然是「这家坏了 / 没装好」，而不是「它闲着」。
 *
 * 变暗只应该表达**需要关注**的状态（stalled 卡住、failed 失败），不能反过来
 * 把常态画成异常。所以：常态一律品牌原色常亮，需要关注才加描边。
 *
 * ## 那还怎么区分 done 与 idle
 *
 * 这两个都是「没在工作」，用户不需要靠明暗去分辨。原先用饱和度区分，代价是
 * 常态被误读成不可用 —— 用一圈极细的成功色描边表达「这一轮它答完了」，
 * 是单向的正向信号，即使看漏也不会产生「不能用」的错觉。
 */
export function agentStatusTone(state: AgentRunStatus): string {
  if (state === 'done') return 'ring-1 ring-emerald-400';
  if (state === 'stalled') return 'ring-1 ring-amber-400';
  if (state === 'failed') return 'ring-1 ring-red-500';
  // idle / working：不加任何滤镜与描边。working 只由闪烁表达（见 agentStatusPulses）
  return '';
}
