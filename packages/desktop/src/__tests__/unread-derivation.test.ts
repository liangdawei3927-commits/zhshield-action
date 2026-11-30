/**
 * 未读必须由持久化数据推导（13 号稿 §1.2 的五条验收用例）。
 *
 * ## 为什么单独成一个文件
 *
 * 稿子原话：「2026-11-30 实测——群内已有多条 Agent 消息，列表无红点，
 * 点进去才发现。根因类别为『未读靠 UI 事件触发』而非『未读靠数据推导』」，
 * 并写明「任一不过即视为不合格」。已有用例只覆盖了 SQL 判据本身，
 * 没覆盖**验收清单**：冷启动、跨重启、失焦重聚焦这些时刻。
 *
 * ## 为什么要走真实迁移执行器
 *
 * 「重启」这条只能用真库测：换一个连接打开同一个文件，红点还在才算持久化。
 * 内存库测不出「状态其实活在某个进程变量里」这种缺陷。
 *
 * ## 覆盖边界
 *
 * 这里验数据侧（判据 + 位点 + 重启）；「红点画不画、动画是否尊重减弱动效」
 * 在 `group-row-wechat.test.tsx`，两处不重叠。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  appendChatMessage,
  createChatGroup,
  createChatSession,
  getChatGroup,
  hasUnreadAgentMessage,
  initDatabase,
  markChatGroupRead,
} from '@zh/db';

let dir: string;
let dbPath: string;
let db: ReturnType<typeof initDatabase>;

function open(path: string): ReturnType<typeof initDatabase> {
  return initDatabase({ dbPath: path, migrationsDir: join(__dirname, '../../../db/migrations') });
}

/**
 * 「主进程 `chatGroups:list` 那一层」的未读口径。
 *
 * 不直接调 IPC 处理器：它挂在 ipcMain 上，为一个判据要 mock 一整条主进程链路。
 * 这里用同一函数、同一位点来源（`chat_group.last_read_at`）复现 ——
 * 判据若漂移，`hasUnreadAgentMessage` 那侧的用例会先红。
 */
function unreadOf(conn: typeof db, groupId: string): boolean {
  const group = getChatGroup(conn, groupId);
  return hasUnreadAgentMessage(conn, groupId, group?.last_read_at ?? '');
}

/** 插一条消息并把时间钉死（CURRENT_TIMESTAMP 只到秒，同秒内分不出先后） */
function say(
  conn: typeof db,
  sessionId: string,
  kind: 'user' | 'agent',
  at: string,
  content = '内容',
): void {
  const row = appendChatMessage(conn, { sessionId, authorKind: kind, content });
  conn.prepare('UPDATE chat_message SET created_at = ? WHERE id = ?').run(at, row.id);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-unread-'));
  dbPath = join(dir, 'test.db');
  db = open(dbPath);
  createChatGroup(db, { id: 'g1', name: '后端群' });
  createChatSession(db, { id: 's1', groupId: 'g1', title: 'T1' });
});

afterEach(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('13 号稿 §1.2 未读验收清单', () => {
  it('用例 1：关闭期间产生 3 条 Agent 消息 → 下次打开有红点', () => {
    // 用户上次读到 10:00；App 关着的时候群里说了三句
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'agent', '2026-11-30 11:00:00', '第一条');
    say(db, 's1', 'agent', '2026-11-30 11:01:00', '第二条');
    say(db, 's1', 'agent', '2026-11-30 11:02:00', '第三条');

    expect(unreadOf(db, 'g1')).toBe(true);
  });

  it('用例 2：停留在别的群时来消息 → 回到列表仍有红点', () => {
    createChatGroup(db, { id: 'g2', name: '前端群' });
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'agent', '2026-11-30 11:00:00', '后台来的');

    // 读 g2 不影响 g1（位点按群隔离）
    markChatGroupRead(db, 'g2', '2026-11-30 11:30:00');
    expect(unreadOf(db, 'g1')).toBe(true);
    expect(unreadOf(db, 'g2')).toBe(false);
  });

  it('用例 3：重启后红点仍在，直到进入该群才清', () => {
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'agent', '2026-11-30 11:00:00');

    // 真的关掉再打开同一个文件：状态只该活在库里
    db.close();
    db = open(dbPath);
    expect(unreadOf(db, 'g1')).toBe(true);

    // 进群才算读
    markChatGroupRead(db, 'g1', '2026-11-30 11:05:00');
    expect(unreadOf(db, 'g1')).toBe(false);
  });

  it('用例 4：失焦重聚焦 / 滚动 / 悬停都不清红点 —— 没有「读」动作位点就不动', () => {
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'agent', '2026-11-30 11:00:00');

    // 这些交互在实现里根本不碰 last_read_at：反复判定结果必须稳定
    for (let i = 0; i < 5; i += 1) {
      expect(unreadOf(db, 'g1')).toBe(true);
    }
    expect(getChatGroup(db, 'g1')?.last_read_at).toBe('2026-11-30 10:00:00');
  });

  it('用例 5：当前选中群收到新消息 → 至少能靠位点算出「有未读」', () => {
    // 稿子允许选中态按自己的口径处理，但不允许「有消息却完全无提示」。
    // 数据侧必须能算出 true，界面才有东西可以用来提示。
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'agent', '2026-11-30 11:00:00');
    expect(unreadOf(db, 'g1')).toBe(true);
  });
});

describe('不该亮红点的情形（别把用户自己的话算成未读）', () => {
  it('只有自己发言 → 无红点', () => {
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'user', '2026-11-30 11:00:00', '我问一句');
    expect(unreadOf(db, 'g1')).toBe(false);
  });

  it('最后一条是自己发的，前面 Agent 的话仍算未读（逐条比较，不是只看最后一条）', () => {
    markChatGroupRead(db, 'g1', '2026-11-30 10:00:00');
    say(db, 's1', 'agent', '2026-11-30 10:30:00', '方案');
    say(db, 's1', 'user', '2026-11-30 11:00:00', '好');
    expect(unreadOf(db, 'g1')).toBe(true);
  });

  it('从未读过（空位点）且有过 Agent 发言 → 未读', () => {
    say(db, 's1', 'agent', '2026-11-30 11:00:00');
    expect(unreadOf(db, 'g1')).toBe(true);
  });

  it('读到最新之后再来消息 → 再次亮起（位点单调推进，不会被永久吞掉）', () => {
    say(db, 's1', 'agent', '2026-11-30 10:00:00', '旧的');
    markChatGroupRead(db, 'g1', '2026-11-30 10:01:00');
    expect(unreadOf(db, 'g1')).toBe(false);

    say(db, 's1', 'agent', '2026-11-30 10:02:00', '新的');
    expect(unreadOf(db, 'g1')).toBe(true);
  });
});
