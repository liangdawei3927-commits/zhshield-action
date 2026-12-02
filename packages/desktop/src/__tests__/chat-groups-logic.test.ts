/**
 * 三层结构（厂商栏 / 群 / 话题）的数据与纯逻辑守卫。
 *
 * 这些断言锁住的都是「看起来能用但会误导用户」的问题：
 *
 * 1. **厂商目录顺序与配色唯一**：侧边栏顺序是产品约定；两条同色会让
 *    消息流里的「谁说的」失去意义（用户靠颜色扫视，不读名字）。
 * 2. **组成员 key 与厂商一致**：不一致的话 @提及 一半失效。
 * 3. **加进群 ≠ 加进话题**：老话题是快照，往群里加的新成员不自动进去 ——
 *    这个「不明显」的行为必须被显式测到并显式提示，否则用户以为加坏了。
 * 4. **词表与主进程 registry 同序**：漂移会导致「侧边栏有这家，建群时报不支持」。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GROUP_PROVIDERS,
  PROVIDER_CATALOG,
  catalogEntry,
  providerColor,
  providerDisplayName,
  providerGlyph,
} from '../agent-chat/provider-catalog';
import {
  buildMember,
  hasProvider,
  memberKeyForProvider,
  memberToAgent,
  missingFromTopic,
  templateForProvider,
} from '../agent-chat/group-member-logic';
import { BUILTIN_AGENTS, type ChatAgent } from '../agent-chat/chat-core';

describe('厂商目录：一级侧边栏的数据源', () => {
  it('目录齐全且默认顺序固定（新增厂商必须显式确认顺序）', () => {
    expect(PROVIDER_CATALOG.map((p) => p.id)).toEqual([
      'claude',
      'codex',
      'gemini',
      'opencode',
      'cursor',
      'workbuddy',
      'deepseek',
      'glm',
    ]);
  });

  it('每家都有展示名、职责、颜色、徽标（缺一个侧边栏就会画不全）', () => {
    for (const p of PROVIDER_CATALOG) {
      expect(p.label.trim()).not.toBe('');
      expect(p.duty.trim()).not.toBe('');
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(p.glyph.trim()).not.toBe('');
    }
  });

  it('颜色互不相同（同色会让消息流里的「谁说的」失去意义）', () => {
    const colors = PROVIDER_CATALOG.map((p) => p.color.toLowerCase());
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('每家都有内置模板：否则新群拉进来的成员没有职责与提示词', () => {
    for (const p of PROVIDER_CATALOG) {
      expect(templateForProvider(p.id)).not.toBeNull();
    }
  });

  it('默认只拉 Claude + Codex（全拉会撞上未登录的那几家）', () => {
    expect(DEFAULT_GROUP_PROVIDERS).toEqual(['claude', 'codex']);
    // 但必须是跨厂商的：同厂商两家体现不出「真实模型之间的分歧」
    expect(new Set(DEFAULT_GROUP_PROVIDERS).size).toBe(2);
  });

  it('未知厂商回落到中性显示而不是崩溃', () => {
    expect(catalogEntry('mistral')).toBeUndefined();
    expect(providerDisplayName('mistral')).toBe('mistral');
    expect(providerColor('mistral')).toBe('#6b7280');
    expect(providerGlyph('mistral')).toBe('M');
  });

  it('未知厂商颜色是稳定的（同一未知厂商每次都同色）', () => {
    expect(providerColor('zzz')).toBe(providerColor('zzz'));
  });
});

describe('组成员：key 生成', () => {
  it('内置厂商直接用厂商名（@ 提及短且唯一）', () => {
    expect(memberKeyForProvider('claude', [])).toBe('claude');
    expect(memberKeyForProvider('opencode', [])).toBe('opencode');
  });

  it('同厂商重复拉进来时退化为 custom_<n>，不覆盖已有成员', () => {
    // Claude 扮两个人格是合法用法，但不能因此把第一位覆盖掉
    expect(memberKeyForProvider('claude', [{ key: 'claude' }])).toBe('custom_1');
  });

  it('已有 custom_1 时继续往后取', () => {
    expect(memberKeyForProvider('claude', [{ key: 'claude' }, { key: 'custom_1' }])).toBe(
      'custom_2',
    );
  });
});

describe('组成员：由厂商造成员', () => {
  it('内置厂商带上模板的职责与提示词', () => {
    const m = buildMember('codex', []);
    const tpl = templateForProvider('codex')!;
    expect(m.key).toBe('codex');
    expect(m.name).toBe(tpl.name);
    expect(m.provider).toBe('codex');
    expect(m.duty).toBe(tpl.duty);
    expect(m.systemPrompt).toBe(tpl.systemPrompt);
    // 模型留空交给 CLI：模型名会过期，不写死
    expect(m.model).toBeNull();
  });

  it('未知厂商也能加（name 回落为 provider 本身）', () => {
    const m = buildMember('mistral', []);
    expect(m.name).toBe('mistral');
    expect(m.provider).toBe('mistral');
    // 空提示词是合法状态：编一段出来会盖掉模型本来的差异
    expect(m.systemPrompt).toBe('');
  });
});

describe('组成员 → 话题参与者', () => {
  it('新加入的人不带任何会话钥匙（否则会继承别的话题的上下文）', () => {
    const member = buildMember('claude', []);
    const agent = memberToAgent(member);
    expect(agent.sessionId).toBeNull();
    expect(agent.provider).toBe('claude');
    expect(agent.key).toBe('claude');
  });

  it('职责与提示词原样带过去', () => {
    const agent = memberToAgent({
      key: 'x',
      name: 'X',
      provider: 'claude',
      model: 'gpt-x',
      duty: '职责一句话',
      systemPrompt: '人格提示词',
    });
    expect(agent.duty).toBe('职责一句话');
    expect(agent.systemPrompt).toBe('人格提示词');
    expect(agent.model).toBe('gpt-x');
  });
});

describe('hasProvider：侧边栏格子的「已加入」判定', () => {
  it('按厂商判断而不是按 key（同厂商多开也应算已加入）', () => {
    const members = [{ provider: 'claude' }, { provider: 'codex' }];
    expect(hasProvider(members, 'claude')).toBe(true);
    expect(hasProvider(members, 'gemini')).toBe(false);
  });

  it('空群没有任何一家', () => {
    expect(hasProvider([], 'claude')).toBe(false);
  });
});

describe('missingFromTopic：老话题不自动跟进新成员', () => {
  const agent = (provider: string): ChatAgent => ({
    key: provider,
    name: provider,
    provider,
    model: null,
    duty: '',
    systemPrompt: '',
    sessionId: null,
  });

  it('群里有、话题里没有的成员被列出', () => {
    const groupMembers = [
      {
        key: 'claude',
        name: 'Claude',
        provider: 'claude',
        model: null,
        duty: '',
        systemPrompt: '',
      },
      { key: 'codex', name: 'Codex', provider: 'codex', model: null, duty: '', systemPrompt: '' },
      {
        key: 'opencode',
        name: 'OpenCode',
        provider: 'opencode',
        model: null,
        duty: '',
        systemPrompt: '',
      },
    ];
    const topicAgents = [agent('claude'), agent('codex')];
    const missing = missingFromTopic(groupMembers, topicAgents);
    expect(missing.map((m) => m.provider)).toEqual(['opencode']);
  });

  it('按厂商比对而不是 key：同厂商的另一位不算缺失', () => {
    // 话题里已有「Claude（安全专家）」，群里再有一个「Claude（务实派）」时
    // 不该提示缺失 —— 用户会以为要再加一个，实际已经有这家了
    const groupMembers = [
      {
        key: 'custom_1',
        name: 'Claude 务实派',
        provider: 'claude',
        model: null,
        duty: '',
        systemPrompt: '',
      },
    ];
    const missing = missingFromTopic(groupMembers, [agent('claude')]);
    expect(missing).toEqual([]);
  });

  it('完全覆盖时返回空', () => {
    const groupMembers = [
      {
        key: 'claude',
        name: 'Claude',
        provider: 'claude',
        model: null,
        duty: '',
        systemPrompt: '',
      },
    ];
    expect(missingFromTopic(groupMembers, [agent('claude')])).toEqual([]);
  });

  it('空群 / 空话题都不报缺失', () => {
    expect(missingFromTopic([], [])).toEqual([]);
    expect(missingFromTopic([], [agent('claude')])).toEqual([]);
  });
});

describe('内置模板：每家都要求「像同事聊天」', () => {
  it('与目录一一对应且 provider 互不相同', () => {
    expect(BUILTIN_AGENTS).toHaveLength(PROVIDER_CATALOG.length);
    expect(new Set(BUILTIN_AGENTS.map((a) => a.provider)).size).toBe(PROVIDER_CATALOG.length);
  });

  it('所有提示词都不要求写文档，且限制篇幅', () => {
    for (const a of BUILTIN_AGENTS) {
      expect(a.systemPrompt).toContain('聊天');
      expect(a.systemPrompt).toContain('200 字');
    }
  });

  it('默认不写死模型名（模型名会过期）', () => {
    for (const a of BUILTIN_AGENTS) expect(a.model).toBeNull();
  });
});
