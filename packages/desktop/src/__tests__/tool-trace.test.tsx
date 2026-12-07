/**
 * 执行档的「做了什么」：工具进度事件 → 状态 → 界面。
 *
 * 这条链路的每一环都要锁：主进程发出的事件形状、渲染层累积与封顶、
 * 界面上的中文标签。执行档最怕的就是「跑了十分钟，什么都没显示」。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyChatEvent, type EventSink, type ProgressMap } from '../agent-chat/chat-events';
import type { ChatEventPayload, ToolProgressItem } from '../agent-chat/chat-contract';
import { ExecuteWorkbench, TodoPanel, ToolTrace } from '../agent-chat/ExecWorkbench';
import { StepRow } from '../agent-chat/StepRow';

function sink(over: Partial<EventSink> = {}): { sink: EventSink; progress: () => ProgressMap } {
  let map: ProgressMap = {};
  const s: EventSink = {
    setStreaming: vi.fn(),
    setThinking: vi.fn(),
    appendMessage: vi.fn(),
    addCost: vi.fn(),
    addTokens: vi.fn(),
    setRunning: vi.fn(),
    setError: vi.fn(),
    setWriteLedger: vi.fn(),
    setRoundInfo: vi.fn(),
    setToolProgress: (fn) => {
      map = fn(map);
    },
    setTodos: vi.fn(),
    setAgentStatus: vi.fn(),
    reloadSessions: vi.fn(),
    ...over,
  };
  return { sink: s, progress: () => map };
}

const EVENT: ChatEventPayload = {
  type: 'tool-progress',
  agentKey: 'claude',
  name: 'Claude',
  provider: 'claude',
  providerLabel: 'Claude',
  kind: 'edit',
  detail: 'src/App.tsx',
};

describe('tool-progress 事件', () => {
  it('按参与者累积，字段原样保留', () => {
    const { sink: s, progress } = sink();
    applyChatEvent(EVENT, s);
    applyChatEvent({ ...EVENT, kind: 'run', detail: 'pnpm test' }, s);
    expect(progress().claude.map((i) => i.kind)).toEqual(['edit', 'run']);
    expect(progress().claude[1].detail).toBe('pnpm test');
  });

  it('缺字段时兜底成 other，不把 undefined 写进界面', () => {
    const { sink: s, progress } = sink();
    applyChatEvent({ type: 'tool-progress' }, s);
    const got = progress()[''];
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      agentKey: '',
      kind: 'other',
      detail: '',
    });
  });

  it('跨轮保留但封顶 500 条：长时间任务不能让数组无限长', () => {
    // 27 号稿起工作台按轮分段、跨轮保留，上限从每轮 200 提高到会话内 500
    const { sink: s, progress } = sink();
    for (let i = 0; i < 560; i += 1) applyChatEvent({ ...EVENT, detail: `f${i}.ts` }, s);
    expect(progress().claude.length).toBe(500);
    // 保留的是最近的：最早那条已被挤掉
    expect(progress().claude[499].detail).toBe('f559.ts');
  });
});

describe('tool-result 事件', () => {
  it('按 stepId 原地合并状态、耗时与输出，不新增条目', () => {
    const { sink: s, progress } = sink();
    applyChatEvent({ ...EVENT, stepId: 's1' }, s);
    applyChatEvent({ ...EVENT, kind: 'run', detail: 'pnpm test', stepId: 's2' }, s);
    applyChatEvent(
      {
        type: 'tool-result',
        agentKey: 'claude',
        stepId: 's2',
        status: 'fail',
        exitCode: 1,
        durationMs: 1200,
        outputTail: 'boom',
      },
      s,
    );
    const list = progress().claude;
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({
      status: 'fail',
      exitCode: 1,
      durationMs: 1200,
      outputTail: 'boom',
    });
  });

  it('结果找不到开始态时忽略，不凭空造一条无主结果行', () => {
    const { sink: s, progress } = sink();
    applyChatEvent(
      { type: 'tool-result', agentKey: 'claude', stepId: 'missing', status: 'ok' },
      s,
    );
    expect(progress().claude ?? []).toHaveLength(0);
  });
});

describe('ToolTrace 渲染', () => {
  const one: ToolProgressItem = {
    agentKey: 'claude',
    name: 'Claude',
    provider: 'claude',
    providerLabel: 'Claude',
    kind: 'edit',
    detail: 'src/App.tsx',
  };

  it('显示「谁 / 什么动作 / 哪个文件」', () => {
    const html = renderToStaticMarkup(<ToolTrace progress={{ claude: [one] }} running />);
    expect(html).toContain('data-testid="tool-trace"');
    expect(html).toContain('Claude');
    expect(html).toContain('改');
    expect(html).toContain('src/App.tsx');
  });

  it('不在运行时不显示：停下的按钮旁边挂一条旧时间线会让人以为还在跑', () => {
    expect(renderToStaticMarkup(<ToolTrace progress={{ claude: [one] }} running={false} />)).toBe('');
  });

  it('没有进度时不占空间', () => {
    expect(renderToStaticMarkup(<ToolTrace progress={{}} running />)).toBe('');
  });
});

describe('TodoWrite 解析（Claude）', () => {
  it('三种状态原样保留', async () => {
    const { readTodoInput } = await import('../../electron/agent-channels/claude');
    expect(
      readTodoInput({
        todos: [
          { content: '读代码', status: 'completed' },
          { content: '改实现', status: 'in_progress' },
          { content: '跑测试', status: 'pending' },
        ],
      }),
    ).toEqual([
      { content: '读代码', status: 'completed' },
      { content: '改实现', status: 'in_progress' },
      { content: '跑测试', status: 'pending' },
    ]);
  });

  it('脏值不许变成空待办：非数组 → 空清单，content 非字符串 → 跳过，乱状态 → pending', async () => {
    const { readTodoInput } = await import('../../electron/agent-channels/claude');
    expect(readTodoInput({ todos: 'not-array' })).toEqual([]);
    expect(readTodoInput({ todos: [null, { content: 42 }] })).toEqual([]);
    expect(readTodoInput({ todos: [{ content: 'x', status: 'weird' }] })).toEqual([
      { content: 'x', status: 'pending' },
    ]);
  });
});

describe('todo-list 事件与面板', () => {
  it('全量覆盖：执行者删掉的条目必须消失', () => {
    const { sink: s, progress: _p } = sink();
    let todos: Record<string, Array<{ content: string; status: 'completed' }>> = {};
    const sinkWithTodos: EventSink = {
      ...s,
      setTodos: (fn) => {
        todos = fn(todos);
      },
    } as EventSink;
    applyChatEvent({ type: 'todo-list', agentKey: 'claude', todos: [{ content: 'a', status: 'completed' }] }, sinkWithTodos);
    applyChatEvent({ type: 'todo-list', agentKey: 'claude', todos: [{ content: 'b', status: 'pending' }] }, sinkWithTodos);
    expect(todos.claude.map((t) => t.content)).toEqual(['b']);
  });

  it('面板显示进度、删除线与标记', () => {
    const html = renderToStaticMarkup(
      <TodoPanel
        running
        todos={{
          claude: [
            { content: '读代码', status: 'completed' },
            { content: '改实现', status: 'in_progress' },
          ],
        }}
      />,
    );
    expect(html).toContain('data-testid="todo-panel"');
    expect(html).toContain('1/2');
    expect(html).toContain('进行中');
    expect(html).toContain('✓');
    expect(html).toContain('line-through');
  });

  it('没有清单时不占空间（讨论档不显示空面板）', () => {
    expect(renderToStaticMarkup(<TodoPanel running todos={{}} />)).toBe('');
  });
});

describe('执行档工作台', () => {
  const items: ToolProgressItem[] = [
    { agentKey: 'claude', name: 'Claude', provider: 'claude', providerLabel: 'Claude', kind: 'read', detail: 'a.ts', at: 0 },
    { agentKey: 'claude', name: 'Claude', provider: 'claude', providerLabel: 'Claude', kind: 'edit', detail: 'b.ts', at: 0 },
  ];

  it('显示完整时间线，不止最近 6 条（这正是与 ToolTrace 的区别）', () => {
    const many: ToolProgressItem[] = Array.from({ length: 20 }, (_, i) => ({
      ...items[0],
      detail: `f${i}.ts`,
    }));
    const html = renderToStaticMarkup(
      <ExecuteWorkbench progress={{ claude: many }} todos={{}} running />,
    );
    expect(html).toContain('共 20 次调用');
    expect(html).toContain('f0.ts'); // 最早那条仍在
    expect(html).toContain('f19.ts');
  });

  it('最新的排在最前：不必滚到底才知道它在干什么', () => {
    const html = renderToStaticMarkup(
      <ExecuteWorkbench progress={{ claude: items }} todos={{}} running />,
    );
    expect(html.indexOf('b.ts')).toBeLessThan(html.indexOf('a.ts'));
  });

  it('带待办与轮次；结束后不再显示「进行中」', () => {
    const html = renderToStaticMarkup(
      <ExecuteWorkbench
        progress={{ claude: items }}
        todos={{ claude: [{ content: '改实现', status: 'in_progress' }] }}
        running={false}
        roundLabel="第 3 步 · 已结束"
      />,
    );
    expect(html).toContain('待办 0/1');
    expect(html).toContain('第 3 步 · 已结束');
    expect(html).not.toContain('进行中');
  });

  it('什么都没发生时不占空间', () => {
    expect(renderToStaticMarkup(<ExecuteWorkbench progress={{}} todos={{}} running />)).toBe('');
  });

  it('栏头显示活体计数（步数 / 文件 / 命令），收起时也能看出这轮干了多少', () => {
    const mixed: ToolProgressItem[] = [
      { ...items[0], kind: 'edit', detail: 'a.ts', round: 1 },
      { ...items[0], kind: 'edit', detail: 'b.ts', round: 1 },
      { ...items[0], kind: 'run', detail: 'pnpm test', round: 1 },
    ];
    const html = renderToStaticMarkup(
      <ExecuteWorkbench progress={{ claude: mixed }} todos={{}} running roundLabel="第 2 步 · 执行" />,
    );
    expect(html).toContain('3 步');
    expect(html).toContain('2 文件');
    expect(html).toContain('1 命令');
  });

  it('跨轮分段：两轮都留在工作台里，各自的步骤不混在一起', () => {
    const twoRounds: ToolProgressItem[] = [
      { ...items[0], detail: 'one.ts', round: 1 },
      { ...items[1], detail: 'two.ts', round: 2 },
    ];
    const html = renderToStaticMarkup(
      <ExecuteWorkbench progress={{ claude: twoRounds }} todos={{}} running={false} />,
    );
    expect(html).toContain('第 1 轮');
    expect(html).toContain('第 2 轮');
    expect(html).toContain('one.ts');
    expect(html).toContain('two.ts');
  });

  it('只有一轮时不画轮次头：同一信息不出现两次', () => {
    const oneRound: ToolProgressItem[] = [{ ...items[0], detail: 'only.ts', round: 1 }];
    const html = renderToStaticMarkup(<ExecuteWorkbench progress={{ claude: oneRound }} todos={{}} running />);
    expect(html).not.toContain('第 1 轮');
    expect(html).toContain('only.ts');
  });
});

describe('StepRow 渲染', () => {
  const editItem: ToolProgressItem = {
    agentKey: 'claude',
    name: 'Claude',
    provider: 'claude',
    providerLabel: 'Claude',
    kind: 'edit',
    detail: 'src/App.tsx',
    at: 0,
    status: 'ok',
    addedLines: 3,
    removedLines: 2,
    diffExcerpt: 'old line\n␞\nnew line',
  };

  it('收起态显示状态、类别、目标与本次编辑增删', () => {
    const html = renderToStaticMarkup(
      <ol>
        <StepRow item={editItem} />
      </ol>,
    );
    expect(html).toContain('data-testid="step-row"');
    expect(html).toContain('改');
    expect(html).toContain('src/App.tsx');
    expect(html).toContain('+3 −2');
    // 收起时不在列表里铺 diff 正文（几百步时那会把工作台撑爆）
    expect(html).not.toContain('data-testid="step-diff"');
  });

  it('没结果的步骤不画状态绿点（unknown 是灰点）', () => {
    const html = renderToStaticMarkup(
      <ol>
        <StepRow item={{ ...editItem, status: undefined }} />
      </ol>,
    );
    expect(html).toContain('bg-zh-ink-3');
    expect(html).not.toContain('bg-success-600');
  });
});
