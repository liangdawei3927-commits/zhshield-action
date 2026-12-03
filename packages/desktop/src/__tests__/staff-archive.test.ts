/**
 * 档案目录的冷启动与一次性迁移（24 号稿 R5）。
 *
 * ## 两条都要锁
 *
 * **冷启动**：目录为空时参谋只会答「档案里没有依据」，新用户会当成功能坏了。
 * 骨架补的是结构与格式说明，不是内容——内容属于用户，凭空写入等于伪造档案。
 *
 * **迁移**：`chiefOfStaffDir()` 原先每轮用 `existsSync` 猜新旧位置。猜的代价是
 * 路径判定永远悬着、且打包版路径从未被验证过。改成搬一次之后，判据只剩一个。
 * 这里锁三类边界：该搬的搬、不该覆盖的不覆盖、日志之类不该搬的别搬。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({ userData: '', appData: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => {
      if (key === 'userData') return hoisted.userData;
      if (key === 'appData') return hoisted.appData;
      return hoisted.userData;
    },
  },
}));

import { ensureStaffArchive, migrateStaffArchiveOnce } from '../../electron/ipc/staff-archive';

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'zh-staff-archive-'));
  hoisted.userData = join(base, 'userData');
  hoisted.appData = join(base, 'appData');
  mkdirSync(hoisted.userData, { recursive: true });
  mkdirSync(hoisted.appData, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** 当前位置的档案根：`<userData>/chief-of-staff` */
function currentRoot(): string {
  return join(hoisted.userData, 'chief-of-staff');
}

/** 旧位置的档案根（开发期 userData） */
function legacyRoot(): string {
  return join(hoisted.appData, '@zh', 'desktop', 'chief-of-staff');
}

function seedLegacyIndex(content: string): void {
  mkdirSync(legacyRoot(), { recursive: true });
  writeFileSync(join(legacyRoot(), 'index.md'), content, 'utf8');
}

describe('ensureStaffArchive：全新安装即可用', () => {
  it('T-R5-1 空目录补齐四个子目录、index.md 与 config.json', async () => {
    const res = await ensureStaffArchive();

    expect(res.created).toBe(true);
    for (const dir of ['profile', 'archive', 'inbox', 'outbox']) {
      expect(existsSync(join(currentRoot(), dir)), `缺子目录 ${dir}`).toBe(true);
    }
    const index = readFileSync(join(currentRoot(), 'index.md'), 'utf8');
    // 骨架要教会用户怎么写条目：两种来源标记是参谋能否正确引用的前提
    expect(index).toContain('【亲口】');
    expect(index).toContain('【回溯】');
    const config = JSON.parse(readFileSync(join(currentRoot(), 'config.json'), 'utf8'));
    expect(config.ledger.indexMaxLines).toBeGreaterThan(0);
  });

  it('T-R5-2 幂等：第二次不重建，用户改过的索引逐字不变', async () => {
    await ensureStaffArchive();
    const mine = '# 我自己的索引\n- 12-03 只写我认的判断\n';
    writeFileSync(join(currentRoot(), 'index.md'), mine, 'utf8');

    const second = await ensureStaffArchive();

    expect(second.created).toBe(false);
    // 骨架模板绝不能覆盖用户内容——这与「用户改过的人格不覆盖」是同一条约定
    expect(readFileSync(join(currentRoot(), 'index.md'), 'utf8')).toBe(mine);
  });

  it('骨架不写任何身份 / 偏好内容（凭空写入等于伪造档案）', async () => {
    await ensureStaffArchive();
    const index = readFileSync(join(currentRoot(), 'index.md'), 'utf8');
    // 只该有结构说明与空条目区，不该出现任何具体判断
    expect(index).toContain('还没有条目');
  });
});

describe('migrateStaffArchiveOnce：旧位置的档案搬一次', () => {
  it('T-R5-3 旧位置有档案、当前位置为空时迁移成功，日志与回测副本不搬', async () => {
    seedLegacyIndex('- 11-09 门禁不兼巡检 【亲口】\n');
    mkdirSync(join(legacyRoot(), 'profile'), { recursive: true });
    writeFileSync(join(legacyRoot(), 'profile', 'judgment-log.md'), '- 正文\n', 'utf8');
    writeFileSync(join(legacyRoot(), 'injection.log'), '旧日志\n', 'utf8');
    mkdirSync(join(legacyRoot(), 'kit-tmp'), { recursive: true });
    writeFileSync(join(legacyRoot(), 'kit-tmp', 'x.md'), '副本\n', 'utf8');

    const res = await migrateStaffArchiveOnce();

    expect(res.migrated).toBe(true);
    expect(readFileSync(join(currentRoot(), 'index.md'), 'utf8')).toContain('11-09 门禁不兼巡检');
    expect(existsSync(join(currentRoot(), 'profile', 'judgment-log.md'))).toBe(true);
    // 日志逐轮追加、只对当时那台机器有意义；kit-tmp 能重建
    expect(existsSync(join(currentRoot(), 'injection.log'))).toBe(false);
    expect(existsSync(join(currentRoot(), 'kit-tmp'))).toBe(false);
    // 旧目录保留：删用户数据不该由一次启动顺带完成
    expect(existsSync(join(legacyRoot(), 'index.md'))).toBe(true);
  });

  it('T-R5-4 当前位置已有档案时不迁移，不覆盖用户已在打包版积累的内容', async () => {
    seedLegacyIndex('- 开发期的旧判断\n');
    mkdirSync(currentRoot(), { recursive: true });
    writeFileSync(join(currentRoot(), 'index.md'), '- 打包版的新判断\n', 'utf8');

    const res = await migrateStaffArchiveOnce();

    expect(res.migrated).toBe(false);
    expect(readFileSync(join(currentRoot(), 'index.md'), 'utf8')).toBe('- 打包版的新判断\n');
  });

  it('旧位置只有日志时不迁移（没有可搬的正文）', async () => {
    mkdirSync(legacyRoot(), { recursive: true });
    writeFileSync(join(legacyRoot(), 'injection.log'), '只有日志\n', 'utf8');

    expect((await migrateStaffArchiveOnce()).migrated).toBe(false);
  });

  it('旧位置不存在时安静跳过', async () => {
    expect((await migrateStaffArchiveOnce()).migrated).toBe(false);
    expect(existsSync(currentRoot())).toBe(false);
  });

  it('迁移与补骨架的顺序有效：迁移后骨架不覆盖搬来的索引', async () => {
    seedLegacyIndex('- 搬过来的第一条\n');

    await migrateStaffArchiveOnce();
    const after = await ensureStaffArchive();

    // 索引已被搬来，骨架只剩子目录与 config.json 要补
    expect(after.created).toBe(true);
    expect(readFileSync(join(currentRoot(), 'index.md'), 'utf8')).toBe('- 搬过来的第一条\n');
    // 旧档案里没有的子目录仍被补齐
    expect(existsSync(join(currentRoot(), 'inbox'))).toBe(true);
  });
});

describe('迁移与路径兜底的交互（R5 的隐性坑）', () => {
  it('迁移后 chiefOfStaffDir 指向当前位置，不再靠「旧位置有档案」兜底', async () => {
    seedLegacyIndex('- 旧判断\n');
    await migrateStaffArchiveOnce();

    const { chiefOfStaffDir } = await import('../../electron/ipc/staff-session-opts');
    // 当前位置已建立档案，兜底分支不再生效 —— 这条锁的是「迁移真的落地了」，
    // 而不是「看起来能读到内容」：兜底在会掩盖迁移失败
    expect(await chiefOfStaffDir()).toBe(currentRoot());
  });
});
