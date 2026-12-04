/**
 * 写档「事后范围核对」的回归（2026-11-25 晚）。
 *
 * 只测纯函数与告警文案：不真的起 git，也不碰用户项目。
 * 重点是别把「检测」写成「拦截」—— 文案里出现「已阻止」就是撒谎。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  auditWarning,
  findChangedPaths,
  outOfScopePaths,
  parsePorcelain,
  type FileStamp,
} from '../../electron/ipc/chat-write-audit';
import { applyChatEvent, type EventSink } from '../agent-chat/chat-events';
import type { ChatEventPayload } from '../agent-chat/chat-contract';

const stamp = (path: string, size = 10, mtimeMs = 100): FileStamp => ({ path, size, mtimeMs });

describe('parsePorcelain：git status 的三种行', () => {
  it('改 / 新增 / rename / 空行都能解析出路径', () => {
    const out = [
      ' M src/a.ts',
      '?? docs/new.md',
      'R  old.md -> docs/renamed.md',
      ' D src/removed.ts',
      '',
    ].join('\n');
    expect(parsePorcelain(out)).toEqual([
      'src/a.ts',
      'docs/new.md',
      'docs/renamed.md',
      'src/removed.ts',
    ]);
  });
});

describe('findChangedPaths：本来就脏的文件被再改一次也要算', () => {
  const before = [stamp('src/a.ts'), stamp('docs/readme.md')];

  it('新出现的、以及 size / mtime 变了的都算本轮改动', () => {
    const after = [
      stamp('src/a.ts'), // 指纹未变
      stamp('docs/readme.md', 12), // 本来就脏，本轮又被改
      stamp('src/new.ts'), // 新增
      stamp('tests/x.js', 10, 101), // 新增
    ];
    expect(findChangedPaths(before, after)).toEqual(['docs/readme.md', 'src/new.ts', 'tests/x.js']);
  });

  it('指纹没变的不算，避免把用户既有改动误报成 Agent 干的', () => {
    expect(findChangedPaths(before, [stamp('src/a.ts'), stamp('docs/readme.md')])).toEqual([]);
  });

  it('被删除的文件 stat 失败（-1）也会判为变化', () => {
    expect(findChangedPaths(before, [stamp('src/a.ts', -1, -1), stamp('docs/readme.md')])).toEqual([
      'src/a.ts',
    ]);
  });
});

describe('outOfScopePaths：档位范围真的参与判定', () => {
  const before = [stamp('docs/readme.md')];
  const after = [stamp('docs/readme.md', 12), stamp('src/a.ts'), stamp('pnpm-lock.yaml')];

  it('manual 档只在锁文件上越界', () => {
    expect(outOfScopePaths('manual', before, after)).toEqual(['pnpm-lock.yaml']);
  });

  it('auto 档项目内文件都放行', () => {
    expect(outOfScopePaths('auto', before, after)).toEqual([]);
  });

  it('plan 档什么都不放行（它本就不该动文件）', () => {
    expect(outOfScopePaths('plan', before, after)).toEqual([
      'docs/readme.md',
      'pnpm-lock.yaml',
      'src/a.ts',
    ]);
  });
});

describe('auditWarning：措辞是「检测到 / 请检查」，不是「已阻止」', () => {
  it('干净一轮返回 null，不打扰用户', () => {
    expect(auditWarning('manual', [])).toBeNull();
  });

  it('越界时带档位、文件名、可操作指引，并如实说明系统无法强制阻止', () => {
    const w = auditWarning('manual', ['src/a.ts', 'package.json']);
    expect(w).toContain('【手动模式】');
    expect(w).toContain('src/a.ts');
    expect(w).toContain('package.json');
    expect(w).toContain('检测到');
    expect(w).toContain('git diff');
    expect(w).toContain('系统无法强制阻止');
    expect(w).not.toContain('已阻止');
    expect(w).not.toContain('已拦截');
  });

  it('超过 5 个越界文件时折叠，不刷屏', () => {
    const many = Array.from({ length: 8 }, (_, i) => `src/f${i}.ts`);
    const w = auditWarning('manual', many);
    expect(w).toContain('等 8 个文件');
    expect(w).toContain('src/f0.ts');
    expect(w).not.toContain('src/f7.ts');
  });

  it('无法核对时明确给出原因，绝不静默跳过', () => {
    const w = auditWarning('auto', [], '当前目录不是可用的 Git 仓库');
    expect(w).toContain('【自动模式】');
    expect(w).toContain('无法自动核对');
    expect(w).toContain('git diff');
  });
});

describe('事件分发：核对告警要真的显示出来', () => {
  let sinkErrors: (string | null)[] = [];
  const sink = (): EventSink => ({
    setStreaming: vi.fn(),
    setThinking: vi.fn(),
    appendMessage: vi.fn(),
    addCost: vi.fn(),
    addTokens: vi.fn(),
    setRunning: vi.fn(),
    setError: vi.fn((v: string | null) => {
      sinkErrors.push(v);
    }),
    setWriteLedger: vi.fn(),
    setRoundInfo: vi.fn(),
    setToolProgress: vi.fn(),
    setTodos: vi.fn(),
    setHandoff: vi.fn(),
    setProfileProposal: vi.fn(),
    setAgentStatus: vi.fn(),
    reloadSessions: vi.fn(),
  });

  it('round-done 带 warning → setError；不带 warning → 不动错误态', () => {
    sinkErrors = [];
    const s = sink();
    const withWarning: ChatEventPayload = {
      type: 'round-done',
      totalCostUsd: 0,
      totalTokens: 0,
      warning: '检测到越界改动',
    };
    applyChatEvent(withWarning, s);
    expect(sinkErrors).toEqual(['检测到越界改动']);
    expect(s.reloadSessions).toHaveBeenCalledTimes(1);

    sinkErrors = [];
    applyChatEvent({ type: 'round-done', totalCostUsd: 0, totalTokens: 0 }, s);
    expect(sinkErrors).toEqual([]);
  });
});
