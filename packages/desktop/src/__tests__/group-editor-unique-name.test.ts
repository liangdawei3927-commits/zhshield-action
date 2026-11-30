/**
 * 编辑弹窗的默认群名要避开重名（13 号稿 §1.4 的另一半）。
 *
 * ## 为什么弹窗这一侧也要管
 *
 * 主进程建群时会自动去重，但那是**保存之后**的事：用户在弹窗里看到
 * 「新群聊」，点保存，列表里冒出来的是「新群聊 · Claude/Codex」——
 * 名字在眼皮底下变了一次。用户会以为是系统改了他的输入。
 *
 * 所以弹窗打开的瞬间就要给一个不重名的默认值，让他看到的就是最终落库的那个。
 *
 * ## 为什么不在弹窗里直接用厂商段
 *
 * 弹窗打开时厂商是**空的**（2026-11-26 用户要求取消默认勾选）。此时写
 * 「新群聊 · Agent 群」等于把「还没选人」刻进名字；用户马上勾两家，
 * 名字却已经定死。序号（`新群聊 2`）在这种时刻更诚实。
 */
import { describe, expect, it } from 'vitest';
import { initialDraft } from '../agent-chat/group-editor-logic';

describe('新建群时的默认名', () => {
  it('没有已存在的群 → 干净的「新群聊」', () => {
    expect(initialDraft(null, []).name).toBe('新群聊');
  });

  it('不传已有群名（旧调用方 / SSR 单渲染）→ 退回固定默认名，不抛错', () => {
    expect(initialDraft(null).name).toBe('新群聊');
  });

  it('已有「新群聊」→ 默认名带序号，避免打开就是重名', () => {
    expect(initialDraft(null, ['新群聊']).name).toBe('新群聊 2');
  });

  it('连号也避开：已有 1 和 2 → 给 3', () => {
    expect(initialDraft(null, ['新群聊', '新群聊 2']).name).toBe('新群聊 3');
  });

  it('与用户自己的群名不冲突时不受影响', () => {
    expect(initialDraft(null, ['前端重构', '评审']).name).toBe('新群聊');
  });
});

describe('编辑已有群时不改名', () => {
  const group = {
    id: 'g1',
    name: '评审 · Gemini',
    announcement: '',
    project_id: null,
    sessionCount: 1,
    providers: ['gemini'],
    lastActiveAt: '2026-11-30 10:00:00',
    lastMessage: null,
    unread: false,
    created_at: '2026-11-30 09:00:00',
    updated_at: '2026-11-30 10:00:00',
  };

  it('初值就是原群名 —— 哪怕它与别的群同名也不动（去重只针对新建）', () => {
    expect(initialDraft(group, ['评审 · Gemini', '评审 · Gemini']).name).toBe('评审 · Gemini');
  });
});
