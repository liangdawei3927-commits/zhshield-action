/**
 * 参谋的「项目态势卡」（26 号稿 §三 S1）。
 *
 * ## 为什么参谋需要它
 *
 * 2026-12-06 用户质询：「我说添加个功能，他都不知道是什么项目」。根因不是
 * 模型不聪明，而是参谋会话 `projectId` 恒为 null、`workDir` 指向档案目录，
 * 它的世界里根本没有项目——连问题的主语都定位不了。
 *
 * 16 号稿 §7.2 早就给了正确答案：走**只读**句柄取上下文、不复制进档案。
 * 本模块就是那条通道的 S1 实现：把本机库里已经存在的项目诊断**摘要**
 * 拼成一张卡，每轮注入给参谋本人。它读到的是结论，不是源码。
 *
 * ## 隐私白名单（硬条款，26 号稿 §三）
 *
 * 参谋 provider 固定，注入即发给第三方模型。允许发送的只有：项目名、评分
 * 与趋势、扫描结论一句话、技术债类别/状态、最近一轮讨论结论。**禁止**发送：
 * 源码、完整文件路径、附件、聊天原文。新增字段前先回到文档改白名单。
 *
 * ## 为什么失败一律静默
 *
 * 与 `readStaffMemory` 同一条纪律：态势是附加价值，不是讨论的前提。
 * 任一数据源读失败只让对应行降级成「无数据」，绝不打断整轮对话。
 * 「无数据」必须显式写出来而不是省略——省略会让模型以为「项目很干净」，
 * 而实际上是我们没读到（21 号稿缺口 2a 的同型失效）。
 */
import type {
  ChatRoundSignal,
  ChatSessionRow,
  DebtActionRow,
  ProjectRow,
  ScoreRow,
  ScanningResultRow,
} from '@zh/db';
import {
  getDebtActionsByProject,
  getLatestDebtSnapshot,
  getLatestScore,
  listChatRoundSummaries,
  listChatSessions,
  listProjects,
  listScanResults,
  parseRoundTodos,
} from '@zh/db';

type Db = NonNullable<Parameters<typeof listProjects>[0]>;

/** 态势卡正文的字数上限：超出只截断，不删行（"缺"与"没读到"是两回事） */
const CARD_MAX_CHARS = 800;
/** 单行摘要的字符上限：扫描 summary / 轮次结论都可能很长 */
const LINE_MAX_CHARS = 80;

export interface SituationScore {
  overall: number;
  grade: string;
  trend: ScoreRow['trend'];
  at: string;
}

export interface SituationScan {
  source: string;
  passed: boolean;
  summary: string;
  at: string;
}

export interface SituationDebt {
  /** 最新债务指数；没有快照时为 null */
  index: number | null;
  /** 在办 / 已排期的动作数 */
  active: number;
  /** 最近一条在办动作的一句话 */
  latest: string | null;
}

export interface SituationRound {
  mode: string;
  note: string;
  at: string;
}

/** 跨会话结论的一条（S2 记忆线）：来自任一项目群的最近轮次 */
export interface SituationRecall {
  at: string;
  mode: string;
  note: string;
  /** 未完成的待办数；0 = 没有遗留 */
  pending: number;
}

/** 一张态势卡；`undefined` 表示本机没有任何项目，参谋不该编一个出来 */
export interface StaffSituation {
  projectName: string;
  score?: SituationScore;
  scan?: SituationScan;
  debt?: SituationDebt;
  lastRound?: SituationRound;
  /** 跨会话最近结论（S2 记忆线）；空数组 = 还没有任何群聊跑完过一轮 */
  recall?: SituationRecall[];
}

/** 把一次查询收进结果；失败返回 fallback，不抛 */
function safe<T>(fn: () => T | undefined, fallback?: T): T | undefined {
  try {
    return fn() ?? fallback;
  } catch {
    return fallback;
  }
}

function clip(text: string): string {
  const flat = scrubPaths(text.replace(/\s+/g, ' ').trim());
  return flat.length > LINE_MAX_CHARS ? `${flat.slice(0, LINE_MAX_CHARS)}…` : flat;
}

/**
 * 绝对路径脱敏（26 号稿 §三 隐私硬条款：禁止发送完整文件路径）。
 *
 * 摘要字段由扫描器 / 群聊生成，任何一个都可能夹带 `src/pages/home.tsx`
 * 的完整绝对路径（例如 eslint 报错摘要带行号定位）。卡是发给第三方模型的，
 * 路径本身就是项目结构指纹——这里统一压成末段文件名。
 *
 * 为什么放在 `clip` 里：三条自由文本（扫描摘要、轮次备注、债务模块）
 * 全部经过 `clip`，单点脱敏不会漏掉将来新增的字段；纯函数、无 IO。
 */
function scrubPaths(text: string): string {
  return text
    // POSIX 绝对路径（至少两段）：/Users/a/proj/src/x.ts → x.ts。
    // 负向后行排除「前面仍是路径字符」与「第二个斜杠」：前者避免把相对路径
    // 的中段当成绝对路径，后者避免把 https:// 的 URL 拆成 https:/b。
    .replace(/(?<![\w.@+/-])(?:\/[\w.@+-]+){2,}\/?/g, tailOfPath)
    // Windows 绝对路径：C:\proj\src\x.ts → x.ts
    .replace(/[A-Za-z]:\\[^\s，。；：、）)]*/g, tailOfPath);
}

function tailOfPath(token: string): string {
  const parts = token.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** 评分行：分 + 等级 + 趋势 + 日期（不写 project_id，那是绝对路径） */
function scoreOf(db: Db, projectId: string): SituationScore | undefined {
  const row = safe(() => getLatestScore(db, projectId)) as ScoreRow | undefined;
  if (!row) return undefined;
  return {
    overall: row.overall,
    grade: row.grade,
    trend: row.trend,
    at: row.created_at.slice(0, 10),
  };
}

/** 最近一次扫描结论：优先取最近一条**未通过**的（那才是风险）；全通过时取最近一条 */
function scanOf(db: Db, projectId: string): SituationScan | undefined {
  const rows = safe(() => listScanResults(db, projectId), []) as ScanningResultRow[];
  if (rows.length === 0) return undefined;
  // `listScanResults` 按 created_at 倒序：首条即最近
  const row = rows.find((r) => r.passed === 0) ?? rows[0];
  if (!row) return undefined;
  return {
    source: row.source,
    passed: row.passed === 1,
    summary: clip(row.summary),
    at: row.created_at.slice(0, 10),
  };
}

/** 技术债：指数 + 在办数量 + 最近一条在办动作 */
function debtOf(db: Db, projectId: string): SituationDebt | undefined {
  const snapshot = safe(() => getLatestDebtSnapshot(db, projectId));
  const actions = safe(() => getDebtActionsByProject(db, projectId), []) as DebtActionRow[];
  const active = actions.filter(
    (a) => a.status === 'in-progress' || a.status === 'planned' || a.status === 'pending',
  );
  if (!snapshot && actions.length === 0) return undefined;
  const latest = active[0];
  return {
    index: snapshot?.debt_index ?? null,
    active: active.length,
    latest: latest ? clip(`${latest.module}·${latest.category}（${latest.status}）`) : null,
  };
}

/** 一轮摘要翻成一句话：结论备注优先，否则按信号给固定说法 */
function noteOfRound(signal: ChatRoundSignal | null, note: string | null): string {
  if (note && note.trim() !== '') return clip(note);
  switch (signal) {
    case 'task_done':
      return '上一轮任务已收尾';
    case 'task_continue':
      return '上一轮任务未完成，留了下一步';
    case 'verdict_pass':
      return '上一轮验收通过';
    case 'verdict_fail':
      return '上一轮验收未通过';
    default:
      return '上一轮没有留下结论';
  }
}

/**
 * 该项目最近一轮讨论的结论。
 *
 * 只取**项目群**的会话（`listChatSessions(projectId)` 按 project_id 过滤，
 * 参谋群 project_id 恒为 null，天然不会串进来）。
 */
function lastRoundOf(db: Db, projectPath: string): SituationRound | undefined {
  const session = safe(() => listChatSessions(db, projectPath)[0]);
  if (!session) return undefined;
  const summary = safe(() => listChatRoundSummaries(db, session.id, 1)[0]);
  if (!summary) return undefined;
  return {
    mode: summary.mode,
    note: noteOfRound(summary.signal, summary.signal_note),
    at: summary.started_at.slice(0, 10),
  };
}

/**
 * 跨会话最近结论（S2 记忆线）。
 *
 * ## 为什么读 `chat_round_summary` 而不新建表
 *
 * 每轮跑完都有一张摘要卡（迁移 027）：结论信号、一句话备注、待办快照
 * 全在里面。记忆接力要的正是这三样，再建一张「记忆表」等于双写两处，
 * 迟早不一致（26 号稿 §四 S2：跨项目群只读）。
 *
 * ## 为什么只扫最近几个会话
 *
 * `listChatRoundSummaries` 按会话查，不带项目过滤。全量扫所有会话在长
 * 使用史下会变慢，而参谋要的是「最近发生的事」——两三个最近的会话、
 * 每个最多 3 轮，足够回答「上次说到哪」。没跑完的轮（`ended_at` 为 NULL）
 * 不算：那是崩溃残留，不是结论。
 */
function recallOf(db: Db): SituationRecall[] {
  const sessions = safe(() => listChatSessions(db), []) as ChatSessionRow[];
  const out: SituationRecall[] = [];
  for (const session of sessions.slice(0, 3)) {
    const summaries = safe(() => listChatRoundSummaries(db, session.id, 3), []) ?? [];
    for (const summary of summaries) {
      if (summary.ended_at === null) continue;
      const todos = parseRoundTodos(summary.todos);
      const pending = todos.filter((t) => t.status !== 'completed').length;
      // 有结论信号或留了未决项才算「值得记住的事」；两者皆无的轮次不值得占预算
      if (summary.signal === null && pending === 0) continue;
      out.push({
        at: summary.started_at.slice(0, 10),
        mode: summary.mode,
        note: noteOfRound(summary.signal, summary.signal_note),
        pending,
      });
      if (out.length >= 3) return out;
    }
  }
  return out;
}

/**
 * 选「当前项目」并采集态势。
 *
 * 取 `listProjects` 首行（按 updated_at 倒序 = 最近活跃）。用户本轮提到
 * 某个项目名时优先匹配它（26 号稿 §四 S1 第 1 条）——机器上登记多份项目
 * 时，只认「最近活跃」会出现「他说的是 A，卡里是 B」的错位。
 *
 * 匹配规则刻意保守：**完整包含**才认（大小写不敏感），不做模糊。项目名
 * 通常 2–4 个汉字/词，包含匹配已足够；模糊匹配会在「他说『网关』，
 * 机器上有『网关』与『网关服务』」时随机选一个，比不匹配更糟。
 * 没有匹配或没登记项目时返回 `undefined`——参谋没有项目可谈时，不该
 * 凭空造一张卡。
 */
export function collectSituation(db: Db, query?: string): StaffSituation | undefined {
  const projects = safe(() => listProjects(db), []) as ProjectRow[];
  if (projects.length === 0) return undefined;
  const named = query ? matchProjectByName(projects, query) : undefined;
  const project = named ?? projects[0];
  if (!project) return undefined;

  // project_id 口径：评分/扫描/债务与群聊会话都锚定绝对路径（见
  // `normalizeScoreProjectId` 与 `chat-session-ipc.ts` 的 createSession）
  const projectId = project.path;
  return {
    projectName: project.name,
    score: scoreOf(db, projectId),
    scan: scanOf(db, projectId),
    debt: debtOf(db, projectId),
    lastRound: lastRoundOf(db, projectId),
    recall: recallOf(db),
  };
}

/**
 * 本轮发言里完整出现的项目名（大小写不敏感）；多个命中取最长的那个——
 * 「网关服务」命中时不应退回到「网关」。
 */
function matchProjectByName(projects: readonly ProjectRow[], query: string): ProjectRow | undefined {
  const flat = query.toLowerCase();
  let best: ProjectRow | undefined;
  for (const p of projects) {
    const name = p.name.trim().toLowerCase();
    if (name === '' || !flat.includes(name)) continue;
    if (!best || name.length > best.name.trim().length) best = p;
  }
  return best;
}

/**
 * 卡片正文：**每一行都必须有内容**，缺数据时写「无数据」。
 *
 * 省略缺失行会制造一种危险的假象：模型看到只有评分没有扫描，会当成
 * 「扫描没问题」而不是「扫描没跑过」。写出来才能让它如实说没有。
 */
export function formatSituationCard(situation: StaffSituation): string {
  const lines = [`- 项目：${situation.projectName}`];

  const s = situation.score;
  lines.push(
    s
      ? `- 评分：${s.overall}（${s.grade}，趋势 ${s.trend}，${s.at}）`
      : '- 评分：无数据（这个项目还没跑过评分）',
  );

  const scan = situation.scan;
  lines.push(
    scan
      ? `- 扫描：${scan.passed ? '通过' : '未通过'}（${scan.source}，${scan.at}）${scan.summary}`
      : '- 扫描：无数据（这个项目还没跑过扫描）',
  );

  const debt = situation.debt;
  if (!debt) {
    lines.push('- 技术债：无数据（还没算过债务指数）');
  } else {
    const index = debt.index === null ? '无指数快照' : `指数 ${debt.index}`;
    const latest = debt.latest === null ? '' : `；最近：${debt.latest}`;
    lines.push(`- 技术债：${index}，在办 ${debt.active} 项${latest}`);
  }

  const round = situation.lastRound;
  lines.push(
    round
      ? `- 上轮讨论：${round.at}（${round.mode}）${round.note}`
      : '- 上轮讨论：无数据（这个项目还没有跑过群聊）',
  );

  // 记忆线（S2）：跨会话最近结论。只在确有内容时追加——它不是「缺数据」
  // 字段（没有结论 = 还没有群聊跑完过一轮），写「无数据」会让模型以为
  // 发生了读取失败；这一节的语义是「有就带上，没有就不占位」。
  const recall = situation.recall ?? [];
  if (recall.length > 0) {
    lines.push('- 最近结论（跨会话）：');
    for (const item of recall) {
      const pending = item.pending > 0 ? `（未决 ${item.pending} 项）` : '';
      lines.push(`  · ${item.at}（${item.mode}）${item.note}${pending}`);
    }
  }

  const text = lines.join('\n');
  // 截断只发生在异常长的一行上；保留行结构，让模型仍能按字段读
  return text.length > CARD_MAX_CHARS ? `${text.slice(0, CARD_MAX_CHARS)}\n（态势卡已截断）` : text;
}

/**
 * 本轮要注入的态势段；没有登记项目时返回空串。
 *
 * 空串是硬约束：`chat-core` 的 `situationPromptBlock` 在空串时不产生任何
 * 字符，存量专家与参谋的既有提示词逐字不变。
 */
export function buildSituationBlock(db: Db, query?: string): string {
  const situation = safe(() => collectSituation(db, query));
  if (!situation) return '';
  try {
    return formatSituationCard(situation);
  } catch {
    return '';
  }
}
