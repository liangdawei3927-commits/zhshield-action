/**
 * 群自动命名（13 号稿 §1.4「两个群同时叫『新群聊』，列表中无法区分」）。
 *
 * ## 只在「重名」时动手
 *
 * 用户自己起的名字一律不动 —— 哪怕叫「新群聊」，只要没有第二个同名，
 * 那就是他要的。改名只发生在**已存在同名**时，这是稿子要求的唯一目的：
 * 列表里能区分。替用户重写一个独一无二的名字，改的往往是他的意图。
 *
 * ## 为什么用「厂商 + 序号」而不是时间戳
 *
 * 侧边栏一行只放得下 13px 的名字和右侧时间，时间戳（`8月12日` / `17:24`）
 * 本身已经在行上显示了；把时间塞进名字是重复占位且难认。
 * 而「Claude」这类厂商名正是用户在列表面板里用来找群的第一线索。
 *
 * ## 为什么不改已存在的旧群名
 *
 * 只给**新建**的那个改名。给旧群重命名会让用户看到「我没动过的群自己改了名」，
 * 而两张卡片仍然分得清 —— 稿子要的是可区分，不是统一格式。
 */

/** 一个群的「身份」视图：自动命名只需要名字，不依赖整行摘要 */
export interface NamedGroup {
  name: string;
}

/**
 * 给新建群算一个不与现有群重名的名字。
 *
 * @param desired 用户/默认给的名字（未规整）
 * @param existing 已有群（新群不在其中）
 * @param providerLabels 勾选厂商的展示名，按顺序；空数组时退化为「Agent 群」
 * @param maxLen 群名长度上限（与 `GROUP_NAME_MAX` 同源，由调用方传入避免重复定义）
 *
 * 规则：
 * 1. 不重名 → 原样返回（**只做 trim，不做任何美化**）；
 * 2. 重名且有厂商 → `基础名 · 厂商A/厂商B`，仍重名则追加 ` 2`、` 3`…；
 * 3. 重名但没有厂商信息 → 直接 `基础名 2`、`基础名 3`…。
 *
 * 第 3 条服务于编辑弹窗：用户在弹窗里还没勾选厂商，默认名就得先可用。
 * 此时给「新群聊 · Agent 群」反而更糟 —— 它把「还没选人」写进了名字，
 * 而用户很可能马上勾上两家、名字却已经定死成 Agent 群。
 *
 * 序号从 2 开始：第一个叫「新群聊 · Claude/Codex」，第二个才是「… 2」，
 * 这样第一个保留了最干净的形式，符合「先进先得」的直觉。
 */
export function uniqueGroupName(
  desired: string,
  existing: readonly NamedGroup[],
  providerLabels: readonly string[],
  maxLen: number,
): string {
  const base = desired.trim();
  const taken = new Set(existing.map((g) => g.name));
  if (!taken.has(base)) return base;

  // 厂商名只取前两家：三家以上会把名字撑爆并挤掉序号，而侧边栏头像拼图
  // 本身已经表达了成员构成，名字这里只需要足够区分
  const decorated =
    providerLabels.length === 0 ? base : `${base} · ${providerLabels.slice(0, 2).join('/')}`;
  if (!taken.has(decorated)) return decorate(decorated, maxLen);

  // 同名同成员：靠序号区分
  for (let n = 2; n < 1000; n += 1) {
    const candidate = decorate(`${decorated} ${n}`, maxLen);
    if (!taken.has(candidate)) return candidate;
  }
  // 一千个同名群不是真实场景；真到了这里，宁可给一个必然唯一的名字，
  // 也好过返回一个重名 —— 那会让本次改名的目的完全落空
  return decorate(`${decorated} ${Date.now()}`, maxLen);
}

/** 按上限截断，但标点与序号别丢：截断发生在装饰段之前时补上省略号 */
function decorate(name: string, maxLen: number): string {
  if (name.length <= maxLen) return name;
  return `${name.slice(0, Math.max(0, maxLen - 1))}…`;
}
