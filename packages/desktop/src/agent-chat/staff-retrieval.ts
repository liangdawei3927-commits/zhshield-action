/**
 * 参谋档案的正文检索（A1 / 16 号稿 §7.1）。
 *
 * ## 为什么需要它
 *
 * 2026-12-04 的实现只把 `index.md`（14 条标题）注入上下文，正文从未进入。
 * 模型能看到“有一条关于门禁的判断”，却看不到那条判断的场景、依据和结果，
 * 于是要么答得笼统，要么把索引标题当成全文。
 *
 * ## 为什么不是向量库
 *
 * 16 号稿 §7.1 定死了 M1–M3 的检索方式：**日期 → 标签 → grep**，本机 8GB
 * 不引入 embedding。这里的排序也按同一顺序：冲突项 > 同场景 > 同标签 > 时间近。
 * 纯函数、无 IO，才能把“为什么选了这 5 条而不是那 5 条”钉在测试里。
 *
 * ## 预算
 *
 * 单轮最多 `maxEntries` 条、`maxTokens` token。token 是估算：CJK 按 1 字
 * 1 token，其余按 4 字符 1 token。宁可少给一条，也不把上下文撑爆。
 */

/** 索引行解析出来的一条指针 */
export interface StaffIndexEntry {
  entryId: string;
  date: string;
  tag: string;
  summary: string;
  origin: 'user' | 'retro' | 'unknown';
  indexLine: string;
  /**
   * 索引行带 `⚠`（未回填/未验证）。
   *
   * `index.md` 头部自带这条约定：「⚠ 标记 = 未回填或未验证，不得作为矛盾
   * 提示引文」。所以带标记的条目**照常注入正文**（档案仍要能被读到），
   * 但不进 `conflicts`。此前检索层不看这个标记，把一条「结果：未实现」
   * 的历史记录当成活跃矛盾弹给用户（2026-12-06 实测）。
   */
  unverified: boolean;
}

/** `judgment-log.md` 里的一条正文 */
export interface StaffLogEntry {
  entryId: string;
  date: string;
  title: string;
  tag: string;
  origin: string;
  supersededBy: string;
  fields: Record<string, string>;
  text: string;
}

export interface StaffRetrievalOptions {
  query: string;
  maxEntries: number;
  maxTokens: number;
}

export interface StaffRetrievalResult {
  /** 选中的索引条目（按排序后的顺序） */
  entries: StaffIndexEntry[];
  /**
   * 已注入条目里带「改判 / 矛盾」标记的那部分（26 号稿 S3 谏言）。
   *
   * 只算**已注入**的：模型看不到的条目谈不上提示；也不能把预算外的
   * 冲突条目标出来让参谋指着它说话——那是让它引用不存在的依据。
   *
   * 带 `⚠` 的条目**不在此列**：`index.md` 头部自己定的规矩是「⚠ = 未回填
   * 或未验证，不得作为矛盾提示引文」。正文照常注入（参谋仍看得到这条记录），
   * 只是不触发「档案里有一条改判」的主动提示——一条写着「未实现」的历史
   * 记录不是活跃矛盾，弹出来只会误导（2026-12-06 实测现场）。
   */
  conflicts: StaffIndexEntry[];
  /** 直接拼进 `memoryBlock` 的正文段；没有命中时为空串 */
  body: string;
  /** 估算 token 数（只算正文，不含索引） */
  tokens: number;
  /** 有索引指针、但被条数/预算挡掉的条数 */
  skipped: number;
}

const INDEX_LINE =
  /^-\s+(\d{2}-\d{2})\s+`([^`]+)`\s+(.*?)\s*→\s*judgment-log#([A-Za-z0-9-]+)\s*(【亲口】|【回溯】)?\s*$/;
const ENTRY_DATE = /^(\d{4}-\d{2}-\d{2})-(\S+)$/;
const CJK = /[㐀-鿿豈-﫿]/g;

const DEFAULT_MAX_ENTRIES = 5;
const DEFAULT_MAX_TOKENS = 1200;
export const MIN_MAX_ENTRIES = 1;
export const MAX_MAX_ENTRIES = 20;
export const MIN_MAX_TOKENS = 100;
export const MAX_MAX_TOKENS = 4000;

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

/** token 估算：CJK 1 字 1 token，其余 4 字符 1 token */
export function estimateTokens(text: string): number {
  const cjk = (text.match(CJK) ?? []).length;
  const rest = text.replace(CJK, '').replace(/\s+/g, ' ').trim().length;
  return Math.max(1, cjk + Math.ceil(rest / 4));
}

/** 连接词/代词类二元组：几乎每条都能命中，留着只会把无关条目拉进候选 */
const STOP_TERMS = new Set([
  '还是',
  '就是',
  '这个',
  '那个',
  '什么',
  '怎么',
  '如果',
  '但是',
  '因为',
  '所以',
  '现在',
  '然后',
  '以及',
  '我们',
  '你们',
  '他们',
  '一个',
  '做一',
  '是只',
  '该常',
  '行还',
  '的还',
  '是先',
]);

/** 查询词：ASCII 词 + 中文二元组；中文没有空格，二元组是最稳的近似 */
export function queryTerms(query: string): string[] {
  const lower = query.toLowerCase();
  const ascii = lower.match(/[a-z0-9][a-z0-9-]{1,}/g) ?? [];
  const runs = lower.match(/[㐀-鿿]+/g) ?? [];
  const bigrams = runs.flatMap((run) => {
    if (run.length <= 2) return [run];
    return Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2));
  });
  return unique([...ascii, ...bigrams]).filter(
    (term) => term.length >= 2 && !STOP_TERMS.has(term),
  );
}

/**
 * 解析 `index.md` 的指针行。
 *
 * 兼容文件中已有的两种形态：`## 2026-11` 月份小节 + `- 11-09 ...` 指针；
 * 日期优先从 `judgment-log#YYYY-MM-DD-tag` 取，拿不到时才用小节年份补。
 */
export function parseIndexEntries(index: string): StaffIndexEntry[] {
  const entries: StaffIndexEntry[] = [];
  let sectionYear = String(new Date().getFullYear());

  for (const line of index.split('\n')) {
    const section = line.match(/^##\s+(\d{4})-(\d{2})\s*$/);
    if (section) {
      sectionYear = section[1];
      continue;
    }

    const match = line.trim().match(INDEX_LINE);
    if (!match) continue;

    const [, monthDay, tag, rawSummary, entryId, marker] = match;
    const full = entryId.match(ENTRY_DATE);
    const date = full ? full[1] : `${sectionYear}-${monthDay}`;
    // `⚠` 认整行而不是只看 summary：标记出现在「→ judgment-log#…」之前
    // 的任何位置都算（现有档案里写法是「不做七家常驻 ⚠ 未实现」，
    // 但也见过挂在来源标记旁边的写法）
    const unverified = line.includes('⚠');
    entries.push({
      entryId,
      date,
      tag,
      // summary 去掉标记词本身，界面上「有一条相关记录 ⚠ 未实现」读起来
      // 像在播报故障；「未验证」这层含义由 unverified 字段承载，不靠文案
      summary: rawSummary.replace(/\s*⚠[^→]*$/, '').trim(),
      origin:
        marker === '【亲口】' ? 'user' : marker === '【回溯】' ? 'retro' : 'unknown',
      indexLine: line.trim(),
      unverified,
    });
  }

  return entries;
}

/**
 * 解析 `judgment-log.md` 的正文条目。
 *
 * 现有档案的条目标题是 `### 日期 · 标题`，字段是 `- 键：值`；新写入的条目
 * 还多一行 `- ID：日期-tag`。ID 优先取显式行，没有时按 `日期-标签` 推。
 */
export function parseLogEntries(log: string): StaffLogEntry[] {
  const entries: StaffLogEntry[] = [];

  for (const block of log.split(/\n(?=###\s)/)) {
    const heading = block.match(/^###\s+(.+)$/m);
    if (!heading) continue;

    const date = heading[1].match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '';
    const title = heading[1].replace(/\d{4}-\d{2}-\d{2}\s*·?\s*/, '').trim();

    const fields: Record<string, string> = {};
    for (const line of block.split('\n').slice(1)) {
      const field = line.match(/^-\s*([^：:]+)[：:]\s*(.*)$/);
      if (field) fields[field[1].trim()] = field[2].trim();
    }

    const tag = fields['标签']?.trim() ?? '';
    const entryId = fields['ID']?.trim() || (tag ? `${date}-${tag}` : '');
    if (!date || !entryId) continue;

    entries.push({
      entryId,
      date,
      title: title || fields['场景'] || entryId,
      tag,
      origin: fields['origin']?.trim() ?? '',
      supersededBy: fields['superseded-by']?.trim() ?? '',
      fields,
      text: block.trim(),
    });
  }

  return entries;
}

function isConflict(entry: StaffLogEntry): boolean {
  if (entry.supersededBy !== '') return true;
  const result = entry.fields['结果'] ?? '';
  return /推翻|改判|取代|反悔|冲突/.test(result);
}

interface Candidate {
  index: StaffIndexEntry;
  log: StaffLogEntry;
  conflict: boolean;
  scenario: number;
  tag: boolean;
}

function hitWeight(entry: StaffLogEntry, term: string): number {
  if ((entry.fields['场景'] ?? '').includes(term)) return 3;
  if (entry.title.includes(term)) return 2;
  if ((entry.fields['判断'] ?? '').includes(term)) return 1;
  return 0;
}

function scenarioHits(entry: StaffLogEntry, terms: readonly string[]): number {
  return terms.reduce((score, term) => score + hitWeight(entry, term), 0);
}

function tagHit(entry: StaffLogEntry, query: string, terms: readonly string[]): boolean {
  const tag = entry.tag.toLowerCase();
  if (tag === '') return false;
  return query.toLowerCase().includes(tag) || terms.some((term) => tag.includes(term));
}

function sourceMarker(origin: string): string {
  if (origin === 'user') return '【亲口】';
  if (origin === 'retro') return '【回溯】';
  return '';
}

function formatBodyEntry(entry: StaffLogEntry): string {
  const marker = sourceMarker(entry.origin);
  return `${marker === '' ? '' : `${marker}\n`}${entry.text}`;
}

function buildCandidates(
  index: string,
  log: string,
  query: string,
  terms: readonly string[],
): Candidate[] {
  const byId = new Map(parseLogEntries(log).map((entry) => [entry.entryId, entry]));
  return parseIndexEntries(index)
    .map((entry) => ({ index: entry, log: byId.get(entry.entryId) }))
    .filter(
      (pair): pair is { index: StaffIndexEntry; log: StaffLogEntry } => pair.log !== undefined,
    )
    .map((pair) => ({
      ...pair,
      conflict: isConflict(pair.log),
      scenario: scenarioHits(pair.log, terms),
      tag: tagHit(pair.log, query, terms),
    }));
}

/**
 * 先按当前问题挡掉完全不相关的条目：否则每轮都会塞进一条旧矛盾（例如
 * 用户问门禁，却把「合规基线改归安全中心」的历史改判顶到最前），预算被
 * 无关内容吃掉。冲突优先级只在「有相关候选」时生效。
 */
function rankCandidates(candidates: Candidate[]): Candidate[] {
  const relevant = candidates.filter((candidate) => candidate.scenario > 0 || candidate.tag);
  const ranked = relevant.length > 0 ? relevant : candidates;
  ranked.sort((a, b) => {
    // 场景命中优先：词法检索里“冲突”只是标记，不是语义判断。仅因“还是”
    // 命中的旧改判不能压过高相关的判断；只有相关度相同时才让冲突先出。
    if (a.scenario !== b.scenario) return b.scenario - a.scenario;
    if (relevant.length > 0 && a.conflict !== b.conflict) return a.conflict ? -1 : 1;
    if (a.tag !== b.tag) return a.tag ? -1 : 1;
    return b.index.date.localeCompare(a.index.date);
  });
  return ranked;
}

interface FittedBody {
  selected: StaffIndexEntry[];
  /** 与 selected 对齐：这一条是否带改判 / 矛盾标记 */
  conflictFlags: boolean[];
  bodyParts: string[];
  tokens: number;
  skipped: number;
}

function fitBudget(
  ranked: readonly Candidate[],
  maxEntries: number,
  maxTokens: number,
): FittedBody {
  const fitted: FittedBody = {
    selected: [],
    conflictFlags: [],
    bodyParts: [],
    tokens: 0,
    skipped: 0,
  };
  for (const candidate of ranked) {
    if (fitted.selected.length >= maxEntries) {
      fitted.skipped += 1;
      continue;
    }
    const text = formatBodyEntry(candidate.log);
    const cost = estimateTokens(text);
    if (fitted.tokens + cost > maxTokens) {
      fitted.skipped += 1;
      continue;
    }
    fitted.selected.push(candidate.index);
    fitted.conflictFlags.push(candidate.conflict);
    fitted.bodyParts.push(text);
    fitted.tokens += cost;
  }
  return fitted;
}

function renderBody(bodyParts: readonly string[], skipped: number): string {
  const parts = [
    '## 本轮相关档案正文',
    '（按当前问题检索；优先级：冲突 > 同场景 > 同标签 > 时间近。这里只列相关条目，完整档案在 profile/judgment-log.md。）',
    '',
    bodyParts.join('\n\n'),
  ];
  if (skipped > 0) parts.push(`（另有 ${skipped} 条相关条目因条数或 token 预算未注入。）`);
  return parts.join('\n');
}

/**
 * 选正文。排序是字典序而非加权和：冲突项必须绝对优先，不能被“很多个同场景
 * 词”反超。权重只用于同一优先级内部的比较。
 */
export function selectStaffEntries(
  index: string,
  log: string,
  options: StaffRetrievalOptions,
): StaffRetrievalResult {
  const maxEntries = clampInt(
    options.maxEntries,
    DEFAULT_MAX_ENTRIES,
    MIN_MAX_ENTRIES,
    MAX_MAX_ENTRIES,
  );
  const maxTokens = clampInt(
    options.maxTokens,
    DEFAULT_MAX_TOKENS,
    MIN_MAX_TOKENS,
    MAX_MAX_TOKENS,
  );
  const query = options.query.trim();
  const terms = queryTerms(query);
  const fitted = fitBudget(rankCandidates(buildCandidates(index, log, query, terms)), maxEntries, maxTokens);
  // 带 ⚠ 的条目不进 conflicts（判定在 `unverified` 字段的文档里）；
  // 正文与 entries 照常保留——档案该读到的仍然读得到，只是不主动弹提示
  const conflicts = fitted.selected.filter(
    (entry, i) => fitted.conflictFlags[i] === true && !entry.unverified,
  );

  if (fitted.selected.length === 0) {
    return { entries: [], conflicts: [], body: '', tokens: 0, skipped: fitted.skipped };
  }
  return {
    entries: fitted.selected,
    conflicts,
    body: renderBody(fitted.bodyParts, fitted.skipped),
    tokens: fitted.tokens,
    skipped: fitted.skipped,
  };
}
