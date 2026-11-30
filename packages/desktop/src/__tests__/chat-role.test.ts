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
  normalizeChatAgentRole,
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
