/**
 * 流水线席位与「席位 → 权限」的确定性用例。
 *
 * 这里锁的是**不可被界面绕过的边界**：流水线里审查者 / 顾问即使本轮选了自动档，
 * 拿到的也必须是只读。任何一个用例失败，都意味着「干活的」和「检查的」
 * 又变成了同一个角色。
 *
 * 2026-12-08 起角色只是**流水线席位**：讨论三档全员平等、不看角色；
 * 「仅讨论」的成员在流水线阶段休眠（不发言、不可被交接）。
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_AGENT_ROLE_SPECS,
  DEFAULT_CHAT_AGENT_ROLE,
  chatAgentRoleLabel,
  defaultRoleForJoin,
  hasPipelineSeat,
  normalizeChatAgentRole,
  pipelineMembers,
  roleChangeRejection,
  rolePromptBlock,
  speakerPermission,
} from '../agent-chat/chat-role';

describe('角色归一化', () => {
  it('四种合法角色原样返回', () => {
    expect(normalizeChatAgentRole('none')).toBe('none');
    expect(normalizeChatAgentRole('executor')).toBe('executor');
    expect(normalizeChatAgentRole('reviewer')).toBe('reviewer');
    expect(normalizeChatAgentRole('advisor')).toBe('advisor');
  });

  it('脏值 / 缺值一律落到「仅讨论」：不能猜出一个流水线席位', () => {
    expect(normalizeChatAgentRole(undefined)).toBe('none');
    expect(normalizeChatAgentRole(null)).toBe('none');
    expect(normalizeChatAgentRole('')).toBe('none');
    expect(normalizeChatAgentRole('boss')).toBe('none');
    expect(DEFAULT_CHAT_AGENT_ROLE).toBe('none');
  });

  it('标签取自同一份规格表', () => {
    expect(chatAgentRoleLabel('executor')).toBe('执行者');
    expect(chatAgentRoleLabel('不存在的角色')).toBe('仅讨论');
    for (const spec of CHAT_AGENT_ROLE_SPECS) {
      expect(spec.hint.length).toBeGreaterThan(0);
    }
  });
});

describe('流水线席位判定', () => {
  it('只有「仅讨论」没有席位', () => {
    expect(hasPipelineSeat('none')).toBe(false);
    expect(hasPipelineSeat(undefined)).toBe(false);
    expect(hasPipelineSeat('executor')).toBe(true);
    expect(hasPipelineSeat('reviewer')).toBe(true);
    expect(hasPipelineSeat('advisor')).toBe(true);
  });

  it('pipelineMembers 只留下有席位的成员：其余 Agent 在流水线阶段休眠', () => {
    const agents = [
      { key: 'a', role: 'none' },
      { key: 'b', role: 'executor' },
      { key: 'c' },
      { key: 'd', role: 'reviewer' },
    ];
    expect(pipelineMembers(agents).map((x) => x.key)).toEqual(['b', 'd']);
  });
});

describe('进群默认席位预设', () => {
  it('Claude 执行、Codex 审查、Cursor 顾问（2026-12-08 用户定稿）', () => {
    expect(defaultRoleForJoin('claude')).toBe('executor');
    expect(defaultRoleForJoin('codex')).toBe('reviewer');
    expect(defaultRoleForJoin('cursor')).toBe('advisor');
  });

  it('其余厂商一律「仅讨论」：加进群里不影响流水线', () => {
    expect(defaultRoleForJoin('gemini')).toBe('none');
    expect(defaultRoleForJoin('opencode')).toBe('none');
    expect(defaultRoleForJoin('deepseek')).toBe('none');
    expect(defaultRoleForJoin('')).toBe('none');
  });
});

describe('席位 → 本轮权限', () => {
  it('讨论档不看席位：谁发言都跟随用户选的档位', () => {
    for (const mode of ['exchange', 'debate', 'rebut', undefined] as const) {
      expect(speakerPermission('reviewer', 'manual', mode)).toBe('manual');
      expect(speakerPermission('advisor', 'auto', mode)).toBe('auto');
      expect(speakerPermission('none', 'auto', mode)).toBe('auto');
    }
  });

  it('流水线里执行者跟随档位，审查者 / 顾问 / 仅讨论一律只读', () => {
    expect(speakerPermission('executor', 'auto', 'pipeline')).toBe('auto');
    expect(speakerPermission('executor', 'manual', 'pipeline')).toBe('manual');
    for (const role of ['reviewer', 'advisor', 'none'] as const) {
      expect(speakerPermission(role, 'manual', 'pipeline')).toBe('plan');
      expect(speakerPermission(role, 'auto', 'pipeline')).toBe('plan');
    }
  });

  it('脏档位也按只读处理，不会因为拼写错误放出写权限', () => {
    expect(speakerPermission('reviewer', 'yolo' as never, 'pipeline')).toBe('plan');
    expect(speakerPermission('executor', 'yolo' as never, 'pipeline')).toBe('plan');
  });
});

describe('角色提示词', () => {
  it('执行者与仅讨论都不生成任何文字', () => {
    expect(rolePromptBlock('executor')).toBe('');
    expect(rolePromptBlock('none')).toBe('');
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

describe('同一场讨论内席位不可变', () => {
  it('已有发言时改席位：拒绝并说清怎么改', () => {
    const msg = roleChangeRejection('executor', 'reviewer', true);
    expect(msg).toContain('同一场讨论');
    expect(msg).toContain('新开话题');
  });

  it('席位没变：放行（重复保存不该被拦）', () => {
    expect(roleChangeRejection('reviewer', 'reviewer', true)).toBeNull();
  });

  it('还没有发言：允许改（新建时选错角色是常态）', () => {
    expect(roleChangeRejection('executor', 'advisor', false)).toBeNull();
  });

  it('新增参与者（库里还没有这一行）：放行', () => {
    expect(roleChangeRejection(undefined, 'reviewer', true)).toBeNull();
    expect(roleChangeRejection(null, 'reviewer', true)).toBeNull();
  });

  it('脏值先归一化再比较：boss 与 none 视为同一席位', () => {
    expect(roleChangeRejection('boss', 'none', true)).toBeNull();
  });
});
