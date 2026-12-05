/**
 * 群聊表里「JSON 数组列」的读取骨架。
 *
 * ## 为什么要有这一层
 *
 * 群聊有两列存 JSON 数组：`chat_message.attachments`（迁移 019）与
 * `chat_round_summary.todos`（迁移 027）。两处的解析纪律完全一样——
 * 空串当空数组、腐坏 JSON 当空数组、形状不对的条目逐条剔除而不是整批丢弃——
 * 各写一遍迟早漂移成两种口径（本仓已有「同一件事两处判据」的教训）。
 *
 * ## 为什么读侧一律不抛
 *
 * 一条脏数据不该让整个界面炸掉：附件列写坏了会让话题加载白屏，待办列写坏了
 * 会让一张卡渲染失败。宁可少显示几条，也不能让人打不开。
 *
 * ## 为什么用「校验器」而不是泛型 + 断言
 *
 * 传进来的是 `unknown`（`JSON.parse` 的产物），必须真的逐字段校验过才能当
 * 目标类型用。泛型 `as T` 只是把不确定性藏起来，而这一类缺陷恰恰是「形状
 * 不对却当成对的处理」——校验器把这条边界写在类型上。
 */
/**
 * 解析一列 JSON 数组；任何异常形态一律返回空数组。
 *
 * @param raw 库里读出来的原文；`''` / `null` / `undefined` 都表示「没有内容」
 * @param isValid 逐条校验器：返回 true 的条目才保留
 */
export function parseJsonArrayColumn<T>(
  raw: string | null | undefined,
  isValid: (x: unknown) => x is T,
): T[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValid);
  } catch {
    return [];
  }
}

/** `JSON.stringify` 一个数组列；空数组统一写成 `''`（与迁移里的 `DEFAULT ''` 对齐） */
export function serializeJsonArrayColumn(list: readonly unknown[] | undefined): string {
  return list && list.length > 0 ? JSON.stringify(list) : '';
}
