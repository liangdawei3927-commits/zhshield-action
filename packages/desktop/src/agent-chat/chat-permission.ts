/**
 * 群聊写权限的真源与「范围规格」（2026-11-25 晚）。
 *
 * ## 四档，默认最保守
 *
 * `discuss` 只讨论 → `docs` 改文档 → `code` 改代码 → `all` 全允许。
 * 档位不落库、不持久化：换话题、重载一律回到 `discuss`。
 *
 * ## 诚实边界（改这里之前务必先读）
 *
 * 五家 CLI 客观上只有「只读 / 可编辑」两级权限参数，**没有**「只改 .md」
 * 这种按文件类型限权的开关。所以三档写档在 CLI 层共用同一套「解除只读」
 * 参数（`acceptEdits` / `workspace-write` / `auto_edit` / `build`），
 * 档位之间的差异由两件真实的事落实：
 *
 * 1. 本文件的 {@link permissionGrantText}：模型实际收到的授权指令逐档不同；
 * 2. `electron/ipc/chat-write-audit.ts`：一轮结束后对 git 工作区做前后对比，
 *    把越出该档范围的改动明确报给用户。
 *
 * 也就是「约束 + 事后核对」，**不是内核级沙箱**。界面文案不得宣称系统能
 * 强制阻止范围外的写入。任何档位都不使用 `bypassPermissions` / `yolo` /
 * `danger-full-access` ——「全允许」指项目内文件与本地命令范围放开，
 * 不指绕过 CLI 自身的安全审批。
 *
 * 把类型、归一化、路径判定、提示词授权段放在一处，是为了让「界面显示的
 * 档位」「模型收到的指令」「事后核对的判据」共用同一份定义，不会各写一套
 * 然后悄悄漂移成假开关。
 */

import { JS_LOCKFILES } from './dependency-manifests';

/** 一轮发言的写权限档位 */
export type ChatPermission = 'discuss' | 'docs' | 'code' | 'all';

export const DEFAULT_CHAT_PERMISSION: ChatPermission = 'discuss';

/** 菜单项的展示规格；顺序即菜单顺序，也是权限由低到高的顺序 */
export interface ChatPermissionSpec {
  id: ChatPermission;
  label: string;
  /** 菜单里的一行小字：这档到底能改什么 */
  hint: string;
}

export const CHAT_PERMISSION_SPECS: readonly ChatPermissionSpec[] = [
  { id: 'discuss', label: '只讨论', hint: '只读，不改任何文件（默认）' },
  { id: 'docs', label: '改文档', hint: '仅 .md 等文档与 docs/ 目录' },
  { id: 'code', label: '改代码', hint: '文档 + 源码、测试、工程配置' },
  { id: 'all', label: '全允许', hint: '项目内任意文件，可跑本地命令' },
];

const RANK: Record<ChatPermission, number> = { discuss: 0, docs: 1, code: 2, all: 3 };
const VALID = new Set<string>(CHAT_PERMISSION_SPECS.map((s) => s.id));

/**
 * 唯一归一化入口。IPC 边界不信任渲染层：脏值、缺值、旧客户端的 `execute`
 * 一律退回 `discuss`，绝不能因为一个拼写错误把写权限放出去。
 */
export function normalizeChatPermission(value: unknown): ChatPermission {
  return typeof value === 'string' && VALID.has(value)
    ? (value as ChatPermission)
    : DEFAULT_CHAT_PERMISSION;
}

export function chatPermissionLabel(value: ChatPermission | undefined): string {
  const id = normalizeChatPermission(value);
  return CHAT_PERMISSION_SPECS.find((s) => s.id === id)?.label ?? '只讨论';
}

/** 是否解除了 CLI 的只读约束。五家的参数只有这一级，故三档写档同判。 */
export function canWriteFiles(value: ChatPermission | undefined): boolean {
  return normalizeChatPermission(value) !== 'discuss';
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
 * 按档位取说明文案。默认只讨论档传空串 —— 界面不渲染说明行；
 * 写档必须给出该档的写入范围警示，绝不能还挂着「不自动改任何文件」那句承诺。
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

/** 这些文件会改变依赖 / 凭据 / 自动化行为，只有「全允许」档才碰得 */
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
 * 「全允许」放开的是**项目内文件类型**，不是仓库元数据与外部系统。
 */
export function isPathAllowed(permission: ChatPermission | undefined, raw: string): boolean {
  const p = normalizeAuditPath(raw);
  if (isAlwaysForbidden(p)) return false;

  switch (normalizeChatPermission(permission)) {
    case 'discuss':
      return false;
    case 'docs':
      // 「docs/ 目录下都算文档」这条规则会误放行 docs/.env、docs/package.json，
      // 故敏感文件与依赖清单在文档档同样一律挡掉。
      return isDocPath(p) && !isProtected(p);
    case 'code':
      return isCodePathAllowed(p);
    case 'all':
      return true;
  }
}

/**
 * 追加到提示词末尾的授权段。
 *
 * discuss 返回空串：CLI 侧的 plan / read-only 已是硬约束，保持默认提示词
 * 逐字不变，避免旧用例与线上行为漂移。三档写档的措辞必须与
 * {@link isPathAllowed} 一致，否则「模型被允许改、事后却被判越界」。
 */
export function permissionGrantText(permission: ChatPermission | undefined): string {
  switch (normalizeChatPermission(permission)) {
    case 'discuss':
      return '';
    case 'docs':
      return (
        '\n\n【执行授权 · 仅文档】用户只允许修改文档类文件：' +
        '*.md / *.mdx / *.txt / *.rst / *.adoc，以及 docs/ 目录下的文件。' +
        '严格不要修改源码、测试、配置、依赖清单、锁文件、CI 工作流或任何其他文件；' +
        '不要运行会写文件或安装依赖的命令。改动要尽量小，' +
        '并在回复里逐条列出改了哪些文件。不要读写项目目录之外的文件。'
      );
    case 'code':
      return (
        '\n\n【执行授权 · 文档与代码】用户允许修改文档、源码、测试与常规工程配置。' +
        '严格不要修改依赖清单与锁文件（package.json / *-lock.yaml / *.lock）、' +
        '.env 等凭据文件、CI 工作流（.github/workflows/）、.git 内部数据与 node_modules；' +
        '不要执行安装依赖、提交、推送等会改变仓库状态或外部系统的命令。' +
        '改动要尽量小，并在回复里逐条列出改了哪些文件。不要读写项目目录之外的文件。'
      );
    case 'all':
      return (
        '\n\n【执行授权 · 全允许】用户允许修改当前项目内的任意文件，' +
        '也允许运行构建、测试等本地命令。仍禁止：改写 .git 内部数据，' +
        '以及提交 / 推送 / 安装依赖等会改变仓库状态或外部系统的操作' +
        '（除非用户在这条消息里明确要求）。不要读写项目目录之外的文件。' +
        '改动要尽量小，并在回复里逐条列出改了哪些文件与执行过的命令。'
      );
  }
}
