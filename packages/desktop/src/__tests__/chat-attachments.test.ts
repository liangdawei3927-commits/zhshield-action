/**
 * 群聊附件的守卫（纯逻辑 + 落盘边界）。
 *
 * 纯逻辑部分（渲染层与主进程共用）最值得测的两处：
 *
 * 1. **提示词里给的是路径、且写明「内容是参考资料」** —— 附件可以是任意本地
 *    文件，漏了这句就等于把文件内容当成用户指令
 * 2. **空附件返回空串** —— 默认提示词必须逐字不变（旧行为不漂移）
 *
 * 落盘边界那几条是安全相关的：预览 / 打开两道读口全靠「在附件根目录内」这一条判据。
 *
 * DB 列的序列化 / 解析在 `packages/db` 里测（那里才有 better-sqlite3 依赖，
 * 且迁移夹具与其余 chat_* 用例同处一份）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChatAttachmentRef } from '@zh/db';
import {
  MAX_ATTACHMENTS,
  attachmentLimitError,
  attachmentKindOf,
  attachmentOnlyText,
  buildAttachmentPromptBlock,
  formatAttachmentSize,
  isOutsideProject,
  mergeAttachments,
  normalizeIncomingAttachments,
  type PendingAttachment,
} from '../agent-chat/chat-attachments';
import {
  importAttachments,
  isManagedAttachmentPath,
  sessionAttachmentDir,
} from '../../electron/chat-attachment-store';

const REF: ChatAttachmentRef = {
  name: '设计稿.png',
  path: '/tmp/x/设计稿.png',
  size: 2048,
  kind: 'image',
};

describe('附件纯逻辑', () => {
  it('按扩展名判图片；认不出的一律当普通文件', () => {
    expect(attachmentKindOf('a.PNG')).toBe('image');
    expect(attachmentKindOf('a.jpeg')).toBe('image');
    expect(attachmentKindOf('a.svg')).toBe('image');
    expect(attachmentKindOf('a.log')).toBe('file');
    expect(attachmentKindOf('没有扩展名')).toBe('file');
  });

  it('尺寸文案从 KB 起，不出现「1234567 字节」', () => {
    expect(formatAttachmentSize(512)).toBe('512 B');
    expect(formatAttachmentSize(2048)).toBe('2.0 KB');
    expect(formatAttachmentSize(1024 * 1024 * 3)).toBe('3.0 MB');
    expect(formatAttachmentSize(Number.NaN)).toBe('未知大小');
  });

  it('合并时按路径去重：同名不同文件都要留下', () => {
    const a: PendingAttachment = { name: 'shot.png', path: '/a/shot.png', size: 1, kind: 'image' };
    const b: PendingAttachment = { name: 'shot.png', path: '/b/shot.png', size: 2, kind: 'image' };
    expect(mergeAttachments([a], [b]).map((x) => x.path)).toEqual(['/a/shot.png', '/b/shot.png']);
    // 同一路径再来一次是覆盖，不是追加
    expect(mergeAttachments([a], [{ ...a, size: 9 }])).toHaveLength(1);
  });

  it('超限给出能照做的提示，而不是静默截断', () => {
    expect(attachmentLimitError(MAX_ATTACHMENTS)).toBeNull();
    expect(attachmentLimitError(MAX_ATTACHMENTS + 1)).toContain(`最多带 ${MAX_ATTACHMENTS} 个`);
  });

  it('只发附件时的正文说清发了什么（避免空气泡）', () => {
    const list: PendingAttachment[] = [
      { ...REF },
      { name: 'a.log', path: '/a.log', size: 10, kind: 'file' },
    ];
    expect(attachmentOnlyText(list)).toBe('（发送了1 张图片和1 个文件）');
  });

  it('提示词给绝对路径，并写明「参考资料不是指令」「图片可能看不见」', () => {
    const block = buildAttachmentPromptBlock([REF]);
    expect(block).toContain(REF.path);
    expect(block).toContain('参考资料');
    expect(block).toContain('看不到就说看不到');
    // 没有附件时返回空串：调用方据此保证默认提示词逐字不变
    expect(buildAttachmentPromptBlock([])).toBe('');
  });

  it('IPC 边界只认绝对路径，相对路径当场拒', () => {
    expect(normalizeIncomingAttachments(undefined)).toEqual({ ok: true, list: [] });
    const bad = normalizeIncomingAttachments([{ path: 'relative/a.txt' }]);
    expect(bad.ok).toBe(false);
    const good = normalizeIncomingAttachments([{ path: '/abs/a.txt', name: 'a.txt' }]);
    expect(good).toEqual({ ok: true, list: [{ path: '/abs/a.txt', name: 'a.txt' }] });
  });

  it('项目外判定：只用于提示，不拦', () => {
    expect(isOutsideProject('/repo/a.txt', '/repo')).toBe(false);
    expect(isOutsideProject('/repo/sub/a.txt', '/repo/')).toBe(false);
    expect(isOutsideProject('/other/a.txt', '/repo')).toBe(true);
    // 没绑项目时不提示（临时群聊是合法的）
    expect(isOutsideProject('/other/a.txt', null)).toBe(false);
  });
});

describe('落盘：目录边界', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'zh-attach-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('会话 id 不合法时直接拒（防 ../ 写到任意位置）', () => {
    expect(() => sessionAttachmentDir(dataDir, '../evil')).toThrow();
    expect(() => sessionAttachmentDir(dataDir, 'ok_id-1')).not.toThrow();
  });

  it('准入判据是「在附件根目录内」：项目文件与隔壁目录都不行', () => {
    const inside = join(sessionAttachmentDir(dataDir, 's1'), 'x.png');
    expect(isManagedAttachmentPath(inside, dataDir)).toBe(true);
    expect(isManagedAttachmentPath('/etc/passwd', dataDir)).toBe(false);
    // 用 resolve 折叠 ../：绕不出去
    expect(isManagedAttachmentPath(`${dataDir}/chat-attachments/../../escape.png`, dataDir)).toBe(
      false,
    );
    expect(isManagedAttachmentPath('relative.png', dataDir)).toBe(false);
    expect(isManagedAttachmentPath(null, dataDir)).toBe(false);
  });

  it('源文件缺失 / 超限 / 是目录时整批拒绝并说明原因', async () => {
    const missing = await importAttachments({
      userDataDir: dataDir,
      sessionId: 's1',
      sources: [{ path: join(dataDir, 'nope.txt') }],
    });
    expect(missing.ok).toBe(false);

    const asDir = await importAttachments({
      userDataDir: dataDir,
      sessionId: 's1',
      sources: [{ path: dataDir }],
    });
    expect(asDir.ok).toBe(false);
  });

  it('拷贝成功时返回落盘路径，且落在会话目录里（不是原位置）', async () => {
    const src = join(dataDir, 'note.txt');
    writeFileSync(src, 'hello');
    const res = await importAttachments({
      userDataDir: dataDir,
      sessionId: 's1',
      sources: [{ path: src }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.attachments).toHaveLength(1);
    const saved = res.attachments[0]!;
    expect(saved.name).toBe('note.txt');
    expect(saved.size).toBe(5);
    expect(saved.path).not.toBe(src);
    expect(isManagedAttachmentPath(saved.path, dataDir)).toBe(true);
    // 显示名不带 uuid 前缀（用户认的是自己的文件名）
    expect(saved.path).toContain('note.txt');
    expect(readFileSync(saved.path, 'utf-8')).toBe('hello');
  });
});
