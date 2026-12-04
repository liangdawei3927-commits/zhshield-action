/**
 * 档案写入层：真实临时目录，不 mock fs。
 *
 * 要验证的恰好是“磁盘上发生了什么”：备份有没有、索引有没有插对月、
 * 并发确认会不会互相覆盖、结果回填会不会改错条目。这些用内存假实现测不出来。
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  writeProfileProposal,
  writeResultProposal,
  type ProfileWritePaths,
} from '../../electron/ipc/staff-profile-write';
import type { ProfileEntryProposal, ResultProposal } from '../agent-chat/chat-profile';

const INDEX_SEED = [
  '# 判断日志索引',
  '',
  '## 2026-12',
  '',
  '- 12-01 `old` 旧条目 → judgment-log#2026-12-01-old 【回溯】',
  '',
].join('\n');

const LOG_SEED = [
  '# 判断日志',
  '',
  '### 2026-12-01 · 旧条目',
  '',
  '- 场景：旧条目',
  '- 判断：旧判断',
  '- 依据：旧依据',
  '- 前提：待回填',
  '- 预测：旧预测',
  '- 结果：待回填',
  '- 标签：old',
  '- ID：2026-12-01-old',
  '- origin: user',
  '',
].join('\n');

interface Fixture extends ProfileWritePaths {
  cleanup: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

async function setup(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'zh-profile-'));
  const profileDir = join(root, 'profile');
  await mkdir(profileDir, { recursive: true });
  const paths: ProfileWritePaths = {
    root,
    index: join(root, 'index.md'),
    judgmentLog: join(profileDir, 'judgment-log.md'),
  };
  await writeFile(paths.index, INDEX_SEED, 'utf8');
  await writeFile(paths.judgmentLog, LOG_SEED, 'utf8');
  const cleanup = () => rm(root, { recursive: true, force: true });
  cleanups.push(cleanup);
  return { ...paths, cleanup };
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((fn) => fn()));
});

function proposal(over: Partial<ProfileEntryProposal> = {}): ProfileEntryProposal {
  return {
    kind: 'profile',
    messageId: '42',
    date: '2026-12-04',
    scene: '要不要现在返工',
    judgment: '先收尾，再做新的',
    prediction: '两周内返工成本低于切换成本',
    evidence: '用户亲口说手上的活没收完',
    tag: 'finish-first',
    entryId: '2026-12-04-finish-first',
    ...over,
  };
}

describe('写入档案条目', () => {
  it('日志与索引同步落盘，并留下备份与审计', async () => {
    const fx = await setup();
    const result = await writeProfileProposal(proposal(), fx);
    expect(result.ok).toBe(true);

    const log = await readFile(fx.judgmentLog, 'utf8');
    expect(log).toContain('### 2026-12-04 · 要不要现在返工');
    expect(log).toContain('- 预测：两周内返工成本低于切换成本');
    expect(log).toContain('- ID：2026-12-04-finish-first');
    expect(log).toContain('- 结果：待回填');

    const index = await readFile(fx.index, 'utf8');
    expect(index).toContain('- 12-04 `finish-first` 先收尾，再做新的');
    expect(index).toContain('judgment-log#2026-12-04-finish-first');

    const rootFiles = await readdir(fx.root);
    expect(rootFiles.some((f) => f.startsWith('index.md.bak-'))).toBe(true);
    const profileFiles = await readdir(join(fx.root, 'profile'));
    expect(profileFiles.some((f) => f.startsWith('judgment-log.md.bak-'))).toBe(true);

    const audit = await readFile(join(fx.root, 'audit.log'), 'utf8');
    expect(audit).toContain('"action":"profile.write"');
    expect(audit).toContain('2026-12-04-finish-first');
  });

  it('重复 ID 拒绝覆盖，档案一个字节都不变', async () => {
    const fx = await setup();
    await writeProfileProposal(proposal(), fx);
    const beforeLog = await readFile(fx.judgmentLog, 'utf8');
    const beforeIndex = await readFile(fx.index, 'utf8');

    const duplicate = await writeProfileProposal(proposal({ messageId: '43' }), fx);
    expect(duplicate).toMatchObject({ ok: false, error: expect.stringContaining('已存在') });
    expect(await readFile(fx.judgmentLog, 'utf8')).toBe(beforeLog);
    expect(await readFile(fx.index, 'utf8')).toBe(beforeIndex);
  });

  it('并发确认不同条目：串行锁保证两条都在，不互相覆盖', async () => {
    const fx = await setup();
    const [a, b] = await Promise.all([
      writeProfileProposal(proposal(), fx),
      writeProfileProposal(proposal({ tag: 'ship-first', entryId: '2026-12-04-ship-first' }), fx),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const log = await readFile(fx.judgmentLog, 'utf8');
    expect(log).toContain('- ID：2026-12-04-finish-first');
    expect(log).toContain('- ID：2026-12-04-ship-first');
    const index = await readFile(fx.index, 'utf8');
    expect(index).toContain('judgment-log#2026-12-04-finish-first');
    expect(index).toContain('judgment-log#2026-12-04-ship-first');
  });

  it('目录只读导致备份失败时整体拒绝，日志与索引一个字节都不变', async () => {
    const fx = await setup();
    const beforeLog = await readFile(fx.judgmentLog, 'utf8');
    const beforeIndex = await readFile(fx.index, 'utf8');

    await chmod(fx.root, 0o555);
    try {
      const result = await writeProfileProposal(proposal(), fx);
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining('备份') });
    } finally {
      await chmod(fx.root, 0o755);
    }

    expect(await readFile(fx.judgmentLog, 'utf8')).toBe(beforeLog);
    expect(await readFile(fx.index, 'utf8')).toBe(beforeIndex);
  });
});

describe('回填结果', () => {
  function result(over: Partial<ResultProposal> = {}): ResultProposal {
    return {
      kind: 'result',
      messageId: '77',
      entryId: '2026-12-01-old',
      result: '没有返工，三个月后仍在用',
      evidence: '三个月后的会话记录',
      ...over,
    };
  }

  it('只改目标条目并补证据，审计留痕', async () => {
    const fx = await setup();
    const written = await writeResultProposal(result(), fx);
    expect(written.ok).toBe(true);

    const log = await readFile(fx.judgmentLog, 'utf8');
    expect(log).toContain('- 结果：没有返工，三个月后仍在用');
    expect(log).toContain('- 证据：三个月后的会话记录');
    // 预测没有被动过
    expect(log).toContain('- 预测：旧预测');

    const audit = await readFile(join(fx.root, 'audit.log'), 'utf8');
    expect(audit).toContain('"action":"result.write"');
  });

  it('已有结果的条目拒绝覆盖', async () => {
    const fx = await setup();
    await writeResultProposal(result(), fx);
    const twice = await writeResultProposal(result({ result: '改口了' }), fx);
    expect(twice).toMatchObject({ ok: false, error: expect.stringContaining('已有结果') });
  });

  it('条目不存在时不写文件', async () => {
    const fx = await setup();
    const before = await readFile(fx.judgmentLog, 'utf8');
    const missing = await writeResultProposal(result({ entryId: '2026-12-01-nope' }), fx);
    expect(missing).toMatchObject({ ok: false, error: expect.stringContaining('不存在') });
    expect(await readFile(fx.judgmentLog, 'utf8')).toBe(before);
  });

  it('正文文件缺失时拒绝回填，且不创建空日志', async () => {
    const fx = await setup();
    await rm(fx.judgmentLog);
    const missing = await writeResultProposal(result(), fx);
    expect(missing).toMatchObject({ ok: false, error: expect.stringContaining('不存在') });
    expect(existsSync(fx.judgmentLog)).toBe(false);
  });
});
