/**
 * 群聊写权限的真源与「范围规格」（2026-11-25 晚，2026-11-30 改三档）。
 *
 * ## 三档，默认最保守
 *
 * `plan` 规划模式 → `manual` 手动模式 → `auto` 自动模式。
 *
 * - **规划**：只读。Agent 只出方案，不改任何文件；系统不要求用户逐次授权。
 * - **手动**：Agent 想改文件得**每一次都向用户申请**，用户点允许才动。
 * - **自动**：由 Agent 自己决定改什么，只有在它自己判断「这一步越界 / 有风险」
 *   时才回来找用户授权。
 *
 * 档位是应用级偏好（`chat-prefs`）：用户手动选过就记住，换群 / 重开沿用。
 *
 * ## 旧四档的兼容
 *
 * 2026-11-30 之前是 `discuss` / `docs` / `code` / `all` 四档。旧值一律按
 * 「宁可更保守」映射进来：`docs` → `manual`（仍需逐次授权，等价于原来的窄范围），
 * `code` / `all` → `manual`（原设计里它们只是提示词范围不同，没有逐次授权，
 * 现在统一收进手动档，由用户逐次放行）；未识别的脏值 → `plan`。
 *
 * ## 诚实边界（改这里之前务必先读）
 *
 * 五家 CLI 客观上只有「只读 / 可编辑」两级权限参数，**没有**「先问我再写」
 * 这种按文件类型或逐次授权的开关。所以 `manual` 与 `auto` 在 CLI 层共用同一套
 * 「解除只读」参数（`acceptEdits` / `workspace-write` / `auto_edit` / `build`），
 * 两者真正的差异由两件真实的事落实：
 *
 * 1. 本文件的 {@link permissionGrantText}：模型实际收到的授权指令逐档不同
 *    —— 手动档要求它**逐次申请**并停下来等，自动档授权它自行判断；
 * 2. `electron/ipc/chat-write-audit.ts`：一轮结束后对 git 工作区做前后对比，
 *    把越出该档范围的改动明确报给用户。
 *
 * 也就是「约束 + 事后核对」，**不是内核级沙箱**。界面文案不得宣称系统能
 * 强制阻止范围外的写入。任何档位都不使用 `bypassPermissions` / `yolo` /
 * `danger-full-access` ——「自动」指项目内文件的自行判断权，不指绕过 CLI
 * 自身的安全审批。
 *
 * 把类型、归一化、路径判定、提示词授权段放在一处，是为了让「界面显示的
 * 档位」「模型收到的指令」「事后核对的判据」共用同一份定义，不会各写一套
 * 然后悄悄漂移成假开关。
 */

import { JS_LOCKFILES } from './dependency-manifests';

/** 一轮发言的写权限档位 */
export type ChatPermission = 'plan' | 'manual' | 'auto';

export const DEFAULT_CHAT_PERMISSION: ChatPermission = 'plan';

/** 菜单项的展示规格；顺序即菜单顺序，也是权限由低到高的顺序 */
export interface ChatPermissionSpec {
  id: ChatPermission;
  label: string;
  /** 菜单里的一行小字：这档到底让 Agent 干什么 */
  hint: string;
}

export const CHAT_PERMISSION_SPECS: readonly ChatPermissionSpec[] = [
  { id: 'plan', label: '规划模式', hint: '只读，只给方案，不改任何文件（默认）' },
  { id: 'manual', label: '手动模式', hint: '每次改文件/跑命令都先问你，你点了才动手' },
  { id: 'auto', label: '自动模式', hint: '由 Agent 自行决定，拿不准时才来找你确认' },
];

/** 旧四档 → 新三档。旧值一律往更保守的方向收，不认识的一律 plan。 */
const LEGACY: Readonly<Record<string, ChatPermission>> = {
  discuss: 'plan',
  docs: 'manual',
  code: 'manual',
  all: 'manual',
};

const RANK: Record<ChatPermission, number> = { plan: 0, manual: 1, auto: 2 };
const VALID = new Set<string>(CHAT_PERMISSION_SPECS.map((s) => s.id));

/**
 * 唯一归一化入口。IPC 边界不信任渲染层：脏值、缺值、旧客户端传的
 * `discuss` / `docs` / `code` / `all` 都会落到这里，最坏情况是 `plan` ——
 * 绝不能因为一个拼写错误把写权限放出去。
 */
export function normalizeChatPermission(value: unknown): ChatPermission {
  if (typeof value !== 'string') return DEFAULT_CHAT_PERMISSION;
  if (VALID.has(value)) return value as ChatPermission;
  return LEGACY[value] ?? DEFAULT_CHAT_PERMISSION;
}

export function chatPermissionLabel(value: ChatPermission | undefined): string {
  const id = normalizeChatPermission(value);
  return CHAT_PERMISSION_SPECS.find((s) => s.id === id)?.label ?? '规划模式';
}

/** 是否解除了 CLI 的只读约束。手动与自动在 CLI 层同判（见文件头诚实边界）。 */
export function canWriteFiles(value: ChatPermission | undefined): boolean {
  return normalizeChatPermission(value) !== 'plan';
}

/** 是否由 Agent 自行决定写什么（自动档）；手动档要逐次授权。 */
export function isAutoPermission(value: ChatPermission | undefined): boolean {
  return normalizeChatPermission(value) === 'auto';
}

/**
 * 放开写权限是单向高风险动作：升档要二次确认，降档不用。
 * 纯规则放这里，UI 与单测共用。
 */
export function needsPermissionConfirm(
  current: ChatPermission | undefined,
  next: ChatPermission | undefined,
): boolean {
  return RANK[normalizeChatPermission(next)] > RANK[normalizeChatPermission(current)];
}

/**
 * 写档强制串行：多家并发写同一个工作区会互相覆盖，那不是「慢一点」
 * 而是结果不可用。
 */
export function shouldRunSerial(
  serial: boolean | undefined,
  permission: ChatPermission | undefined,
): boolean {
  return serial === true || canWriteFiles(permission);
}

/**
 * 按档位取说明文案。规划档传空串 —— 界面不渲染说明行；
 * 另两档必须给出该档的授权方式警示，绝不能还挂着「不自动改任何文件」那句承诺。
 */
export function pickChatDisclaimer(
  permission: ChatPermission | undefined,
  texts: Record<ChatPermission, string>,
): string {
  return texts[normalizeChatPermission(permission)];
}

// ───────────────────────── 写入范围：真源 ─────────────────────────

const DOC_EXT = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc']);
const CODE_EXT = new Set([
  ...DOC_EXT,
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.h',
  '.cpp',
  '.rb',
  '.php',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.vue',
  '.svelte',
  '.sql',
  '.graphql',
  '.proto',
  '.sh',
  '.bash',
  '.zsh',
]);

/** 这些文件会改变依赖 / 凭据 / 自动化行为，只有自动档才自己碰 */
const PROTECTED_NAMES = new Set<string>([
  ...JS_LOCKFILES,
  'pnpm-workspace.yaml',
  '.npmrc',
  '.yarnrc',
  'composer.lock',
  'gemfile.lock',
  'poetry.lock',
  'cargo.lock',
  'go.sum',
]);

/** 把 git / 界面传来的路径规整成相对 POSIX 路径；rename 行取箭头右侧 */
export function normalizeAuditPath(raw: string): string {
  let p = raw.trim();
  const arrow = p.lastIndexOf(' -> ');
  if (arrow >= 0) p = p.slice(arrow + 4);
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
}

function extOf(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot < 0 ? '' : base.slice(dot).toLowerCase();
}

function isDocPath(p: string): boolean {
  return DOC_EXT.has(extOf(p)) || /^(docs?|documentation)\//i.test(p) || /^readme/i.test(p);
}

function isProtected(p: string): boolean {
  const base = p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  if (PROTECTED_NAMES.has(base) || /^\.env(\.|$)/.test(base)) return true;
  if (/\.lock$/.test(base) || /-lock\.(yaml|yml|json)$/.test(base)) return true;
  // CI 工作流会直接触发外部动作，改它不是「改代码」该有的副作用
  return /(^|\/)\.github\/workflows\//i.test(p);
}

/**
 * 所有档位一律拒绝的路径：项目目录之外、仓库元数据、依赖目录。
 *
 * 抽成独立函数是为了让 {@link isPathAllowed} 的分支只看「档位差异」，
 * 这一长串守卫条件本身不随档位变化。
 */
function isAlwaysForbidden(p: string): boolean {
  return (
    p === '' ||
    p.startsWith('/') ||
    p === '..' ||
    p.startsWith('../') ||
    p.includes('/../') ||
    p === '.git' ||
    p.startsWith('.git/') ||
    p.startsWith('node_modules/') ||
    p.includes('/node_modules/')
  );
}

/** 代码档：受保护文件一律挡掉，再按扩展名判断（无扩展名的看是否为 Dockerfile 之类） */
function isCodePathAllowed(p: string): boolean {
  if (isProtected(p)) return false;
  const ext = extOf(p);
  if (ext === '') return /^(dockerfile|makefile|justfile|procfile)$/i.test(p);
  return CODE_EXT.has(ext) || isDocPath(p);
}

/**
 * 该档是否允许改动这个路径。提示词文案与事后核对共用这一份判据。
 *
 * 所有档位都拒绝：项目目录之外、`.git/` 内部、`node_modules/`。
 * 自动档放开的是**项目内文件类型**，不是仓库元数据与外部系统；
 * 手动档比自动档再窄一层：依赖清单 / 锁文件 / 凭据 / CI 工作流不在范围内
 * （那些要改，用户得显式切到自动档 —— 一次性动作，而不是每轮都放开）。
 */
export function isPathAllowed(permission: ChatPermission | undefined, raw: string): boolean {
  const p = normalizeAuditPath(raw);
  if (isAlwaysForbidden(p)) return false;

  switch (normalizeChatPermission(permission)) {
    case 'plan':
      return false;
    case 'manual':
      return isCodePathAllowed(p);
    case 'auto':
      return true;
  }
}

/**
 * 追加到提示词末尾的授权段。
 *
 * plan 返回空串：CLI 侧的 plan / read-only 已是硬约束，保持默认提示词
 * 逐字不变，避免旧用例与线上行为漂移。另两档的措辞必须与
 * {@link isPathAllowed} 一致，否则「模型被允许改、事后却被判越界」。
 *
 * 手动档的措辞是这套设计里最要紧的一段：CLI 层没有「逐次批准」开关，
 * 所以「改之前先问我」只能靠这段指令落实。它必须把话说成**硬要求**并把
 * 等待方式写明（停下来、把要改的文件与理由列出来、等用户回「可以」），
 * 而不是一句软绵绵的「建议先确认」—— 后者在实测里被模型直接忽略了。
 */
export function permissionGrantText(permission: ChatPermission | undefined): string {
  switch (normalizeChatPermission(permission)) {
    case 'plan':
      return '';
    case 'manual':
      return (
        '\n\n【执行授权 · 手动模式】用户要求：**每一次**修改文件或运行会写文件的命令之前，' +
        '都必须先向用户申请并获得明确同意。做法是：把这一步打算改哪些文件、改成什么、' +
        '为什么必须改，一次说清，然后**停下来等用户回复**；只有用户明确说「可以 / 同意 / 执行」' +
        '之后才动手。不要因为「改动很小」「显然是需要的」就跳过申请，也不要一次申请打包全部步骤。' +
        '允许修改的范围限于：文档、源码、测试与常规工程配置；' +
        '严格不要修改依赖清单与锁文件（package.json / *-lock.yaml / *.lock）、' +
        '.env 等凭据文件、CI 工作流（.github/workflows/）、.git 内部数据与 node_modules；' +
        '不要执行安装依赖、提交、推送等会改变仓库状态或外部系统的命令。' +
        '改动要尽量小，并在回复里逐条列出改了哪些文件。不要读写项目目录之外的文件。'
      );
    case 'auto':
      return (
        '\n\n【执行授权 · 自动模式】用户授权你自行判断并直接执行：需要改哪些文件、' +
        '要不要跑构建与测试，都按你的判断来，不必逐步申请。' +
        '只有当某一步**超出当前项目、会改动仓库状态或外部系统、或你自己拿不准**时，' +
        '才停下来向用户确认（例如提交、推送、安装依赖、改 .git 内部数据）。' +
        '允许修改当前项目内的任意文件，也允许运行构建、测试等本地命令。' +
        '不要读写项目目录之外的文件。改动要尽量小，' +
        '并在回复里逐条列出改了哪些文件与执行过的命令。'
      );
  }
}
