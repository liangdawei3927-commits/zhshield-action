/**
 * 工作台的人话摘要（2026-12-08 用户反馈）。
 *
 * 之前工作台把原始调用一条条铺开，屏幕上全是 `/bin/zsh -lc "..."`，
 * 用户的原话是「密密麻麻的也看不懂，不知道是啥」。这里把同一批事件
 * 收敛成三件事：改了哪些文件（±行）、跑了几条命令、最近在跑什么；
 * 原始步骤仍保留，但交给调用方折叠。
 */
import type { ToolProgressItem } from './chat-contract';

export interface WorkFileSummary {
  path: string;
  added: number;
  removed: number;
  agentName?: string;
}

export interface WorkSummary {
  steps: number;
  commands: number;
  agents: string[];
  files: WorkFileSummary[];
  /** 最近几条命令的人话形式，最多 3 条 */
  commandSamples: string[];
}

/** 把 `/bin/zsh -lc "cd ... && pnpm test"` 还原成 `cd ... && pnpm test` */
export function prettyCommand(detail: string): string {
  let s = detail.trim();
  const wrapped = /^\/(?:bin\/)?(?:zsh|bash|sh)\s+-lc\s+([\s\S]*)$/.exec(s);
  if (wrapped) {
    let body = wrapped[1]!.trim();
    if (
      (body.startsWith('"') && body.endsWith('"')) ||
      (body.startsWith("'") && body.endsWith("'"))
    ) {
      body = body.slice(1, -1);
    }
    s = body.replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return s.length > 140 ? `${s.slice(0, 139)}…` : s;
}

interface WorkAccumulator {
  steps: number;
  commands: number;
  agents: Set<string>;
  files: Map<string, WorkFileSummary>;
  samples: string[];
}

function addEdit(acc: WorkAccumulator, item: ToolProgressItem): void {
  if (!item.detail) return;
  const file = acc.files.get(item.detail) ?? {
    path: item.detail,
    added: 0,
    removed: 0,
    agentName: item.name,
  };
  file.added += item.addedLines ?? 0;
  file.removed += item.removedLines ?? 0;
  acc.files.set(item.detail, file);
}

function addItem(acc: WorkAccumulator, item: ToolProgressItem): void {
  acc.steps += 1;
  acc.agents.add(item.name);
  if (item.kind === 'run') {
    acc.commands += 1;
    const pretty = prettyCommand(item.detail);
    if (pretty) acc.samples.push(pretty);
  }
  if (item.kind === 'edit') addEdit(acc, item);
}

/** 从实时事件里汇总出「改了什么 / 跑了什么」，不依赖任何渲染层状态 */
export function summarizeWork(progress: Record<string, ToolProgressItem[]>): WorkSummary {
  const acc: WorkAccumulator = {
    steps: 0,
    commands: 0,
    agents: new Set(),
    files: new Map(),
    samples: [],
  };
  for (const list of Object.values(progress)) {
    for (const item of list) addItem(acc, item);
  }

  return {
    steps: acc.steps,
    commands: acc.commands,
    agents: [...acc.agents],
    files: [...acc.files.values()].sort(
      (a, b) => b.added + b.removed - (a.added + a.removed),
    ),
    commandSamples: acc.samples.slice(-3),
  };
}
