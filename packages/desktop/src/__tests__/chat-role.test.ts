/**
 * 角色与「角色 → 权限」的确定性用例。
 *
 * 这里锁的是**不可被界面绕过的边界**：审查者 / 顾问即使本轮选了自动档，
 * 拿到的也必须是只读。任何一个用例失败，都意味着「干活的」和「检查的」
 * 又变成了同一个角色。
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_AGENT_ROLE_SPECS,
  DEFAULT_CHAT_AGENT_ROLE,
  chatAgentRoleLabel,
  defaultRoleForJoin,
  normalizeChatAgentRole,
  roleChangeRejection,
  rolePromptBlock,
  speakerPermission,
} from '../agent-chat/chat-role';

describe('角色归一化', () => {
  it('三种合法角色原样返回', () => {
    expect(normalizeChatAgentRole('executor')).toBe('executor');
    expect(normalizeChatAgentRole('reviewer')).toBe('reviewer');
    expect(normalizeChatAgentRole('advisor')).toBe('advisor');
  });

  it('脏值 / 缺值一律落到 executor（与迁移前行为一致）', () => {
    expect(normalizeChatAgentRole(undefined)).toBe('executor');
    expect(normalizeChatAgentRole(null)).toBe('executor');
    expect(normalizeChatAgentRole('')).toBe('executor');
    expect(normalizeChatAgentRole('boss')).toBe('executor');
    expect(DEFAULT_CHAT_AGENT_ROLE).toBe('executor');
  });

  it('标签取自同一份规格表', () => {
    expect(chatAgentRoleLabel('reviewer')).toBe('审查者');
    expect(chatAgentRoleLabel('不存在的角色')).toBe('执行者');
    for (const spec of CHAT_AGENT_ROLE_SPECS) {
      expect(spec.hint.length).toBeGreaterThan(0);
    }
  });
});

describe('进群默认角色预设', () => {
  it('Claude 在多人群里默认审查者（Codex 写、Claude 验的协作方式）', () => {
    expect(defaultRoleForJoin('claude', ['codex'])).toBe('reviewer');
  });

  it('Claude 一个人进群时仍是执行者：单 Agent 群切执行档要能直接干', () => {
    expect(defaultRoleForJoin('claude', [])).toBe('executor');
    expect(defaultRoleForJoin('claude', ['claude'])).toBe('executor');
  });

  it('其他厂商一律执行者：让谁验收不由系统替用户猜', () => {
    expect(defaultRoleForJoin('codex', ['claude'])).toBe('executor');
    expect(defaultRoleForJoin('gemini', ['claude', 'codex'])).toBe('executor');
  });

  it('两人群：只有 Claude 是审查者，不会出现「两个审查者没人写」', () => {
    const roles = ['claude', 'codex'].map((p, i, all) =>
      defaultRoleForJoin(p, all.filter((x) => x !== p || all.indexOf(p) !== i)),
    );
    expect(roles).toEqual(['reviewer', 'executor']);
  });
});

describe('角色 → 本轮权限', () => {
  it('执行者跟随用户选的档位（存量行为不变）', () => {
    expect(speakerPermission('executor', 'plan')).toBe('plan');
    expect(speakerPermission('executor', 'manual')).toBe('manual');
    expect(speakerPermission('executor', 'auto')).toBe('auto');
    expect(speakerPermission(undefined, 'auto')).toBe('auto');
  });

  it('审查者 / 顾问在任何轮次档位下都只读', () => {
    for (const role of ['reviewer', 'advisor'] as const) {
      expect(speakerPermission(role, 'plan')).toBe('plan');
      expect(speakerPermission(role, 'manual')).toBe('plan');
      expect(speakerPermission(role, 'auto')).toBe('plan');
    }
  });

  it('脏档位也按只读处理，不会因为拼写错误放出写权限', () => {
    expect(speakerPermission('reviewer', 'yolo' as never)).toBe('plan');
    expect(speakerPermission('executor', 'yolo' as never)).toBe('plan');
  });
});

describe('角色提示词', () => {
  it('执行者不生成任何文字（保持存量提示词逐字不变）', () => {
    expect(rolePromptBlock('executor')).toBe('');
    expect(rolePromptBlock(undefined)).toBe('');
  });

  it('审查者明确要求不改文件、不动手', () => {
    const block = rolePromptBlock('reviewer');
    expect(block).toContain('审查者');
    expect(block).toContain('不改任何文件');
  });

  it('顾问明确要求只给判断与建议', () => {
    const block = rolePromptBlock('advisor');
    expect(block).toContain('顾问');
    expect(block).toContain('建议');
  });
});

describe('同一场讨论内角色不可变', () => {
  it('已有发言时改角色：拒绝并说清怎么改', () => {
    const msg = roleChangeRejection('executor', 'reviewer', true);
    expect(msg).toContain('同一场讨论');
    expect(msg).toContain('新开话题');
  });

  it('角色没变：放行（重复保存不该被拦）', () => {
    expect(roleChangeRejection('reviewer', 'reviewer', true)).toBeNull();
  });

  it('还没有发言：允许改（新建时选错角色是常态）', () => {
    expect(roleChangeRejection('executor', 'advisor', false)).toBeNull();
  });

  it('新增参与者（库里还没有这一行）：放行', () => {
    expect(roleChangeRejection(undefined, 'reviewer', true)).toBeNull();
    expect(roleChangeRejection(null, 'reviewer', true)).toBeNull();
  });

  it('脏值先归一化再比较：boss 与 executor 视为同一角色', () => {
    expect(roleChangeRejection('boss', 'executor', true)).toBeNull();
  });
});
