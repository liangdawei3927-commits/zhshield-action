/**
 * 未读的清除口径（13 号稿 §1.2，未决 2 的落地取值）。
 *
 * ## 取「进入即清」，但「进入」必须是用户自己点的
 *
 * 稿子给的另一个选项是「读到最新一条才清」。本仓库没有采用，原因不是懒：
 * 消息流在每一条新消息到达时都会自动滚到底（`useChatPageEffects`），
 * 群开着的时候用户永远处在最新一条上 —— 「是否读到最新」在实现上恒为真。
 * 再去做一套滚动位置追踪，算出来的还是一个永远返回 true 的判断，
 * 属于假精度；真要让它有区分度，还得先推翻「新消息自动滚到底」这条交互。
 *
 * 所以「读」定义为：**用户把某个群打开、并且看得见**。
 *
 * ## 两条容易漏的边界
 *
 * 1. **冷启动的自动选中不算读**。稿子原文：「只有显式的『读』动作才推进
 *    `lastReadAt`；打开列表不是读」。如果启动时直接进最近活跃的群并清红点，
 *    验收用例 1（关闭期间产生消息 → 下次打开必须有红点）在最常见的场景下
 *    必然失败 —— 有新消息的群，恰恰就是最近活跃的那个。
 * 2. **窗口不可见时不算读**。最小化 / 切到别的应用时 Agent 还在继续说话，
 *    用户一个字都没看见，此时推进位点等于把「有新消息」这件事悄悄销掉。
 *
 * 本模块只放判定，不碰 React 与 IPC，好在 node 测试环境里直接验证。
 */

/** 判定只需要这两项；用结构化类型而不是 `ChatGroupSummary`，测试不必造整行 */
export interface UnreadGroup {
  id: string;
  unread: boolean;
}

/**
 * 冷启动时自动进入哪个群。
 *
 * 取「第一个没有未读的群」（列表已按最近活跃排序）；全都有未读时返回 null，
 * 停在列表上让用户自己点 —— 红点本来就该由用户来消化，而不是被自动选中吃掉。
 */
export function pickBootGroup(groups: readonly UnreadGroup[]): string | null {
  return groups.find((g) => !g.unread)?.id ?? null;
}

/**
 * 当前打开的群收到新消息时，能否推进已读位点。
 *
 * 群必须是当前打开的群，且窗口可见；缺任一条都不算「读到」。
 */
export function shouldAdvanceReadPoint(opts: {
  activeGroupId: string | null;
  documentVisible: boolean;
}): boolean {
  return opts.activeGroupId !== null && opts.documentVisible;
}
