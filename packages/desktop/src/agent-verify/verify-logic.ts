/**
 * 「多 Agent 核实」的纯逻辑（无 React / IPC 依赖，可单测）。
 *
 * ## 这个功能替换掉的是什么
 *
 * 早先结果页旁有一枚「讨论」/「讨论整组」按钮，点进一个独立的圆桌页：
 * 三个写死的角色（架构师 / 评审员 / 实用主义者）在**那一页里**各说一轮，
 * 产出只存在于那个页面、没有群聊记录、不能 @ 指定 Agent、也不能续聊。
 * 它其实是群聊功能的一个残缺副本 —— 用户原话：「这个多 Agent 圆桌功能其实是有问题的」。
 *
 * 现在改成：把当前这一类问题带去 **Agent 群聊**，按分类建一个群、拉多家厂商，
 * 由它们交叉核实「这些结论是否属实」，并给出修复方案。
 * 于是核实过程就是一段普通群聊：可续问、可换人、可回头看。
 *
 * ## 为什么任务从「要不要改」变成「是否属实」
 *
 * 扫描器的结论本身不是可信判据（这与验收卡片同一条纪律）。用户要先知道
 * 「这条报错是真的吗、是不是误报」，才轮到「怎么修」。所以提示词里
 * 两个要求缺一不可：先判真伪，再给方案；且不许改文件。
 */
import { t } from '@zh/i18n';
import { renderIssueForPrompt, type AiFixIssue } from '../utils/copyToAi';
import { DEFAULT_GROUP_PROVIDERS, PROVIDER_CATALOG } from '../agent-chat/provider-catalog';
import { DEFAULT_PROVIDER_ORDER, normalizeProviderOrder } from '../agent-chat/provider-order';

/** 一次核实请求：某一类问题 + 它是哪一域、哪一类 */
export interface VerifyRequest {
  /** 要核实的问题：与「全部复制到AI」同一份映射产物，两边口径必须一致 */
  issues: AiFixIssue[];
  /** 分类标题，如「重复代码」（来自分类徽标） */
  title: string;
  /** 域展示名，如「代码重构」（来自 nav.* 导航文案） */
  domainLabel: string;
}

/**
 * 提示词里最多列出多少条问题。
 *
 * 分类可能有 200+ 条（实测「重复代码 213 处」）。全塞进去会超上下文，
 * 而且模型只会盯着前几条、对整体视而不见。取 25 条：足够让多家看出
 * 「这类问题长什么样」，又不至于让一次核实跑上几分钟。
 * 超出部分必须显式告知，否则模型会以为清单到此为止。
 */
const MAX_ISSUES_IN_PROMPT = 25;

/** 群名里的范围标签，如「重复代码 213 处」 */
export function verifyScopeLabel(req: VerifyRequest): string {
  return `${req.title} ${req.issues.length} 处`;
}

/**
 * 单条问题 → 分类标题。
 *
 * 用描述的前半句而不是 ruleId：`duplicated-code` 对用户是黑话，而
 * 「重复代码：两处实现几乎相同…」一眼就知道这个群要核实什么。
 * 截到 24 字是因为它要进群名 —— 群名在二级侧边栏只有一行，
 * 太长的名字会把域前缀挤掉，反而认不出是哪个域的问题。
 */
const TITLE_MAX_LENGTH = 24;

export function verifyTitleFor(issue: AiFixIssue): string {
  const first = issue.message.split(/[\n。；;]/)[0]?.trim() ?? '';
  const text = first !== '' ? first : issue.ruleId;
  return text.length > TITLE_MAX_LENGTH ? `${text.slice(0, TITLE_MAX_LENGTH)}…` : text;
}

/**
 * 群名：`代码重构 · 重复代码 核实`。
 *
 * 带上域名的理由：二级侧边栏是同项目所有群的平铺列表，只写「重复代码」
 * 会与性能域、安全域同名的分类混淆；只写域名又认不出是哪一类。
 *
 * 整句走一个带占位符的键而不是「域名 + 后缀」两段拼接：英语里名词顺序
 * 与中文不同，拼出来的会是「Refactor · Duplicate code Verify」这种半截话。
 */
export function verifyGroupName(req: VerifyRequest): string {
  return t('agentVerify.groupName', { domain: req.domainLabel, title: req.title });
}

/** 群公告：让用户隔天回来看得懂这个群是怎么来的 */
export function verifyGroupAnnouncement(req: VerifyRequest): string {
  return t('agentVerify.announcement', { scope: verifyScopeLabel(req) });
}

/** 按规则聚合的概览行，如「duplicated-code × 12、magic-number × 4」 */
function ruleSummary(issues: readonly AiFixIssue[]): string {
  const counts = new Map<string, number>();
  for (const issue of issues) counts.set(issue.ruleId, (counts.get(issue.ruleId) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([ruleId, n]) => `${ruleId} × ${n}`)
    .join('、');
}

/**
 * 单条问题渲染成清单项。
 *
 * 复用 `copyToAi` 的 `renderIssueForPrompt`：字段、顺序与措辞必须与「复制到AI」
 * 逐字一致，只把标题模板换成核实的。两处各写一遍会漂移，届时同一个问题
 * 「复制给 AI」与「交给 Agent 核实」看到的内容不一样。
 */
function renderIssue(issue: AiFixIssue, index: number): string {
  return renderIssueForPrompt(issue, index, 'agentVerify.issueHeader').join('\n');
}

/**
 * 构造发给群聊的核实提示词。
 *
 * 四个要求各挡一种真实的坏输出：
 * 1. 只回「属实」两个字 —— 所以要依据；
 * 2. 只说「建议优化」 —— 所以要具体改哪个文件、怎么改；
 * 3. 后发言者附和前者 —— 所以要显式允许反驳（多家厂商才有意义）；
 * 4. 「我顺手改好了」—— 所以明确禁止动文件（核实阶段没有执行授权）。
 */
export function buildVerifyPrompt(projectPath: string, req: VerifyRequest): string {
  const shown = req.issues.slice(0, MAX_ISSUES_IN_PROMPT);
  const rest = req.issues.length - shown.length;

  const lines: string[] = [
    t('agentVerify.promptIntro', { scope: verifyScopeLabel(req) }),
    '',
    t('agentVerify.ruleSummary', { summary: ruleSummary(req.issues) }),
    '',
    shown.map((issue, i) => renderIssue(issue, i)).join('\n\n'),
    '',
  ];
  if (rest > 0) lines.push(t('agentVerify.omitted', { count: rest }), '');
  lines.push(t('agentVerify.requirementsTitle'));
  lines.push(t('agentVerify.requirement1'));
  lines.push(t('agentVerify.requirement2'));
  lines.push(t('agentVerify.requirement3'));
  lines.push(t('agentVerify.requirement4'));
  lines.push(t('ai.copyFix.projectPathLabel', { projectPath }));
  return lines.join('\n');
}

/**
 * 群聊拉哪几家进来核实。
 *
 * 优先级：
 * 1. 探测到**可用**的厂商 —— 拉一家没登录的进来只会得到一行「未给出回应」；
 * 2. 在可用名单里按 `order` 取前 N 家，`order` 就是侧边栏当前那份顺序。
 * 3. 可用不足两家时回落到默认组合（Claude + Codex），由它们报错也比单人自证强：
 *    交叉核实的价值就在「另一个模型不同意」，一个模型不算核实。
 *
 * 上限 3 家：一轮并发耗时 = 最慢那家，5 家全拉进来并不会让结论更可信，
 * 只会让用户多等两倍时间。第三家的作用是打破两家僵持。
 */
const MAX_VERIFY_AGENTS = 3;

/**
 * @param order 侧边栏当前顺序（用户拖过就以拖动结果为准）。
 *
 * 2026-12-08 用户反馈：把 Cursor 拖到第三位，核实仍然拉 Gemini 进来。
 * 原因是这里原先按 `PROVIDER_CATALOG` 的静态顺序切前 3 家，而侧边栏顺序
 * 早已变成可拖动的应用级偏好 —— 两处读的不是同一份，注释却写着「一致」。
 * 现在顺序由调用方传进来，缺省仍回落目录顺序。
 *
 * 注意：**可用性仍然先于顺序**。用户排在前面但探测不可用的厂商会被跳过，
 * 拉一个没登录的进群只会得到「未给出回应」，那不是更贴近用户意图，只是更慢。
 */
export function pickVerifyProviders(
  channels: readonly { provider: string; available: boolean }[],
  order: readonly string[] = DEFAULT_PROVIDER_ORDER,
): string[] {
  const known = PROVIDER_CATALOG.map((p) => p.id);
  const available: string[] = [];
  for (const c of channels) {
    if (!c.available || !known.includes(c.provider)) continue;
    if (available.includes(c.provider)) continue;
    available.push(c.provider);
  }
  // 按用户顺序取前 N 家；normalize 保证脏数据不会漏掉某一家
  const ordered = normalizeProviderOrder(order)
    .filter((id) => available.includes(id))
    .slice(0, MAX_VERIFY_AGENTS);
  if (ordered.length >= 2) return ordered;
  if (ordered.length === 1) {
    const fallback = DEFAULT_GROUP_PROVIDERS.find((p) => p !== ordered[0]);
    return fallback ? [...ordered, fallback] : [...DEFAULT_GROUP_PROVIDERS];
  }
  return [...DEFAULT_GROUP_PROVIDERS];
}

/** 该请求是否值得发起核实：没有问题就不该建群（建一个空群等于邀请用户讨论「没有问题的问题」） */
export function isVerifiable(req: VerifyRequest | null | undefined): req is VerifyRequest {
  return !!req && req.issues.length > 0 && req.title.trim() !== '';
}
