/**
 * 态势卡一次性说明（26 号稿 S1.5）。
 *
 * ## 为什么要锁「只出现一次」
 *
 * 态势=把本机项目的诊断摘要发给第三方模型。用户有权在第一时间知道这件事
 * 与关掉它的开关。但这条告知若每轮都弹，用户三天就学会无视它——与档案
 * 缺失提示（故障态，持续可见）相反，它是一条一次性告知。
 *
 * 判据必须落盘（`situation-notice.json`）：内存 Map 在重启后清零，
 * 「重启又弹一遍」等于告诉用户这个提示不可信。
 *
 * ## 为什么要真库
 *
 * `staffRoundOpts` 只在**真的注入了态势**（`situationBlock !== ''`）时才认领
 * 提示。用桩把 situationBlock 塞成非空只能测到表面，测不到「没登记项目时
 * 不提示假话」这条同样重要的规则。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => (key === 'userData' || key === 'appData' ? hoisted.userData : hoisted.userData),
  },
}));

import { initDatabase } from '@zh/db';
import { staffRoundOpts } from '../../electron/ipc/staff-session-opts';

let root: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zh-situation-notice-'));
  hoisted.userData = root;
  db = initDatabase({
    dbPath: join(root, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function archiveRoot(): string {
  return join(root, 'chief-of-staff');
}

function seedProject(): void {
  db.prepare('INSERT INTO projects (id, name, path) VALUES (?, ?, ?)').run(
    '/tmp/notice-project',
    '智汇码盾',
    '/tmp/notice-project',
  );
}

const NOTICE_FILE = () => join(archiveRoot(), 'situation-notice.json');

describe('态势卡一次性说明（S1.5）', () => {
  it('首次真正注入态势时提示一次，标记落盘', async () => {
    seedProject();
    const first = await staffRoundOpts(db, true, 's1', '看一下项目');
    expect(first.situationBlock).toBeTruthy();
    expect(first.staffSituationNotice).toBe(true);
    expect(existsSync(NOTICE_FILE())).toBe(true);
    // 标记里带时间戳（人工排查「什么时候开始发的」要用）
    expect(JSON.parse(readFileSync(NOTICE_FILE(), 'utf8')).shownAt).toBeTruthy();
  });

  it('第二次（含重启后）不再提示：判据落盘而不是内存', async () => {
    seedProject();
    await staffRoundOpts(db, true, 's1', '');
    const second = await staffRoundOpts(db, true, 's1', '');
    expect(second.staffSituationNotice).toBe(false);
    // 模拟重启：标记文件仍在，再问一次依旧 false
    expect(existsSync(NOTICE_FILE())).toBe(true);
    const third = await staffRoundOpts(db, true, 's2', '');
    expect(third.staffSituationNotice).toBe(false);
  });

  it('没登记项目时不提示（卡为空，说「你现在能看到态势」就是假话）', async () => {
    const opts = await staffRoundOpts(db, true, 's1', '');
    expect(opts.situationBlock).toBe('');
    expect(opts.staffSituationNotice).toBe(false);
    expect(existsSync(NOTICE_FILE())).toBe(false);
  });

  it('situation.enabled=false 时不注入也不提示', async () => {
    seedProject();
    mkdirSync(archiveRoot(), { recursive: true });
    writeFileSync(join(archiveRoot(), 'config.json'), JSON.stringify({ situation: { enabled: false } }));
    const opts = await staffRoundOpts(db, true, 's1', '');
    expect(opts.situationBlock).toBe('');
    expect(opts.staffSituationNotice).toBe(false);
  });
});
