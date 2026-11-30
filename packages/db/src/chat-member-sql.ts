/**
 * 从「写入入参」取出两张成员表共有的七列。
 *
 * 单独成函数的原因：`chat_agent` 与 `chat_group_member` 的入参只有容器键
 * 与会话钥匙之差，其余七列同名同义。两处各写一遍对象字面量时门禁实测到
 * 1 处 duplicated-code，而这类重复的真实风险是**字段映射漂移** ——
 * 某处漏了 `?? 0`（sortOrder 变成 undefined，SQLite 会拒绝绑定）或
 * `?? null`（model 变 undefined）时，只有运行到那一行才会炸。
 */
export function memberSharedOf(params: {
  agentKey: string;
  provider: string;
  model?: string | null;
  name: string;
  duty: string;
  systemPrompt: string;
  sortOrder?: number;
}): {
  agentKey: string;
  provider: string;
  model: string | null;
  name: string;
  duty: string;
  systemPrompt: string;
  sortOrder: number;
} {
  return {
    agentKey: params.agentKey,
    provider: params.provider,
    model: params.model ?? null,
    name: params.name,
    duty: params.duty,
    systemPrompt: params.systemPrompt,
    sortOrder: params.sortOrder ?? 0,
  };
}

/**
 * 群聊两张成员表共用的 SQL 片段（迁移 015 / 016）。
 *
 * ## 为什么必须共用
 *
 * `chat_agent`（会话内参与者）与 `chat_group_member`（组成员）都要表达
 * 同一件事：**同一 (容器, agent_key) 重复写入是改名，不是新增**。
 *
 * 插成两条的实际后果：群里出现两个同名成员，各自被 @ 一半、各自持有半份上下文 ——
 * 用户看不出这是 bug，只会觉得「AI 有时候没听见我」。
 *
 * 而两处的 `DO UPDATE SET` 列清单若不一致，会出现更隐蔽的故障：
 * 「改组里改名字生效、改会话里改名字不生效」，排查时根本想不到是两条 SQL 的差别。
 * 提取成常量让两者永远同步。
 *
 * 只提取「列清单」这半句，不提取整条 INSERT：两张表的列（session_id / group_id、
 * agent_session_id 有无）本就不同，硬合并成一条要加一堆分支，反而更难读。
 */

import type Database from 'better-sqlite3';

/**
 * 写完成员行后读回它。
 *
 * 两个 upsert 都以「读回写入的行」收尾，且都在读不到时抛错 —— 那条抛错
 * 不是防御性代码，它是**写入键拼错时唯一会报警的地方**（SQLite 的
 * ON CONFLICT 目标写错时静默插入重复行，只有按预期键读不到才会暴露）。
 *
 * 提取而非各写一遍：两边读不到的报错文案也必须一致，否则用户搜索报错时
 * 只能搜到一半的案例。
 */
export function readBackMember<T>(
  db: Database.Database,
  opts: { table: string; containerKey: string; containerValue: string; agentKey: string },
): T {
  const row = db
    .prepare(`SELECT * FROM ${opts.table} WHERE ${opts.containerKey} = ? AND agent_key = ?`)
    .get(opts.containerValue, opts.agentKey) as T | undefined;
  if (!row) throw new Error(`${opts.table} 写入后读不到：${opts.agentKey}`);
  return row;
}

/**
 * 两张成员表的 ON CONFLICT 子句（调用方各自拼上自己的容器键） */
export function onConflictUpdateMember(containerKey: string): string {
  return `ON CONFLICT(${containerKey}, agent_key) DO UPDATE SET
       model = excluded.model,
       name = excluded.name,
       duty = excluded.duty,
       system_prompt = excluded.system_prompt,
       sort_order = excluded.sort_order`;
}

/**
 * 写入 / 更新一张成员表的完整动作（插入 + 读回）。
 *
 * 两张表的列只差「容器键」与「有没有会话钥匙」，其余七列完全同序同义。
 * 各写一遍时门禁实测到 1 处 duplicated-code —— 而这类重复的真实风险是
 * **列的绑定顺序错位**：`duty` 与 `systemPrompt` 都是字符串，
 * 写反了类型检查照样通过，表现是「提示词变成了职责说明」，
 * 排查时要读整段业务逻辑才发现是 SQL 参数顺序问题。
 *
 * @param spec.columns 插入列名（顺序必须与 values 一致）
 * @param spec.values  绑定值（顺序必须与 columns 一致）
 */
export function upsertMemberRow<T>(db: Database.Database, spec: {
  table: string;
  /** 承载容器键的列名：chat_agent 是 session_id，chat_group_member 是 group_id */
  containerKey: string;
  /** 两张表共有的七列，按固定顺序 */
  shared: {
    agentKey: string;
    provider: string;
    model: string | null;
    name: string;
    duty: string;
    systemPrompt: string;
    sortOrder: number;
  };
  containerValue: string;
  /** chat_agent 独有的会话钥匙；组成员表传 undefined 表示没有这一列 */
  agentSessionId?: string | null;
}): T {
  const hasSessionKey = spec.agentSessionId !== undefined;
  const columns = [
    spec.containerKey,
    'agent_key',
    'provider',
    'model',
    'name',
    'duty',
    'system_prompt',
    ...(hasSessionKey ? ['agent_session_id'] : []),
    'sort_order',
  ];
  const values: Array<string | number | null> = [
    spec.containerValue,
    spec.shared.agentKey,
    spec.shared.provider,
    spec.shared.model,
    spec.shared.name,
    spec.shared.duty,
    spec.shared.systemPrompt,
    ...(hasSessionKey ? [spec.agentSessionId ?? null] : []),
    spec.shared.sortOrder,
  ];

  db.prepare(
    `INSERT INTO ${spec.table} (${columns.join(', ')})
     VALUES (${columns.map(() => '?').join(', ')})
     ${onConflictUpdateMember(spec.containerKey)}`,
  ).run(...values);

  return readBackMember<T>(db, {
    table: spec.table,
    containerKey: spec.containerKey,
    containerValue: spec.containerValue,
    agentKey: spec.shared.agentKey,
  });
}
