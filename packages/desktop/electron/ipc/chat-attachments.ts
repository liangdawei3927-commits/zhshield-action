/**
 * 群聊附件的 IPC（选文件 / 出预览 / 在系统里打开）。
 *
 * ## 三层分工（与本仓其他 IPC 一致）
 *
 * 1. 渲染层只传「路径」或「选文件 → 用哪个」，其余都不可信；
 * 2. 落盘 / 校验 / 边界判定交给 `chat-attachment-store.ts`（纯函数 + 异步 IO）；
 * 3. 本文件只做「弹原生对话框 + 翻译异常」，不重复实现判定逻辑。
 *
 * ## 为什么用原生对话框，而不是拖拽 + `File` 对象
 *
 * 渲染进程在 `sandbox: true` 下拿不到可用的绝对路径（`File.path` 已在 Electron 32
 * 移除，只能靠 `webUtils.getPathForFile`），而我们要传给 Agent 的恰恰是路径。
 * 原生对话框是唯一不额外引入 preload 能力、且路径由主进程自己产出的入口。
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { attachmentKindOf, type PendingAttachment } from '../../src/agent-chat/chat-attachments';
import {
  isManagedAttachmentPath,
  probeSource,
  readImagePreview,
  readPreviewDataUrl,
} from '../chat-attachment-store';

/**
 * 把对话框选中的路径变成输入框草稿里的附件条目。
 *
 * 逐个 `probeSource`：太大 / 不是文件 / 读不到的**跳过并记下原因**，
 * 而不是让整次选择失败 —— 选 5 个文件其中 1 个是 30 MB 时，用户期望的是
 * 「另外 4 个进去了，并告诉我那 1 个为什么没进」。
 */
async function describePicked(
  paths: readonly string[],
): Promise<{ attachments: PendingAttachment[]; rejected: string[] }> {
  const attachments: PendingAttachment[] = [];
  const rejected: string[] = [];
  for (const p of paths) {
    const probe = await probeSource(p);
    if (!probe.ok) {
      rejected.push(probe.reason);
      continue;
    }
    const name = path.basename(p);
    const previewUrl = await readPreviewDataUrl(p);
    attachments.push({
      name,
      path: p,
      size: probe.size,
      kind: attachmentKindOf(name),
      // 预览是「顺带有的」：读不到就不带，界面退回文件名那一档
      ...(previewUrl ? { previewUrl } : {}),
    });
  }
  return { attachments, rejected };
}

/**
 * 选文件：一个对话框，**不按类型过滤**。
 *
 * ## 为什么不分「图片 / 文件」两个入口
 *
 * 分类的结果对程序毫无影响 —— 图片与文件走同一条链路（拷副本、给路径、Agent 自己读）。
 * 让用户在点开选择框之前先做一次无用分类，只是多一步思考。
 *
 * ## 为什么显式不传 `filters`
 *
 * 不传 `filters` 时 macOS 显示的是系统标准面板：左侧栏就是 桌面 / 下载 / 文稿 /
 * iCloud 云盘 这些位置，用户第一眼看到的就是自己平时找文件的地方。
 * 传 `[{ name: '全部文件', extensions: ['*'] }]` 会把面板降级成「只能看到这一种过滤项」，
 * 左侧栏的常用位置反而不显眼 —— 与「点开就能选本地文件」的预期相反。
 */
async function pickAttachments(win: BrowserWindow): Promise<{
  ok: boolean;
  attachments?: PendingAttachment[];
  rejected?: string[];
  error?: string;
}> {
  const picked = await dialog.showOpenDialog(win, {
    title: '选择要发送的文件',
    // 多选：一次要发的通常是同一件事的几张图 / 几份日志
    properties: ['openFile', 'multiSelections'],
  });
  if (picked.canceled) return { ok: true, attachments: [] };
  const described = await describePicked(picked.filePaths);
  return { ok: true, ...described };
}

/**
 * 在系统里打开一个附件（图片缩略图点开看大图 / 文件条目点开用默认应用）。
 *
 * 只认「本应用管理的附件路径」：这个入口会调起外部程序，放开任意路径
 * 等于给了渲染层一个「用系统打开任意文件」的按钮。
 */
async function openAttachment(filePath: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!isManagedAttachmentPath(filePath, app.getPath('userData'))) {
    return { ok: false, error: '只能打开本应用内的附件' };
  }
  const res = await shell.openPath(String(filePath));
  // openPath 成功返回空串，失败返回系统给的说明（"没有可打开的应用" 之类）
  return res === '' ? { ok: true } : { ok: false, error: res };
}

/** 注册附件相关 IPC（通道名与 preload 的 chat 子域一一对应） */
export function registerChatAttachmentIpc(): void {
  ipcMain.handle('chat:pickAttachments', async (event) => {
    // 对话框要挂在窗口上（无父窗口时 macOS 会变成游离面板）
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return { ok: false, error: '窗口不可用' };
    try {
      return await pickAttachments(win);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '选择文件失败' };
    }
  });

  ipcMain.handle('chat:attachmentPreview', async (_event, payload: { path?: unknown }) =>
    readImagePreview(payload?.path, app.getPath('userData')),
  );

  ipcMain.handle('chat:openAttachment', async (_event, payload: { path?: unknown }) =>
    openAttachment(payload?.path),
  );
}
