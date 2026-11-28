/**
 * 群聊附件的落盘与读取（主进程侧）。
 *
 * ## 为什么要「拷贝」，而不是直接引用用户选中的原路径
 *
 * 1. 用户随时会移动 / 删除 / 覆盖桌面上的那个文件，而历史发言里的路径是永久引用；
 *    引用原路径就会出现「三天后点开附件，文件没了」。
 * 2. 附件是**发出去那一刻的内容**，之后原文件变化不该悄悄改写历史讨论的依据。
 * 3. 有了唯一的落盘根目录，「能不能读」就有了一条可验证的边界
 *    （{@link isManagedAttachmentPath}），不必对任意绝对路径开读口。
 *
 * ## 为什么不写进用户项目
 *
 * 写进 `<项目>/.zhshield/...` 看似更「顺手」（Agent 的 cwd 就在项目里），但：
 * - 临时群聊可能根本没绑定项目目录（`chat_session.project_id` 可为 NULL）；
 * - 用户项目不一定是本应用的资产：附件的生命周期属于群聊历史，
 *   塞进仓库会让 `git status` / 改动账本多出一堆用户没写过的路径
 *   （账本只对 `.zhshield/` 开豁免，不该为附件再开第二条）；
 * - 删除话题时清理由本应用轻易做到，不依赖用户仓库的清理习惯。
 *
 * 提示词里给的是**绝对路径**，六家 CLI 都能按绝对路径读，与 cwd 无关。
 *
 * ## 纪律：一律异步
 *
 * 门禁 `no-fs-sync` 禁同步 IO —— 附件可能是几十 MB，同步拷贝会卡住主线程，
 * 表现为整窗无响应。本文件只用 `node:fs/promises`。
 */
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChatAttachmentRef } from '@zh/db';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_PREVIEW_BYTES,
  attachmentKindOf,
  formatAttachmentSize,
} from '../src/agent-chat/chat-attachments';

/** 附件根目录名（位于应用数据目录，**不在任何用户项目里**） */
export const ATTACHMENT_ROOT = 'chat-attachments';

/**
 * 会话目录名只能由这些字符组成。
 *
 * `sessionId` 来自数据库（本应用自己生成的 uuid），但落盘路径是与字符串拼接做出来的，
 * 不校验就等于把一个「../」变成写到任意位置的写口。校验是廉价的，出事的代价是全部。
 */
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/** 预览图的 MIME：只覆盖常见图片格式，认不出的按「没有预览」处理 */
const PREVIEW_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};

/** 会话附件目录（绝对路径） */
export function sessionAttachmentDir(userDataDir: string, sessionId: string): string {
  if (!SAFE_ID.test(sessionId)) throw new Error(`会话 id 不合法：${sessionId}`);
  return path.join(userDataDir, ATTACHMENT_ROOT, sessionId);
}

/**
 * 落盘文件名：`<uuid>-<清洗过的原名>`。
 *
 * 加 uuid 是为了让重复选同一个文件得到两份独立副本（去重键是路径，不是文件名），
 * 同时避免「同名文件覆盖」这种静默丢材料。清洗原名只是为了让文件列表可读，
 * 它不承担安全职责 —— 真正的边界判定是 {@link isManagedAttachmentPath}。
 */
export function storedFileName(originalName: string): string {
  const cleaned = originalName
    .replace(/[/\\]/g, '_')
    .replace(/^\s+|\s+$/g, '')
    .slice(-120);
  return `${randomUUID()}-${cleaned || 'attachment'}`;
}

/** 一个源文件的可用性判定结果 */
export type SourceProbe = { ok: true; size: number } | { ok: false; reason: string };

/**
 * 校验渲染层传来的源文件路径。
 *
 * 渲染层的输入**一律不可信**（IPC 边界是 any）：这里只认「绝对路径 + 存在 + 是普通文件」，
 * 目录、符号链接指向的目录、以及不存在的路径都当场拒绝并给出可读原因。
 * 相对路径也拒：它会被解释成主进程自己的 cwd，那是用户完全无法预期的文件。
 */
export async function probeSource(srcPath: unknown): Promise<SourceProbe> {
  if (typeof srcPath !== 'string' || srcPath.trim() === '') {
    return { ok: false, reason: '附件路径为空' };
  }
  if (!path.isAbsolute(srcPath)) {
    return { ok: false, reason: `附件路径必须是绝对路径：${srcPath}` };
  }
  try {
    const s = await stat(srcPath);
    if (!s.isFile()) return { ok: false, reason: `不是普通文件：${srcPath}` };
    if (s.size > MAX_ATTACHMENT_BYTES) {
      return {
        ok: false,
        reason: `文件超过 ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)}：${path.basename(srcPath)}`,
      };
    }
    return { ok: true, size: s.size };
  } catch {
    return { ok: false, reason: `文件不存在或不可读：${srcPath}` };
  }
}

/** 导入一批源文件的结果 */
export type ImportResult =
  { ok: true; attachments: ChatAttachmentRef[] } | { ok: false; error: string };

/**
 * 把用户选中的文件拷进会话附件目录，返回可落库的引用。
 *
 * ## 为什么整批失败而不是「跳过坏的那一个」
 *
 * 用户选了 3 个文件、其中 1 个已经不存在时，静默发出去 2 个，他只会从 Agent 的
 * 回答里察觉到少了东西 —— 那时已经花掉一轮六家的钱。整批拒绝并把哪一个、为什么
 * 说清楚，用户重选一次只需几秒。
 *
 * 落库失败导致的孤儿副本由 {@link pruneSessionAttachments} 兜底清理（不追求零泄漏，
 * 附件占用的是应用数据目录，且每个副本都有对应的话题归属）。
 */
export async function importAttachments(opts: {
  userDataDir: string;
  sessionId: string;
  sources: readonly { path: string; name?: string }[];
}): Promise<ImportResult> {
  const { userDataDir, sessionId, sources } = opts;
  if (sources.length === 0) return { ok: true, attachments: [] };
  if (sources.length > MAX_ATTACHMENTS) {
    return { ok: false, error: `一次最多带 ${MAX_ATTACHMENTS} 个附件` };
  }

  const dir = sessionAttachmentDir(userDataDir, sessionId);
  await mkdir(dir, { recursive: true });

  const attachments: ChatAttachmentRef[] = [];
  for (const source of sources) {
    const probe = await probeSource(source.path);
    if (!probe.ok) return { ok: false, error: probe.reason };

    // 展示名取「用户看到的那个名字」；源路径在本应用数据目录里时（历史附件重发）
    // 原名已被加了 uuid 前缀，去掉它才是用户认得出来的名字
    const baseName = path.basename(source.path);
    const name = source.name?.trim() || baseName.replace(/^[0-9a-f-]{36}-/, '');
    const target = path.join(dir, storedFileName(name));
    try {
      await copyFile(source.path, target);
    } catch {
      return { ok: false, error: `附件拷贝失败：${name}` };
    }
    attachments.push({
      name,
      path: target,
      size: probe.size,
      kind: attachmentKindOf(name),
    });
  }
  return { ok: true, attachments };
}

/**
 * 「这个路径是本应用管理的附件」——预览与「打开」两道读口的唯一准入判据。
 *
 * 判据是「落在附件根目录内」，**不是**「路径合法」：渲染层只要拿到一个
 * 任意绝对路径就能读图 / 调系统应用打开，等于开了一个不需要授权的本地文件读口。
 * 归一化后按目录前缀比较（`/root/../etc` 之类的写法会被 `path.resolve` 折回）。
 */
export function isManagedAttachmentPath(filePath: unknown, userDataDir: string): boolean {
  if (typeof filePath !== 'string' || filePath.trim() === '') return false;
  if (!path.isAbsolute(filePath)) return false;
  const root = path.join(userDataDir, ATTACHMENT_ROOT) + path.sep;
  return path.resolve(filePath).startsWith(root);
}

/**
 * 把一个路径读成 `data:` URL；不是图片 / 太大 / 读不到都返回 null。
 *
 * ## 两个调用方，一道门在更前面
 *
 * - 历史消息的缩略图 → {@link readImagePreview}（先验「是本应用管理的附件」）；
 * - 用户刚选中、尚未拷贝的源文件 → IPC 层直接调本函数（路径由主进程的
 *   原生对话框产出，天然可信）。
 *
 * 判定逻辑只有这一份：拆开写两遍就会变成「历史图能出预览、新选的图出不来」
 * 这种只在某条路径上出现的怪现象（重构门禁也把它判成 duplicated-code）。
 *
 * 用 data URL 而不是自定义协议：生产 CSP 已放行 `img-src 'self' data:`，
 * 不必为预览再注册一个协议、再改一处 CSP（改 CSP 是最容易改出白屏的动作）。
 */
export async function readPreviewDataUrl(filePath: string): Promise<string | null> {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const mime = PREVIEW_MIME[ext];
  if (!mime) return null;
  try {
    const s = await stat(filePath);
    if (!s.isFile() || s.size > MAX_PREVIEW_BYTES) return null;
    const bytes = await readFile(filePath);
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * 历史消息的缩略图：**先验路径归属**，再读。
 *
 * 三种返回 null 的情形都是**正常**的，不是错误：不是图片、太大、读失败。
 * 界面据此退回「只显示文件名」，不该弹错误横幅 —— 用户发了一张 30 MB 的原图
 * 完全合理，看不到缩略图不影响讨论。
 */
export async function readImagePreview(
  filePath: unknown,
  userDataDir: string,
): Promise<string | null> {
  if (!isManagedAttachmentPath(filePath, userDataDir)) return null;
  return readPreviewDataUrl(String(filePath));
}
