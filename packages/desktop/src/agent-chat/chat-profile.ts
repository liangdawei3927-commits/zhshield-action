/**
 * 参谋档案提案（PROFILE-PROPOSAL / RESULT）的纯逻辑。
 *
 * ## 为什么是“提案”，不是“写入指令”
 *
 * 参谋只能提出“这条判断值得记进档案”，落盘必须由用户点确认。这里只负责
 * 解析、校验、格式化；真正写文件在 `staff-profile-write.ts`，且只在 IPC
 * 确认之后调用。未确认的提案留在会话里（消息本身已落库），不碰档案。
 *
 * ## 为什么只认明确的一行
 *
 * 与 HANDOFF / TASK 同一条纪律：正文里引用“PROFILE-PROPOSAL 的格式是……”
 * 不算提案，只有行首的标记行才算；取最后一条，模型先复述旧格式再给结论时
 * 以最后的为准。
 *
 * ## 为什么格式多一个 tag
 *
 * 索引指针需要稳定 ID；C5 已把指针迁成 `日期-tag`。没有 tag 就只能拿整句
 * 判断做 ID，改一个字就换 ID，回填找不到原条目。故格式定为 6 段：
 * `日期 | 场景 | 判断 | 预测 | 依据 | tag`。
 */
import type { ChatMessage } from './chat-core';

/** 一条档案条目提案（已通过结构校验） */
export interface ProfileEntryProposal {
  kind: 'profile';
  /** 来源消息 id；确认时主进程按它重新读库、重新解析 */
  messageId: string;
  date: string;
  scene: string;
  judgment: string;
  prediction: string;
  evidence: string;
  tag: string;
  /** 稳定 ID：`<date>-<tag>`，与 index 指针一致 */
  entryId: string;
}

/** 一条结果回填提案 */
export interface ResultProposal {
  kind: 'result';
  messageId: string;
  /** 要回填的条目 ID（PROFILE-PROPOSAL 写入时生成的稳定 ID） */
  entryId: string;
  result: string;
  evidence: string;
}

export type ProfileProposal = ProfileEntryProposal | ResultProposal;

/**
 * 解析出来的提案（还没带 messageId）。
 *
 * 不能写成 `Omit<ProfileProposal, 'messageId'>`：`Omit` 作用在联合类型上会
 * 只剩公共字段（kind / evidence / entryId），date、tag、result 全被折叠掉。
 * 显式对两个分支分别 Omit，才能让调用方按 kind 收窄。
 */
export type ProfileSignal =
  Omit<ProfileEntryProposal, 'messageId'> | Omit<ResultProposal, 'messageId'>;

/** 解析结果：null = 没有标记行；ok:false = 有标记但结构不合法 */
export type ParseProfileResult =
  { ok: true; proposal: ProfileSignal } | { ok: false; error: string } | null;

/** 把解析结果绑到来源消息；按 kind 收窄，避免联合类型 spread 丢字段 */
export function withMessageId(signal: ProfileSignal, messageId: string): ProfileProposal {
  return signal.kind === 'profile' ? { ...signal, messageId } : { ...signal, messageId };
}

/** 字段上限：超过就不是一条档案，是一条正文 */
const MAX_FIELD = 800;
const MAX_RESULT = 400;
/** 稳定 tag：小写字母/数字/短横线，2–24 字，首尾不能是短横线 */
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,22}[a-z0-9]$/;
const ENTRY_ID_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9][a-z0-9-]{0,22}[a-z0-9]$/;
const MARKER_LINE = /^\s*(PROFILE-PROPOSAL|RESULT):\s*(.*)$/i;

function fieldOf(parts: readonly string[], index: number): string {
  return (parts[index] ?? '').trim();
}

function isCalendarDate(value: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function assertShort(label: string, value: string, max = MAX_FIELD): string | null {
  if (value === '') return `${label}不能为空`;
  if (value.length > max) return `${label}太长（上限 ${max} 字）`;
  return null;
}

function assertNoUnsafe(label: string, value: string): string | null {
  // 索引是一条单行 Markdown：反引号会截断 tag，箭头会让“→ judgment-log”断掉
  if (value.includes('`')) return `${label}里不能出现反引号`;
  if (value.includes('→')) return `${label}里不能出现箭头“→”`;
  return null;
}

function assertPrediction(value: string): string | null {
  if (value === '') return '预测不能为空';
  if (value.includes('待回填')) return '预测不能是“待回填”：事后补写等于编造';
  return null;
}

function parseProfileParts(rest: string, today: string): ParseProfileResult {
  const parts = rest.split('|').map((s) => s.trim());
  if (parts.length !== 6) {
    return {
      ok: false,
      error: 'PROFILE-PROPOSAL 需要 6 段：日期 | 场景 | 判断 | 预测 | 依据 | tag',
    };
  }
  const [date, scene, judgment, prediction, evidence, tag] = parts;
  if (!isCalendarDate(date)) return { ok: false, error: '日期必须是 YYYY-MM-DD 且真实存在' };
  if (date > today) return { ok: false, error: '日期不能是未来：这是“当时的判断”，不是计划' };

  for (const [label, value] of [
    ['场景', scene],
    ['判断', judgment],
    ['预测', prediction],
    ['依据', evidence],
  ] as const) {
    const error = assertShort(label, value);
    if (error) return { ok: false, error };
  }
  const predictionError = assertPrediction(prediction);
  if (predictionError) return { ok: false, error: predictionError };
  for (const [label, value] of [
    ['场景', scene],
    ['判断', judgment],
    ['依据', evidence],
  ] as const) {
    const error = assertNoUnsafe(label, value);
    if (error) return { ok: false, error };
  }
  if (!TAG_PATTERN.test(tag)) {
    return { ok: false, error: 'tag 必须是小写英文/数字/短横线，2–24 字，首尾不能是短横线' };
  }
  const entryId = `${date}-${tag}`;
  if (entryId.length > 32) return { ok: false, error: 'tag 太长，条目 ID 超过 32 字' };

  return {
    ok: true,
    proposal: {
      kind: 'profile',
      date,
      scene,
      judgment,
      prediction,
      evidence,
      tag,
      entryId,
    },
  };
}

function parseResultParts(rest: string): ParseProfileResult {
  const parts = rest.split('|').map((s) => s.trim());
  if (parts.length !== 3) {
    return { ok: false, error: 'RESULT 需要 3 段：条目 ID | 结果 | 证据' };
  }
  const [entryId, result, evidence] = parts;
  if (!ENTRY_ID_PATTERN.test(entryId)) {
    return { ok: false, error: '条目 ID 必须是 YYYY-MM-DD-tag 形式' };
  }
  if (result === '') return { ok: false, error: '结果不能为空' };
  if (result.includes('待回填')) return { ok: false, error: '结果不能是“待回填”' };
  if (result.length > MAX_RESULT) return { ok: false, error: `结果太长（上限 ${MAX_RESULT} 字）` };
  const error = assertShort('证据', evidence);
  if (error) return { ok: false, error };
  const unsafe = assertNoUnsafe('结果', result) ?? assertNoUnsafe('证据', evidence);
  if (unsafe) return { ok: false, error: unsafe };
  return { ok: true, proposal: { kind: 'result', entryId, result, evidence } };
}

/**
 * 解析最后一条档案标记；没有标记返回 null。
 *
 * `today` 可注入：未来日期校验不能让测试依赖真实时钟。
 */
export function parseProfileSignal(
  text: string,
  opts: { today?: string } = {},
): ParseProfileResult {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  let hit: { kind: 'profile' | 'result'; rest: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = MARKER_LINE.exec(line);
    if (!m) continue;
    hit = { kind: m[1].toUpperCase() === 'RESULT' ? 'result' : 'profile', rest: m[2] ?? '' };
  }
  if (hit === null) return null;
  return hit.kind === 'result' ? parseResultParts(hit.rest) : parseProfileParts(hit.rest, today);
}

/** 从一轮的落库发言里找最后一条合法提案；失败/非参谋发言跳过 */
export function profileProposalFromMessages(
  messages: readonly ChatMessage[],
  opts: { staffAgentKey: string; today?: string },
): ProfileProposal | null {
  let found: ProfileProposal | null = null;
  for (const message of messages) {
    if (message.failed || message.content.trim() === '') continue;
    if (message.agentKey !== opts.staffAgentKey) continue;
    const parsed = parseProfileSignal(message.content, { today: opts.today });
    if (!parsed || !parsed.ok) continue;
    found = withMessageId(parsed.proposal, message.id);
  }
  return found;
}

/** 档案条目的 Markdown（字段口径与现有 judgment-log 一致，新增 ID） */
export function formatProfileEntry(proposal: ProfileEntryProposal): string {
  return [
    `### ${proposal.date} · ${proposal.scene}`,
    '',
    `- 场景：${proposal.scene}`,
    `- 判断：${proposal.judgment}`,
    `- 依据：${proposal.evidence}`,
    `- 前提：待回填`,
    `- 预测：${proposal.prediction}`,
    `- 结果：待回填`,
    `- 标签：${proposal.tag}`,
    `- ID：${proposal.entryId}`,
    `- origin: user`,
  ].join('\n');
}

/** 索引行：与 C5 迁移后的 `日期-tag` 指针口径一致 */
export function formatIndexLine(proposal: ProfileEntryProposal): string {
  const monthDay = proposal.date.slice(5);
  return `- ${monthDay} \`${proposal.tag}\` ${proposal.judgment} → judgment-log#${proposal.entryId} 【亲口】`;
}

/** 条目 ID 是否已在日志里（写前查重，避免同日同 tag 覆盖） */
export function hasEntryId(log: string, entryId: string): boolean {
  return new RegExp(`^\\s*-\\s*ID：${escapeRegExp(entryId)}\\s*$`, 'm').test(log);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把索引行插到对应月份小节末尾。
 *
 * 没有该月份就新开一节；保留文件末尾换行。索引是给模型读的检索入口，
 * 插错月份不会报错，只会让“这个月发生了什么”变得不可读。
 */
export function insertIndexLine(index: string, date: string, line: string): string {
  const month = date.slice(0, 7);
  const lines = index.split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${month}`);
  if (start === -1) {
    const base = index.endsWith('\n') || index === '' ? index : `${index}\n`;
    return `${base}\n## ${month}\n\n${line}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('## ')) {
      end = i;
      break;
    }
  }
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1;
  lines.splice(insertAt, 0, line);
  return lines.join('\n');
}

export type ApplyResult = { ok: true; content: string } | { ok: false; error: string };

/**
 * 把 `- 结果：待回填` 改成实际结果，并在其后补证据。
 *
 * 只接受“待回填”的条目：已有结果的条目再回填一次，要么是重复点击，
 * 要么是想覆盖历史；两者都不该由一条模型提案悄悄做掉。
 */
export function applyResultToLog(log: string, proposal: ResultProposal): ApplyResult {
  const lines = log.split('\n');
  const idLine = lines.findIndex((line) => line.trim() === `- ID：${proposal.entryId}`);
  if (idLine === -1) return { ok: false, error: `条目 ${proposal.entryId} 不存在` };

  let start = idLine;
  while (start > 0 && !lines[start].startsWith('### ')) start -= 1;
  let end = idLine;
  while (end + 1 < lines.length && !lines[end + 1].startsWith('### ')) end += 1;

  const resultLine = lines.findIndex(
    (line, i) => i >= start && i <= end && line.startsWith('- 结果：'),
  );
  if (resultLine === -1) return { ok: false, error: '该条目没有“结果”字段' };
  const current = lines[resultLine].slice('- 结果：'.length).trim();
  if (!current.includes('待回填')) {
    return { ok: false, error: `条目 ${proposal.entryId} 已有结果，不能覆盖` };
  }
  lines[resultLine] = `- 结果：${proposal.result}`;

  const evidenceLine = lines.findIndex(
    (line, i) => i >= start && i <= end && line.startsWith('- 证据：'),
  );
  if (evidenceLine === -1) {
    lines.splice(resultLine + 1, 0, `- 证据：${proposal.evidence}`);
  } else {
    lines[evidenceLine] = `- 证据：${proposal.evidence}`;
  }
  return { ok: true, content: lines.join('\n') };
}

/**
 * 追加到参谋 system prompt 的提案与冷启动指令。
 *
 * ## 为什么不改 V4 提示词锚点
 *
 * V4 是存量机器上逐字比对的升级锚点；改它要么让老机器升不上来，要么得再
 * 维护一份 V5 和迁移测试。这段指令是“每轮随档案状态变化”的运行参数，
 * 放在发送路径追加，既不进数据库快照，也不覆盖用户自己改过的人格。
 *
 * ## 为什么冷启动要问四个具体问题
 *
 * “介绍一下你自己”只会得到身份与偏好宣言，拿不到可回填的判断。问取舍、
 * 问否掉了什么、问当时赌什么，才能写出带预测的条目。四个问题一次问一个，
 * 用户跳过就不追。
 */
export function profilePromptBlock(opts: { emptyArchive: boolean; today?: string }): string {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const coldStart = opts.emptyArchive
    ? [
        '',
        '## 冷启动（档案为空）',
        '这是第一次见面，档案里还没有他的判断。不要假装知道他的偏好，也不要凭空生成身份。',
        '先一次问一个问题，至少问完前三个；第四个可选。',
        '1. 最近一次让你犹豫的取舍是什么？',
        '2. 当时否掉了什么？',
        '3. 你当时赌的是什么？',
        '4. 如果重来，你会怎么判断？',
        '他每回答一个，就按下面的格式提一条；预测要写具体、可验证的结果。',
        '他不想聊就跳过，不要追着问。',
      ].join('\n')
    : '';

  return [
    '## 档案提案（只能提案，不能直接改档案）',
    `今天是 ${today}。当用户亲口讲清一个取舍或判断，且值得长期记住，在回复最后单独一行写：`,
    'PROFILE-PROPOSAL: YYYY-MM-DD | 场景 | 判断 | 预测 | 依据 | tag',
    '- 日期用今天；预测必须是可验证的具体结果，不得写“待回填”。',
    '- tag 用 2–24 字英文小写/数字/短横线，例如 finish-first；同日同 tag 不能重复。',
    '- 用户没有亲口说过的偏好、身份或经历，不得凭空生成；依据不足就不提案。',
    '- 一行只提一条；没有值得记的就完全不写。',
    '当用户告诉你某条判断的实际结果，在回复最后单独一行写：',
    'RESULT: 条目ID | 结果 | 证据',
    '条目 ID 是之前提案写入后显示的 `YYYY-MM-DD-tag`。',
    '提案只有用户点确认后才会写入档案；未确认不落盘。',
    coldStart,
  ].join('\n');
}
