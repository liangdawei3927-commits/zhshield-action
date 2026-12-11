/**
 * 把一条讨论发言解析成结构化信号（CLAIM / ATTACK / ECHO）。
 *
 * ## 为什么用机器块，而不是从自然语言里猜「谁是主张、谁在攻击」
 *
 * 「张三这个说法不对，因为……」既像主张又像攻击，靠模型或正则猜角色必然漂移。
 * 协议因此要求每轮发言末尾带一对显式标记；这里只做**确定性解析**，猜不出来的
 * 就当没标注，绝不脑补——与「不自报当证据」同一纪律。
 *
 * ## 容错优先于严格
 *
 * 模型没按格式写、target 写错、一条发言里既 CLAIM 又 ATTACK —— 都降级处理、
 * 绝不抛错。一次畸形发言不能连累整轮解析（同 27 号稿「未知字段忽略」）。
 */
import type { DiscussionSignal, DiscussionSignalKind } from './discussion-contract';

/** 标记：CLAIM / ATTACK（可带 target=xxx）/ ECHO；不误匹配正文里的普通方括号 */
const MARKER = /\[\[(CLAIM|ATTACK|ECHO)([^\]]*)\]\]/g;
/** ATTACK 里的 target=xxx 取值 */
const TARGET = /target\s*=\s*([^\s\]]+)/i;

const KIND: Record<string, DiscussionSignalKind> = {
  CLAIM: 'claim',
  ATTACK: 'attack',
  ECHO: 'echo',
};

interface Hit {
  kind: DiscussionSignalKind;
  attrs: string;
  start: number;
  end: number;
}

/**
 * 解析一条发言。返回 0..n 条信号（一条发言可同时立一个 CLAIM、攻击另一条）。
 * 没有标记 → 返回空数组（调用方按「无信号」处理）。
 */
export function parseSignals(raw: string, messageId: string): DiscussionSignal[] {
  const hits: Hit[] = [];
  MARKER.lastIndex = 0; // 全局正则有状态，复用前先重置
  let m: RegExpExecArray | null;
  while ((m = MARKER.exec(raw)) !== null) {
    const kind = KIND[m[1] ?? ''];
    if (!kind) continue;
    hits.push({ kind, attrs: m[2] ?? '', start: m.index, end: MARKER.lastIndex });
  }

  const out: DiscussionSignal[] = [];
  for (let i = 0; i < hits.length; i += 1) {
    const cur = hits[i];
    if (!cur) continue;
    const next = i + 1 < hits.length ? hits[i + 1] : undefined;
    const text = raw.slice(cur.end, next ? next.start : raw.length).trim();
    const signal: DiscussionSignal = { kind: cur.kind, messageId, text };
    if (cur.kind === 'attack') {
      const target = TARGET.exec(cur.attrs)?.[1];
      // 缺 target 时不设字段：没指明攻击对象的 ATTACK 不计为真攻击（见 escalate 的判据）
      if (target) signal.targetMessageId = target;
    }
    out.push(signal);
  }
  return out;
}
