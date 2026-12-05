/**
 * 跨厂商群聊核心逻辑的守卫（纯函数）。
 *
 * 重点覆盖四处容易出错、且错了会让功能「看起来能用」的地方：
 * 1. **发言人选择**：@ 传空 / @ 到已删参与者时不能让用户点了发送却毫无反应
 * 2. **提示词构造**：并发模式下本轮互不可见，串行模式下必须能看到前者
 * 3. **@ 解析**：最长优先匹配且要「消费」掉，避免「Claude」被「Claud」截走
 * 4. **跨厂商判定**：同厂商多开与真跨厂商在提示上要能区分
 */
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_AGENTS,
  HISTORY_REPLAY_MAX_CHARS,
  buildChatPrompt,
  deriveTitle,
  isCrossProvider,
  makeCustomAgentKey,
  parseMentions,
  pickSpeakers,
  pickSpeakersForMode,
  providerUsage,
  replayHistoryText,
  type ChatAgent,
  type ChatMessage,
} from '../agent-chat/chat-core';

function agent(key: string, provider = 'claude', name = key): ChatAgent {
  return {
    key,
    name,
    provider,
    model: null,
    duty: '',
    systemPrompt: `你是${name}`,
    sessionId: null,
  };
}

function msg(kind: 'user' | 'agent', name: string, content: string): ChatMessage {
  return {
    id: `m_${name}_${content}`,
    kind,
    agentKey: kind === 'agent' ? name : null,
    name,
    content,
    failed: false,
    createdAt: 0,
    attachments: [],
  };
}

describe('pickSpeakers：谁来说话', () => {
  const agents = [agent('a'), agent('b'), agent('c')];

  it('没有 @ 时全员发言', () => {
    expect(pickSpeakers(agents, []).map((x) => x.key)).toEqual(['a', 'b', 'c']);
  });

  it('有 @ 时只让被 @ 的发言', () => {
    expect(pickSpeakers(agents, ['b']).map((x) => x.key)).toEqual(['b']);
  });

  it('@ 到已删除的参与者时退化为全员，而不是没人说话', () => {
    // 这条是防「点了发送什么都没发生」：参与者刚被删、输入框里的 @ 还在
    expect(pickSpeakers(agents, ['gone']).map((x) => x.key)).toEqual(['a', 'b', 'c']);
  });

  it('@ 里混有无效 key 时只取有效的', () => {
    expect(pickSpeakers(agents, ['gone', 'c']).map((x) => x.key)).toEqual(['c']);
  });

  it('群里没有参与者时返回空（调用方据此禁用发送）', () => {
    expect(pickSpeakers([], [])).toEqual([]);
  });
});

describe('pickSpeakersForMode：执行档只有一个执行者', () => {
  const agents = [agent('a'), agent('b'), agent('c')];

  it('讨论档沿用原行为：没 @ 就全员', () => {
    expect(pickSpeakersForMode('debate', agents, []).map((x) => x.key)).toEqual(['a', 'b', 'c']);
  });

  it('执行档没 @ 时只交给第一个参与者（用户定的默认）', () => {
    expect(pickSpeakersForMode('execute', agents, []).map((x) => x.key)).toEqual(['a']);
  });

  it('执行档 @ 了多个也只留第一个：多人同时改同一工作区会互相覆盖', () => {
    expect(pickSpeakersForMode('execute', agents, ['b', 'c']).map((x) => x.key)).toEqual(['b']);
  });

  it('执行档 @ 到已删除的参与者时退化为第一个，而不是全员', () => {
    expect(pickSpeakersForMode('execute', agents, ['gone']).map((x) => x.key)).toEqual(['a']);
  });

  it('未选模式（旧调用方）不受影响', () => {
    expect(pickSpeakersForMode(undefined, agents, []).map((x) => x.key)).toEqual(['a', 'b', 'c']);
  });

  /**
   * 2026-12-05：建群会把 Claude 预设成只读审查者。执行档若仍「取第一个」，
   * 一个 Claude 在前的群切执行档就会挑到一个写不了文件的人 —— 整轮空转，
   * 自报永远是 CONTINUE。这里锁的是「执行档优先挑能写的那一个」。
   */
  it('执行档优先挑执行者，跳过排在前面的只读审查者', () => {
    const reviewerFirst: ChatAgent[] = [
      { ...agent('claude'), role: 'reviewer' },
      { ...agent('codex', 'codex'), role: 'executor' },
    ];
    expect(pickSpeakersForMode('execute', reviewerFirst, []).map((x) => x.key)).toEqual(['codex']);
  });

  it('执行档全员只读时退回第一个，而不是无人发言', () => {
    const allReadOnly: ChatAgent[] = [
      { ...agent('claude'), role: 'reviewer' },
      { ...agent('gemini', 'gemini'), role: 'advisor' },
    ];
    expect(pickSpeakersForMode('execute', allReadOnly, []).map((x) => x.key)).toEqual(['claude']);
  });
});

describe('parseMentions：@ 解析', () => {
  const agents = [agent('claude', 'claude', 'Claude'), agent('codex', 'codex', 'Codex')];

  it('按名字匹配', () => {
    expect(parseMentions('@Claude 这个方案如何', agents)).toEqual(['claude']);
  });

  it('按 key 匹配', () => {
    expect(parseMentions('@codex 你说呢', agents)).toEqual(['codex']);
  });

  it('同时 @ 多个时全部命中且去重', () => {
    expect(parseMentions('@Claude @Codex @Claude', agents)).toEqual(['claude', 'codex']);
  });

  it('最长优先：「Claude」不被更短的名字截走', () => {
    // 若同时存在「Claud」与「Claude」，@Claude 必须只命中后者
    const tricky = [agent('short', 'claude', 'Claud'), agent('long', 'claude', 'Claude')];
    expect(parseMentions('@Claude 你好', tricky)).toEqual(['long']);
  });

  it('没有 @ 时返回空', () => {
    expect(parseMentions('随便聊聊', agents)).toEqual([]);
  });
});

describe('buildChatPrompt：提示词构造', () => {
  const main = agent('claude', 'claude', 'Claude');

  it('首次发言带上群聊历史与用户原话', () => {
    const prompt = buildChatPrompt({
      agent: main,
      history: [msg('user', '你', '历史发言一句')],
      roundSoFar: [],
      userInput: '我想加个新功能',
      firstTime: true,
    });
    expect(prompt).toContain('你是Claude');
    expect(prompt).toContain('历史发言一句');
    expect(prompt).toContain('我想加个新功能');
    // 首次加入要说明「你刚加入这个群聊」，否则模型不知道自己在什么场景
    expect(prompt).toContain('刚加入');
  });

  it('续聊时不重复塞历史，只给本轮新增内容', () => {
    const prompt = buildChatPrompt({
      agent: { ...main, sessionId: 'sid-1' },
      history: [msg('user', '你', '很早以前说过的话')],
      roundSoFar: [msg('agent', 'Codex', '我觉得太贵')],
      userInput: '再想想',
      firstTime: false,
    });
    // 历史不在提示词里：该参与者的 CLI 会话已持有，重复塞会浪费 token 且让模型敷衍
    expect(prompt).not.toContain('很早以前说过的话');
    // 但本轮其他人的发言必须在，否则无法接话
    expect(prompt).toContain('我觉得太贵');
    expect(prompt).toContain('Codex');
  });

  it('并发模式（roundSoFar 为空）续聊时回应的是用户原话', () => {
    const prompt = buildChatPrompt({
      agent: { ...main, sessionId: 'sid-1' },
      history: [],
      roundSoFar: [],
      userInput: '你怎么看',
      firstTime: false,
    });
    expect(prompt).toContain('你怎么看');
    expect(prompt).not.toContain('本轮其他人的发言');
  });

  it('串行模式：后者能看到前者（roundSoFar 非空）', () => {
    const prompt = buildChatPrompt({
      agent: { ...main, sessionId: 'sid-1' },
      history: [],
      roundSoFar: [msg('agent', 'Codex', '我认为该先做原型')],
      userInput: '方案呢',
      firstTime: false,
    });
    expect(prompt).toContain('我认为该先做原型');
    expect(prompt).toContain('本轮其他人的发言');
  });

  it('带上同群其他人的名字，让模型知道自己不是在独白', () => {
    const prompt = buildChatPrompt({
      agent: main,
      history: [],
      roundSoFar: [],
      userInput: '开始',
      firstTime: true,
      peers: ['Claude(claude)', 'Codex(codex)'],
    });
    expect(prompt).toContain('群里还有');
    expect(prompt).toContain('Codex(codex)');
  });

  it('失败的消息不进提示词（缺席不是一种立场）', () => {
    const prompt = buildChatPrompt({
      agent: main,
      history: [{ ...msg('agent', 'Gemini', '超时占位'), failed: true }],
      roundSoFar: [],
      userInput: '开始',
      firstTime: true,
    });
    expect(prompt).not.toContain('超时占位');
  });

  it('人格提示词为空时不报错（允许只用厂商默认风格）', () => {
    const prompt = buildChatPrompt({
      agent: { ...main, systemPrompt: '' },
      history: [],
      roundSoFar: [],
      userInput: '聊聊',
      firstTime: true,
    });
    expect(prompt).toContain('聊聊');
    expect(prompt.length).toBeGreaterThan(0);
  });

  it('人格提示词随每次调用发送（否则模型不知道自己的角色设定）', () => {
    const custom = { ...main, systemPrompt: '你是安全专家，只关心数据泄露风险。' };
    const prompt = buildChatPrompt({
      agent: custom,
      history: [],
      roundSoFar: [],
      userInput: '设计一个日志模块',
      firstTime: true,
    });
    expect(prompt).toContain('安全专家');
    expect(prompt).toContain('数据泄露风险');
  });
});

describe('deriveTitle：会话标题', () => {
  it('取前 24 字并压掉换行', () => {
    const title = deriveTitle('我想讨论\n一个新的功能方案，它需要有多个 Agent 一起参与');
    expect(title).not.toContain('\n');
    expect(title.length).toBeLessThanOrEqual(25);
    expect(title.endsWith('…')).toBe(true);
  });

  it('短标题原样保留', () => {
    expect(deriveTitle('加个功能')).toBe('加个功能');
  });

  it('空输入给默认标题而不是空白', () => {
    expect(deriveTitle('   ')).toBe('新群聊');
    expect(deriveTitle('')).toBe('新群聊');
  });
});

describe('makeCustomAgentKey：自定义参与者 key', () => {
  it('避开已占用的 key', () => {
    expect(makeCustomAgentKey([agent('custom_1')])).toBe('custom_2');
    expect(makeCustomAgentKey([])).toBe('custom_1');
  });

  it('不覆盖内置参与者', () => {
    const builtin = BUILTIN_AGENTS.map((a) => ({ ...a }));
    expect(makeCustomAgentKey(builtin)).toBe('custom_1');
  });
});

describe('内置参与者：必须是真实的多厂商', () => {
  it('每家厂商各不相同（同一模型换视角不算多厂商）', () => {
    const providers = BUILTIN_AGENTS.map((a) => a.provider);
    // 表是可选的模板全集（六家），默认群拉哪几家由 provider-catalog 决定
    expect(new Set(providers).size).toBe(providers.length);
    expect(providers).toEqual(
      expect.arrayContaining(['claude', 'codex', 'gemini', 'opencode', 'cursor', 'workbuddy']),
    );
  });

  it('默认不写死具体模型名（模型名会过期）', () => {
    for (const a of BUILTIN_AGENTS) expect(a.model).toBeNull();
  });

  it('所有人格提示词都要求「像同事聊天」而不是写文档', () => {
    for (const a of BUILTIN_AGENTS) {
      expect(a.systemPrompt).toContain('聊天');
      // 圆桌那套判决式要求不该出现在群聊里
      expect(a.systemPrompt).not.toContain('120 字');
    }
  });

  it('提示词不强行设定互相对立的立场（真差异应来自模型本身）', () => {
    // 早期版本给三个角色设了「支持/反对」的对立立场，那是表演式分歧
    for (const a of BUILTIN_AGENTS) {
      expect(a.systemPrompt).not.toContain('你必须反对');
    }
  });
});

describe('providerUsage / isCrossProvider', () => {
  it('统计各厂商出现次数', () => {
    const agents = [agent('a', 'claude'), agent('b', 'claude'), agent('c', 'codex')];
    expect(providerUsage(agents)).toEqual({ claude: 2, codex: 1 });
  });

  it('两家以上才算跨厂商', () => {
    expect(isCrossProvider([agent('a', 'claude'), agent('b', 'claude')])).toBe(false);
    expect(isCrossProvider([agent('a', 'claude'), agent('b', 'codex')])).toBe(true);
  });

  it('空群不算跨厂商', () => {
    expect(isCrossProvider([])).toBe(false);
  });
});

describe('replayHistoryText：首次发言历史重放上限', () => {
  it('预算内与现有拼接逐字一致', () => {
    const history = [msg('user', '你', '第一句'), msg('agent', 'Claude', '第二句')];
    const { text, omitted } = replayHistoryText(history);
    expect(text).toBe('【你（人类）】第一句\n\n【Claude】第二句');
    expect(omitted).toBe(0);
  });

  it('超预算时只保留最近消息并给出省略条数', () => {
    const big = 'x'.repeat(10_000);
    const history = Array.from({ length: 5 }, (_, i) => msg('agent', 'Claude', `${i}:${big}`));
    const { text, omitted } = replayHistoryText(history);
    expect(text.length).toBeLessThanOrEqual(HISTORY_REPLAY_MAX_CHARS);
    // 保留的是最近一条，最早一条被省略：顺序不能反
    expect(text).toContain('4:');
    expect(text).not.toContain('0:');
    expect(omitted).toBeGreaterThan(0);
  });

  it('单条超预算仍保留：丢掉它等于假装没发生过', () => {
    const { text, omitted } = replayHistoryText([msg('user', '你', 'y'.repeat(30_000))]);
    expect(text).toContain('y');
    expect(omitted).toBe(0);
  });

  it('首次发言提示词在超限时显式说明省略条数', () => {
    const big = 'z'.repeat(10_000);
    const history = Array.from({ length: 5 }, (_, i) => msg('agent', 'Claude', `${i}:${big}`));
    const prompt = buildChatPrompt({
      agent: agent('claude', 'claude', 'Claude'),
      history,
      roundSoFar: [],
      userInput: '现在怎么办',
      firstTime: true,
    });
    expect(prompt).toContain('已省略');
  });
});
