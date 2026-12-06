/**
 * 注入留痕（17 号稿 §C.5「必须留痕」）。
 *
 * ## 为什么这条不能只靠人工检查
 *
 * 留痕是**审计设施**：它出错时不会有人报障，因为界面上什么都没变。
 * 而它唯一的价值恰恰是「事后能回答参谋当时看到了什么」——等到真需要查
 * 的时候，才发现日志里只有条数没有内容，或者压根没写，那就白记了。
 *
 * 所以这里锁三件事：内容真的写进去了、失败不打断业务、超限会轮转。
 *
 * 24 号稿起这些函数一律异步（`no-fs-sync` 门禁要求主进程 0 处同步 IO）。
 * 断言内容一字未改，改的只是「等它写完」。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hoisted = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => (key === 'userData' ? hoisted.userData : hoisted.userData),
  },
}));

import {
  logInjection,
  staffRoundOpts,
  chiefOfStaffDir,
  archivePaths,
} from '../../electron/ipc/staff-session-opts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-injection-'));
  hoisted.userData = dir;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function logPath(): Promise<string> {
  return join(await chiefOfStaffDir(), 'injection.log');
}

describe('logInjection', () => {
  it('把注入内容本身写进日志，而不只是条数', async () => {
    await logInjection('- 11-09 门禁不兼巡检', { sessionId: 's1' });

    const text = readFileSync(await logPath(), 'utf8');
    // 内容必须在：只记「注入了 1 条」答不了「它当时为什么这么判」
    expect(text).toContain('- 11-09 门禁不兼巡检');
    expect(text).toContain('session=s1');
  });

  it('空档案也留一条，标明是空的而不是漏记', async () => {
    await logInjection('');
    const text = readFileSync(await logPath(), 'utf8');
    // 「没写日志」与「当时没有档案」是两件事，事后必须能区分
    expect(text).toContain('档案缺失或索引为空');
  });

  it('S4：态势段一并入日志，能回答「参谋为什么知道项目分数」', async () => {
    await logInjection('- 11-09 一条判断', {
      sessionId: 's9',
      situation: '- 项目：智汇码盾\n- 评分：78（B）',
    });
    const text = readFileSync(await logPath(), 'utf8');
    expect(text).toContain('situation=');
    expect(text).toContain('--- 态势');
    expect(text).toContain('评分：78');
  });

  it('S4：没有态势时头部写「无」，与漏记可区分', async () => {
    await logInjection('索引内容', { sessionId: 's10' });
    const text = readFileSync(await logPath(), 'utf8');
    expect(text).toContain('situation=无');
    expect(text).not.toContain('--- 态势');
  });

  it('多条按追加写，不覆盖前一条', async () => {
    await logInjection('第一条');
    await logInjection('第二条');
    const text = readFileSync(await logPath(), 'utf8');
    expect(text).toContain('第一条');
    expect(text).toContain('第二条');
  });

  it('超过 2MB 轮转到 .1，只留上一份', async () => {
    // 先塞一个超限的旧日志
    await logInjection('x'.repeat(1024));
    const file = await logPath();
    const big = 'y'.repeat(2 * 1024 * 1024 + 1);
    writeFileSync(file, big, 'utf8');

    await logInjection('轮转之后的新内容');

    expect(existsSync(`${file}.1`)).toBe(true);
    const fresh = readFileSync(file, 'utf8');
    expect(fresh).toContain('轮转之后的新内容');
    // 新文件里不该再含那一大坨
    expect(fresh.length).toBeLessThan(10_000);
  });

  it('目录不可写时不抛错（审计失败不打断业务）', async () => {
    hoisted.userData = '/dev/null/definitely-not-writable';
    // 异步的「不抛错」断言必须 await：否则 reject 会逃逸成未处理拒绝，
    // 测试绿着而运行时报错
    await expect(logInjection('任意内容')).resolves.toBeUndefined();
  });
});

describe('staffRoundOpts：留痕与会话关联', () => {
  // 2026-12-04 复核：调用点曾只传正文，日志每行 `session=-`，事后无法
  // 回答「这条注入属于哪次会话」。留痕的价值一半在内容，一半在归属。
  it('参谋轮次把 sessionId 写进 injection.log', async () => {
    const opts = await staffRoundOpts(null as never, true, 'session-42');
    expect(opts.memoryBlock).toBe('');
    expect(readFileSync(await logPath(), 'utf8')).toContain('session=session-42');
  });

  it('群聊轮次返回空对象且不写档案日志', async () => {
    const opts = await staffRoundOpts(null as never, false, 'session-42');
    expect(opts).toEqual({});
    expect(existsSync(await logPath())).toBe(false);
  });
});

describe('archivePaths：路径的单一来源', () => {
  it('所有档案文件都在同一个根下，不会各自拼到别处', async () => {
    const p = await archivePaths();
    // 这条锁的是 2026-12-01 那次排查的根因：index / injection.log / profile
    // 曾由三处各写各的，任一处写错都不会报错，只会静默读不到。
    expect(p.index).toBe(join(p.root, 'index.md'));
    expect(p.injectionLog).toBe(join(p.root, 'injection.log'));
    expect(p.profileDir).toBe(join(p.root, 'profile'));
    expect(p.root).toBe(await chiefOfStaffDir());
  });

  it('logInjection 真的写到 archivePaths 声明的位置', async () => {
    await logInjection('定位一致性');
    // 断言而不是假设：两处若各拼一个路径，测试会在这里失败，
    // 而不是等到某天用户问「为什么日志里什么都没有」
    const p = await archivePaths();
    expect(readFileSync(p.injectionLog, 'utf8')).toContain('定位一致性');
  });
});
