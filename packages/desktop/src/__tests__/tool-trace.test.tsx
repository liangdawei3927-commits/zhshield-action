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

  it('封顶 200 条：长时间任务不能让数组无限长', () => {
    const { sink: s, progress } = sink();
    for (let i = 0; i < 260; i += 1) applyChatEvent({ ...EVENT, detail: `f${i}.ts` }, s);
    expect(progress().claude.length).toBe(200);
    // 保留的是最近的：最早那条已被挤掉
    expect(progress().claude[199].detail).toBe('f259.ts');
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
});
