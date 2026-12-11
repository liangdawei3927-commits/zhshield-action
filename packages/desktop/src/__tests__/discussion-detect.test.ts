/**
 * 纯附和检测（discussion-detect）单测。
 *
 * 重点：只认显式 [[ECHO]]；claim/attack/none 一律不判（不确定就不下结论）。
 */
import { describe, expect, it } from 'vitest';
import { detectEcho, isEchoMessage } from '../agent-chat/discussion-detect';
import type { DiscussionSignal } from '../agent-chat/discussion-contract';

function sig(kind: DiscussionSignal['kind']): DiscussionSignal {
  return { kind, messageId: 'm', text: 't' };
}

describe('detectEcho', () => {
  it('ECHO 判为附和', () => {
    expect(detectEcho(sig('echo'))).toBe(true);
  });

  it('CLAIM 不判附和', () => {
    expect(detectEcho(sig('claim'))).toBe(false);
  });

  it('ATTACK 不判附和', () => {
    expect(detectEcho(sig('attack'))).toBe(false);
  });

  it('无标记 none 不判附和（不确定就不下结论）', () => {
    expect(detectEcho(sig('none'))).toBe(false);
  });
});

describe('isEchoMessage', () => {
  it('只有 [[ECHO]] 的发言 → 纯附和', () => {
    expect(isEchoMessage('同意楼上。[[ECHO]] 附随 m1')).toBe(true);
  });

  it('带 CLAIM 的发言 → 不算纯附和（给了论据）', () => {
    expect(isEchoMessage('[[CLAIM]] 加缓存能降延迟')).toBe(false);
  });

  it('CLAIM 与 ECHO 混在一起 → 不算纯附和（有实质内容）', () => {
    expect(isEchoMessage('[[CLAIM]] 加缓存 [[ECHO]] 但我附随')).toBe(false);
  });

  it('普通发言（无标记）→ 不算附和', () => {
    expect(isEchoMessage('我认为应该先缓存再上线')).toBe(false);
  });
});
