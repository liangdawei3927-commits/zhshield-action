/**
 * 讨论档的结构化信号与三态（M1）。
 *
 * ## 为什么是单独一个契约文件，而不是直接塞进 chat-contract.ts
 *
 * M1 是「只算不显、不接线」的一刀：这些类型此刻只被几个纯函数与单测消费，
 * 还没进 IPC 边界。等「接线那一刀」真的把它们送过主进程 ↔ 渲染层时，再上移到
 * `chat-contract.ts`（那时才需要「一处定义、两端派生」的纪律）。现在放这里，
 * 是为了这一刀**不改任何共享文件**，坏了好回滚。
 *
 * ## 为什么三态在 M1 只有 unchecked / challenged 两种
 *
 * 绿色「已碰撞·站住」的定义是「有**达标**攻击且未被拆动」，而达标 = 三要素结构
 * 检查，属于 M2。M1 若先留一个 `survived` 枚举，迟早有人「顺手」填上——那就是假绿。
 * 所以 M1 的 ClaimState 刻意不含 survived：**宁可全灰，不出假绿**。
 */

/** 一条发言里能被确定性识别出的结构化意图 */
export type DiscussionSignalKind = 'claim' | 'attack' | 'echo' | 'none';

export interface DiscussionSignal {
  kind: DiscussionSignalKind;
  /** 本发言在库里的行 id（`agent-done` 带回的 messageId） */
  messageId: string;
  /** CLAIM 断言 / ATTACK 要点 / ECHO 附随对象 */
  text: string;
  /** 仅 attack：被攻击消息的 messageId；缺失 = 未指明攻击对象（不计为真攻击） */
  targetMessageId?: string;
}

/** M1 只出这两态；绿（survived）留 M2 达标判定，绝不在这里出现 */
export type ClaimState = 'unchecked' | 'challenged';

export interface ClaimView {
  messageId: string;
  speaker: string;
  text: string;
  state: ClaimState;
  /** 攻击过它的 speaker，去重；仅用于悬停说明 */
  attackedBy: string[];
}

export interface DiscussionState {
  claims: ClaimView[];
}

/** reducer 的输入：一条发言被解析后的结构化结果 + 谁说的 */
export interface DiscussionInput {
  messageId: string;
  speaker: string;
  signals: readonly DiscussionSignal[];
}
