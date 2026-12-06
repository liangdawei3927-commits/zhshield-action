/**
 * 改动账本的守卫（路径安全 / 记账判据 / 整轮撤销）。
 *
 * 这个模块与其它模块的差别在于**它会写盘**。所以测试分两层：
 *
 * - 纯函数层（路径校验、备份名转义、dirtyBefore 判定）：不进磁盘，跑得快；
 * - 真磁盘层（begin → 改动 → 记账 → 撤销）：在临时 git 仓库上跑真 git，
 *   因为「撤销后 git status 是否回到轮前」这件事只有真 git 说了算。
 *
 * 每条断言都对着一个**失败后会静默骗人**的点：
 *
 * 1. **路径校验不能有开关**：撤销的路径来自数据库，若允许 `../` 就能写到项目外；
 * 2. **轮前脏的文件必须从备份恢复，不能走 HEAD**：走 HEAD 等于顺手抹掉用户
 *    开工前手写的内容 —— 一次撤销把他一整天的活弄没了；
 * 3. **被删掉的整类文件不能漏**：只看轮后集合会漏掉 deleted，
 *    撤销时那些文件永远不会被建回来；
 * 4. **轮中被外部改过的文件必须跳过**：直接覆盖会静默吃掉别人的改动；
 * 5. **备份目录自身不可撤销**：否则撤销能把备份一起删掉，剩下的文件再也退不回去。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  backupNameOf,
  beginWriteRound,
  collectLedgerEntries,
  isSafeLedgerPath,
  LEDGER_ROOT,
  removeRoundBackup,
  shouldRecordRound,
  undoWriteRound,
  type LedgerEntry,
  type RoundCapture,
} from '../../electron/ipc/chat-write-ledger';
import { snapshotWorkspace, type FileStamp } from '../../electron/ipc/chat-write-audit';

// ───────────────────────── 路径安全 ─────────────────────────

describe('isSafeLedgerPath：撤销会写盘，路径校验不设任何开关', () => {
  it('项目内相对路径放行', () => {
    expect(isSafeLedgerPath('src/a.ts')).toBe(true);
    expect(isSafeLedgerPath('docs/设计.md')).toBe(true);
    expect(isSafeLedgerPath('./src/a.ts')).toBe(true);
  });

  it('越出项目目录的一律拒绝', () => {
    expect(isSafeLedgerPath('/etc/passwd')).toBe(false);
    expect(isSafeLedgerPath('../outside.ts')).toBe(false);
    expect(isSafeLedgerPath('a/../../b.ts')).toBe(false);
    expect(isSafeLedgerPath('..')).toBe(false);
    expect(isSafeLedgerPath('')).toBe(false);
  });

  it('仓库元数据与依赖目录一律拒绝', () => {
    expect(isSafeLedgerPath('.git/config')).toBe(false);
    expect(isSafeLedgerPath('node_modules/x/index.js')).toBe(false);
  });

  it('账本自身目录不可撤销（否则撤销会把备份一起删掉）', () => {
    expect(isSafeLedgerPath(LEDGER_ROOT)).toBe(false);
    expect(isSafeLedgerPath(`${LEDGER_ROOT}/r1/files/x`)).toBe(false);
  });
});

describe('backupNameOf：整条路径转义成扁平名', () => {
  it('不含路径分隔符与 ..', () => {
    const name = backupNameOf('docs/深层/设计 文档.md');
    expect(name).not.toContain('/');
    expect(name).not.toContain('..');
    expect(decodeURIComponent(name)).toBe('docs/深层/设计 文档.md');
  });

  it('同名不同深度不会撞（路径是整体参与转义的）', () => {
    expect(backupNameOf('a/x.md')).not.toBe(backupNameOf('b/x.md'));
  });
});

// ───────────────────────── 记账判据（纯函数） ─────────────────────────

/**
 * 造一个快照条目。
 *
 * `xy` 必须能传：账本靠 `??` / ` D` 区分「新建」「删除」与「干净文件被改」，
 * 不传的话所有新出现的路径都会被判成 modified —— 撤销时本该删掉的新建文件
 * 会被当成「恢复成 HEAD 版本」，而 HEAD 里根本没有它，于是静默跳过。
 */
const stamp = (path: string, size = 10, mtimeMs = 100, xy?: string): FileStamp => ({
  path,
  size,
  mtimeMs,
  xy,
});

const capture = (before: FileStamp[], backups: Record<string, string> = {}): RoundCapture => ({
  roundId: 'r1',
  projectPath: '/proj',
  baseCommit: 'abc123',
  before,
  backups,
  unavailableReason: null,
});

describe('collectLedgerEntries：dirtyBefore 决定撤销时从哪取原文', () => {
  it('轮前干净的改动 → dirtyBefore=false，撤销走 HEAD', () => {
    // 轮前快照只收脏文件，所以「轮前干净」= 轮前集合里根本没有它，
    // 全靠轮后的状态码（` M`）判成 modified
    const c = capture([]);
    const entries = collectLedgerEntries(c, [stamp('src/a.ts', 20, 200, ' M')]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      path: 'src/a.ts',
      changeKind: 'modified',
      dirtyBefore: false,
    });
  });

  it('轮前就脏的改动 → dirtyBefore=true，撤销走备份', () => {
    const c = capture([stamp('src/b.ts')], { 'src/b.ts': 'backup-name' });
    const entries = collectLedgerEntries(c, [stamp('src/b.ts', 20)]);
    expect(entries[0]).toMatchObject({
      path: 'src/b.ts',
      dirtyBefore: true,
      backupRel: 'backup-name',
    });
  });

  it('新增与删除都要记（只看轮后集合会整类漏掉删除）', () => {
    // `??` 才是「轮前不存在」的唯一可靠判据：轮前快照只收脏文件，
    // 所以「轮前没有」既可能是新建、也可能是干净文件被改，只能靠状态码区分
    const c = capture([]);
    const entries = collectLedgerEntries(c, [stamp('src/new.ts', 10, 100, '??')]);
    expect(entries.map((e) => e.changeKind)).toEqual(['created']);

    const c2 = capture([stamp('src/old.ts')]);
    const entries2 = collectLedgerEntries(c2, [stamp('src/old.ts', -1, -1)]);
    expect(entries2.map((e) => e.changeKind)).toEqual(['deleted']);
  });

  it('账本自己的备份目录不进账本，也不许被撤销', () => {
    // 备份目录是本模块自己建的，不能指望用户 .gitignore 恰好写了 `.zhshield/`；
    // 少了这条过滤，轮前备份会被当成「本轮新建的文件」列进账本，
    // 界面里多出一行用户从没见过的路径，撤销时还会试图删掉它
    const c = capture([]);
    const entries = collectLedgerEntries(c, [
      stamp(`${LEDGER_ROOT}/r1/files/x`, 10, 100, '??'),
      stamp('src/a.ts', 10, 100, '??'),
    ]);
    expect(entries.map((e) => e.path)).toEqual(['src/a.ts']);
  });

  it('按人归属：多人轮次按路径记到具体发言人', () => {
    // 写档强制串行，轮内多执行者各改一部分是常态；
    // 账本要回答的是「这个文件是谁动的」，只能记在 file 行上
    const c = capture([]);
    const entries = collectLedgerEntries(
      c,
      [stamp('src/a.ts', 10, 100, '??'), stamp('src/b.ts', 10, 100, '??')],
      { byAgent: new Map([['src/b.ts', 'codex']]) },
    );
    expect(entries.map((e) => [e.path, e.agentKey])).toEqual([
      ['src/a.ts', null],
      ['src/b.ts', 'codex'],
    ]);
  });

  it('单人轮次用 sole 兜底：不必逐人快照也能归属', () => {
    const c = capture([]);
    const entries = collectLedgerEntries(c, [stamp('src/a.ts', 10, 100, '??')], {
      byAgent: new Map(),
      sole: 'claude',
    });
    expect(entries[0]?.agentKey).toBe('claude');
  });

  it('没有归属信息时留空，绝不猜一个人名', () => {
    // 旧账本与算不出逐人快照的轮次属于这一类：宁可为空，也不能归错人
    const c = capture([]);
    const entries = collectLedgerEntries(c, [stamp('src/a.ts', 10, 100, '??')]);
    expect(entries[0]?.agentKey ?? null).toBeNull();
  });

  it('size 仍是 -1 的「轮前已不存在」不算 dirtyBefore', () => {
    // size=-1 是 snapshotWorkspace 对 stat 失败的记法（文件当时被删了）
    const c = capture([stamp('src/gone.ts', -1, -1)], { 'src/gone.ts': 'x' });
    const entries = collectLedgerEntries(c, [stamp('src/gone.ts', 10)]);
    expect(entries[0]?.dirtyBefore).toBe(false);
  });
});

describe('shouldRecordRound：干净的一轮不写账本', () => {
  it('没动文件且可撤销 → 不记，避免积一堆点不动的空轮次', () => {
    expect(shouldRecordRound(capture([]), [])).toBe(false);
  });

  it('有改动 → 记', () => {
    expect(shouldRecordRound(capture([]), [{ path: 'a', changeKind: 'created', dirtyBefore: false, backupRel: null }])).toBe(true);
  });

  it('这一轮退不回去 → 也要记（界面要能说出原因）', () => {
    const c = { ...capture([]), unavailableReason: '不是 git 仓库' };
    expect(shouldRecordRound(c, [])).toBe(true);
  });
});

// ───────────────────────── 真磁盘：整轮撤销 ─────────────────────────

/** 造一个临时 git 仓库；返回目录路径 */
async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'zh-ledger-'));
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      cwd: dir,
      stdio: 'ignore',
    });
  };
  git('init', '-q');
  return dir;
}

describe('undoWriteRound：在真 git 仓库上验「退得回去」', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeRepo();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('干净文件回到 HEAD、脏文件回到轮前原文、新建文件被删掉', async () => {
    // HEAD 里的干净文件
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src/clean.ts'), 'HEAD 版本\n', 'utf-8');
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], {
      cwd: dir,
      stdio: 'ignore',
    });

    // 轮前就脏的文件（用户开工前手写的，HEAD 里没有这个内容）
    await writeFile(join(dir, 'src/dirty.ts'), '用户手写的版本\n', 'utf-8');

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({
      projectPath: dir,
      roundId: 'r1',
      snapshot: before,
    });
    expect(cap.unavailableReason).toBeNull();
    expect(cap.baseCommit).not.toBeNull();

    // 模拟 Agent 写档
    await writeFile(join(dir, 'src/clean.ts'), 'Agent 改过的版本\n', 'utf-8');
    await writeFile(join(dir, 'src/dirty.ts'), 'Agent 覆盖了用户的手写\n', 'utf-8');
    await writeFile(join(dir, 'src/new.ts'), 'Agent 新建\n', 'utf-8');

    const after = await snapshotWorkspace(dir);
    expect(after.ok).toBe(true);
    const entries = collectLedgerEntries(cap, after.ok ? after.stamps : []);
    expect(entries.map((e) => e.path).sort()).toEqual(['src/clean.ts', 'src/dirty.ts', 'src/new.ts']);

    const res = await undoWriteRound({
      capture: cap,
      entries,
      after: after.ok ? after.stamps : null,
    });
    expect(res.ok).toBe(true);
    expect(res.skipped).toEqual([]);
    expect(res.removed).toEqual(['src/new.ts']);

    // 干净文件 → HEAD 版本
    expect(await readFile(join(dir, 'src/clean.ts'), 'utf-8')).toBe('HEAD 版本\n');
    // 脏文件 → 轮前那份（**不是** HEAD —— 那条路径会抹掉用户手写的内容）
    expect(await readFile(join(dir, 'src/dirty.ts'), 'utf-8')).toBe('用户手写的版本\n');
    // 新建 → 已删除
    await expect(readFile(join(dir, 'src/new.ts'), 'utf-8')).rejects.toThrow();
  });

  it('被删掉的文件能建回来（覆盖「删除整类漏掉」那条）', async () => {
    await writeFile(join(dir, 'a.md'), '会被删掉\n', 'utf-8');
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], {
      cwd: dir,
      stdio: 'ignore',
    });

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'r2', snapshot: before });

    await rm(join(dir, 'a.md'));
    const after = await snapshotWorkspace(dir);
    const entries = collectLedgerEntries(cap, after.ok ? after.stamps : []);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.changeKind).toBe('deleted');

    const res = await undoWriteRound({ capture: cap, entries, after: after.ok ? after.stamps : null });
    expect(res.restored).toEqual(['a.md']);
    expect(await readFile(join(dir, 'a.md'), 'utf-8')).toBe('会被删掉\n');
  });

  it('轮后被外部改过的文件跳过并报告，不静默覆盖', async () => {
    await writeFile(join(dir, 'b.ts'), 'orig\n', 'utf-8');
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], {
      cwd: dir,
      stdio: 'ignore',
    });

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'r3', snapshot: before });
    await writeFile(join(dir, 'b.ts'), 'agent\n', 'utf-8');
    const after = await snapshotWorkspace(dir);
    const entries = collectLedgerEntries(cap, after.ok ? after.stamps : []);

    // 轮后又被别人改了一次
    await writeFile(join(dir, 'b.ts'), '别人的改动\n', 'utf-8');

    const res = await undoWriteRound({ capture: cap, entries, after: after.ok ? after.stamps : null });
    expect(res.skipped).toEqual([{ path: 'b.ts', reason: '轮后被再次修改，未覆盖' }]);
    // 关键：文件内容仍是他人的改动，没有被我们覆盖
    expect(await readFile(join(dir, 'b.ts'), 'utf-8')).toBe('别人的改动\n');
    // 有没退成的就不能报「全部成功」
    expect(res.ok).toBe(false);
  });

  it('.git 内部与 node_modules 即使出现在账本里也不得动', async () => {
    const cap: RoundCapture = {
      roundId: 'r4',
      projectPath: dir,
      baseCommit: null,
      before: [],
      backups: {},
      unavailableReason: null,
    };
    const entries: LedgerEntry[] = [
      { path: '.git/config', changeKind: 'created', dirtyBefore: false, backupRel: null },
      { path: 'node_modules/x.js', changeKind: 'created', dirtyBefore: false, backupRel: null },
    ];
    const res = await undoWriteRound({ capture: cap, entries, after: null });
    expect(res.skipped.map((s) => s.path)).toEqual(['.git/config', 'node_modules/x.js']);
    expect(res.removed).toEqual([]);
  });

  it('非 git 仓库：整轮标为不可撤销，而不是等用户点了才失败', async () => {
    // 这个临时目录没有 init，snapshotWorkspace 会失败
    const plain = await mkdtemp(join(tmpdir(), 'zh-ledger-plain-'));
    try {
      const cap = await beginWriteRound({ projectPath: plain, roundId: 'r5' });
      expect(cap.unavailableReason).not.toBeNull();
      expect(cap.baseCommit).toBeNull();
      // 仍然要能记账（界面据此说清「这一轮退不回去」）
              expect(shouldRecordRound(cap, [])).toBe(true);
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it('removeRoundBackup 清掉备份目录且不抛错', async () => {
    await writeFile(join(dir, 'c.ts'), 'x\n', 'utf-8');
    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'r6', snapshot: before });
    // 先确认备份真的落在盘上，否则「清掉之后读不到」这条断言恒成立、测了个寂寞
    const backupName = cap.backups['c.ts'];
    expect(backupName).toBeDefined();
    expect(await readFile(join(dir, LEDGER_ROOT, 'r6', 'files', backupName!), 'utf-8')).toBe('x\n');

    await removeRoundBackup(dir, 'r6');
    await expect(readFile(join(dir, LEDGER_ROOT, 'r6', 'files', backupName!), 'utf-8')).rejects.toThrow();
  });
});

// ───────────────────────── 文件类型矩阵 ─────────────────────────

/**
 * 账本建立在「一条记录就是一个可字节读写的普通文件」上，这个前提在真实工作区
 * 里经常不成立。2026-12-06 的整轮退不回去，就是快照用 `stat` 跟随了软链、
 * 备份又拿目录去 `copyFile`（`ENOTSUP`）造成的。
 *
 * 这一组用例把「每种类型会发生什么」钉死成断言：不是所有类型都能退回去，
 * 但**必须**做到「不抛、不挂、只跳过那一个文件、其余文件照常退」。
 */
describe('文件类型矩阵：非普通文件只跳过自己，不拖垮整轮', () => {
  let dir: string;

  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      cwd: dir,
      stdio: 'ignore',
    });
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'zh-ledger-kinds-'));
    git('init', '-q');
    await writeFile(join(dir, '.gitignore'), '.zhshield/\n', 'utf-8');
    git('add', '-A');
    git('commit', '-qm', 'init');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('符号链接：不进备份，也不让同轮的普通文件失去撤销能力', async () => {
    await writeFile(join(dir, 'plain.ts'), 'orig\n', 'utf-8');
    await mkdir(join(dir, 'target'), { recursive: true });
    await symlink('target', join(dir, 'linkdir'));

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'k1', snapshot: before });

    // 整轮仍然是可撤销的 —— 这是 2026-12-06 那次事故的核心判据
    expect(cap.unavailableReason).toBeNull();
    // 软链单独进 skipped，且原因说得清「它是什么」
    expect(cap.skipped?.map((s) => s.path)).toEqual(['linkdir']);
    expect(cap.skipped?.[0]?.reason).toContain('符号链接');
    // 普通文件照常备份
    expect(cap.backups['plain.ts']).toBeDefined();

    await writeFile(join(dir, 'plain.ts'), 'agent\n', 'utf-8');
    const after = await snapshotWorkspace(dir);
    const entries = collectLedgerEntries(cap, after.ok ? after.stamps : []);
    const res = await undoWriteRound({ capture: cap, entries, after: after.ok ? after.stamps : null });

    expect(res.restored).toEqual(['plain.ts']);
    expect(await readFile(join(dir, 'plain.ts'), 'utf-8')).toBe('orig\n');
    // 软链本身没有被撤销动作碰过
    expect((await stat(join(dir, 'linkdir'))).isDirectory()).toBe(true);
  });

  it('嵌套 git 仓库（目录）：同样只跳过自己，并提示用户加 .gitignore', async () => {
    await writeFile(join(dir, 'plain.ts'), 'orig\n', 'utf-8');
    await mkdir(join(dir, 'inner'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: join(dir, 'inner'), stdio: 'ignore' });
    await writeFile(join(dir, 'inner/x.txt'), 'x\n', 'utf-8');

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'k2', snapshot: before });

    expect(cap.unavailableReason).toBeNull();
    expect(cap.skipped?.map((s) => s.path)).toEqual(['inner']);
    expect(cap.skipped?.[0]?.reason).toContain('嵌套仓库');
    expect(cap.backups['plain.ts']).toBeDefined();
  });

  it('二进制文件：撤销按字节还原，而不是按 utf-8 往返（那样必然损坏）', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
    await writeFile(join(dir, 'pic.png'), bytes);
    git('add', '-A');
    git('commit', '-qm', 'add png');

    // 轮前脏（用户改过），撤销必须回到**轮前那份字节**
    const dirty = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    await writeFile(join(dir, 'pic.png'), dirty);

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'k3', snapshot: before });
    expect(cap.unavailableReason).toBeNull();
    expect(cap.backups['pic.png']).toBeDefined();

    // Agent 覆盖成另一份二进制
    await writeFile(join(dir, 'pic.png'), Buffer.from([0x00, 0x11, 0x22, 0x33]));
    const after = await snapshotWorkspace(dir);
    const entries = collectLedgerEntries(cap, after.ok ? after.stamps : []);
    const res = await undoWriteRound({ capture: cap, entries, after: after.ok ? after.stamps : null });

    expect(res.restored).toEqual(['pic.png']);
    const back = await readFile(join(dir, 'pic.png'));
    expect(Buffer.compare(back, dirty)).toBe(0);
  });

  it('轮前干净、被改成二进制：从 base_commit 取回的是原始字节', async () => {
    const original = Buffer.from([0x00, 0x01, 0x02, 0x00, 0xff]);
    await writeFile(join(dir, 'bin.dat'), original);
    git('add', '-A');
    git('commit', '-qm', 'add bin');

    const before = await snapshotWorkspace(dir);
    const cap = await beginWriteRound({ projectPath: dir, roundId: 'k4', snapshot: before });

    await writeFile(join(dir, 'bin.dat'), Buffer.from([0x09, 0x09, 0x09]));
    const after = await snapshotWorkspace(dir);
    const entries = collectLedgerEntries(cap, after.ok ? after.stamps : []);
    const res = await undoWriteRound({ capture: cap, entries, after: after.ok ? after.stamps : null });

    expect(res.restored).toEqual(['bin.dat']);
    expect(Buffer.compare(await readFile(join(dir, 'bin.dat')), original)).toBe(0);
  });

  it('备份目录与工具 store 目录不进快照（源头排除，不依赖用户 .gitignore）', async () => {
    await mkdir(join(dir, '.pnpm-store/v11/projects'), { recursive: true });
    await writeFile(join(dir, '.pnpm-store/v11/index.db'), 'db', 'utf-8');
    await symlink('../..', join(dir, '.pnpm-store/v11/projects/hash'));
    await mkdir(join(dir, '.zhshield/chat-ledgers/r/files'), { recursive: true });
    await writeFile(join(dir, '.zhshield/chat-ledgers/r/files/b'), 'x', 'utf-8');
    await writeFile(join(dir, 'real.ts'), 'x\n', 'utf-8');

    const snap = await snapshotWorkspace(dir);
    expect(snap.ok).toBe(true);
    const paths = snap.ok ? snap.stamps.map((s) => s.path) : [];
    // 两种目录都被 git 层的 exclude pathspec 挡掉，连"看见"都不会
    expect(paths).toEqual(['real.ts']);
  });
});
