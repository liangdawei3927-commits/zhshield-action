import { describe, expect, it } from 'vitest';
import type { ToolProgressItem } from '../agent-chat/chat-contract';
import { prettyCommand, summarizeWork } from '../agent-chat/workbench-summary';

function step(partial: Partial<ToolProgressItem> & Pick<ToolProgressItem, 'kind' | 'detail'>): ToolProgressItem {
  return {
    agentKey: 'claude',
    name: 'Claude',
    provider: 'anthropic',
    providerLabel: 'Claude',
    ...partial,
  };
}

describe('prettyCommand', () => {
  it('剥掉 /bin/zsh -lc 包装与转义引号', () => {
    expect(prettyCommand('/bin/zsh -lc "cd /tmp && pnpm test"')).toBe('cd /tmp && pnpm test');
    expect(prettyCommand('/bin/bash -lc "echo \\"ok\\""')).toBe('echo "ok"');
  });

  it('已经是人话的命令原样返回，超长截断', () => {
    expect(prettyCommand('pnpm test')).toBe('pnpm test');
    expect(prettyCommand('x'.repeat(200))).toHaveLength(140);
  });
});

describe('summarizeWork', () => {
  it('按文件去重并累加改动行，命令只留最近三条摘要', () => {
    const summary = summarizeWork({
      claude: [
        step({ kind: 'edit', detail: 'src/a.ts', addedLines: 3, removedLines: 1 }),
        step({ kind: 'edit', detail: 'src/a.ts', addedLines: 2, removedLines: 4 }),
        step({ kind: 'edit', detail: 'src/b.ts', addedLines: 5 }),
        step({ kind: 'run', detail: '/bin/zsh -lc "pnpm test"' }),
        step({ kind: 'run', detail: 'pnpm lint' }),
        step({ kind: 'run', detail: 'pnpm build' }),
        step({ kind: 'run', detail: 'pnpm check' }),
      ],
    });

    expect(summary.steps).toBe(7);
    expect(summary.commands).toBe(4);
    expect(summary.files).toEqual([
      { path: 'src/a.ts', added: 5, removed: 5, agentName: 'Claude' },
      { path: 'src/b.ts', added: 5, removed: 0, agentName: 'Claude' },
    ]);
    expect(summary.commandSamples).toEqual(['pnpm lint', 'pnpm build', 'pnpm check']);
  });
});
