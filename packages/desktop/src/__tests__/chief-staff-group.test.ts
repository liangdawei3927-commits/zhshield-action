/**
 * `ensureStaffGroup` 的幂等与人格隔离（17 号稿 §C.9 T2 / T3）。
 *
 * ## 为什么 T3 必须存在
 *
 * `syncProviders` 会用 `BUILTIN_AGENTS` 的模板覆盖成员的 name / duty /
 * systemPrompt / role。参谋的人格是档案，不是 DeepSeek 那条通用群聊模板。
 * 一旦走错路径，参谋的人格会在**建群那一瞬间**被换掉，而且界面上
 * 看起来一切正常——用户只会觉得「这个参谋说话怎么跟别人一样」。
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/zh-test-userdata' } }));

import { initDatabase } from '@zh/db';
import { listChatGroupMembers, getStaffGroup } from '@zh/db';
import {
  ensureStaffGroup,
  isStaffGroupId,
  STAFF_DUTY,
  STAFF_GREETING,
  STAFF_GROUP_ID,
  STAFF_MODEL_ANSWER,
  STAFF_SYSTEM_PROMPT,
} from '../../electron/ipc/staff-group';

let dir: string;
let db: ReturnType<typeof initDatabase>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'zh-staff-ensure-'));
  db = initDatabase({
    dbPath: join(dir, 'test.db'),
    migrationsDir: join(__dirname, '../../../db/migrations'),
  });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('ensureStaffGroup（§C.2 / T2）', () => {
  it('连续调用两次只产生一个群、一个成员', () => {
    const a = ensureStaffGroup(db);
    const b = ensureStaffGroup(db);

    expect(a.id).toBe(b.id);
    expect(a.id).toBe(STAFF_GROUP_ID);
    expect(listChatGroupMembers(db, a.id)).toHaveLength(1);
  });

  it('第二次调用不修改已有字段（用户可能手工改过人格）', () => {
    const first = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET duty = ? WHERE group_id = ?').run(
      '用户自己改过的职责',
      first.id,
    );

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, first.id);
    expect(member?.duty).toBe('用户自己改过的职责');
  });

  it('建出来的是 staff 群，且不属于任何项目', () => {
    const g = ensureStaffGroup(db);
    expect(g.kind).toBe('staff');
    expect(g.project_id).toBeNull();
    expect(getStaffGroup(db)?.id).toBe(g.id);
  });
});

describe('参谋成员的人格与角色（T3 / T6）', () => {
  it('systemPrompt 不是 BUILTIN_AGENTS 里 deepseek 那条群聊模板', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    // deepseek 的内置模板以「你正在一个多模型群聊里」开头。参谋不该有这句：
    // 它不是在群里跟别的模型辩论，它是在跟一个人讲判断。
    expect(member?.system_prompt).not.toContain('你正在一个多模型群聊里');
    expect(member?.system_prompt).toContain('参谋');
  });

  it('角色是 advisor，且提示词明确要求「判断时没有依据就说没有」', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    expect(member?.role).toBe('advisor');
    // 「不编出处」这条必须留着——它是 12-01「引着假出处自信地答反」的对策
    expect(member?.system_prompt).toContain('不要编造出处');
    expect(member?.system_prompt).toContain('档案里没有依据');
  });

  /**
   * 2026-12-04 用户实测：问「现在该做什么」，参谋每轮都回「档案里没有依据」，
   * 一句都聊不下去。根因是 V1–V4 只实现了「深谈/判断」档，16 号稿 §4.1 原本
   * 设计的「闲聊是默认档」整档缺失。
   *
   * 这两条锁住：闲聊档存在，且「没有依据」不许当拒绝聊天的理由。
   */
  it('保留闲聊档：绝大多数对话不要求命中档案', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    expect(member?.system_prompt).toContain('陪他说话');
    expect(member?.system_prompt).toContain('不需要引用档案');
    // 只有「给方案 / 二选一 / 该怎么定」时才切判断档
    expect(member?.system_prompt).toContain('二选一');
  });

  it('禁止把「档案里没有依据」当成万能回话', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    expect(member?.system_prompt).toContain('不要用「档案里没有依据」当作结束对话的理由');
  });
});

describe('isStaffGroupId', () => {
  it('只对参谋群返回 true', () => {
    const staff = ensureStaffGroup(db);
    db.prepare('INSERT INTO chat_group (id, project_id, name, announcement) VALUES (?,?,?,?)').run(
      'p1',
      '/proj',
      '项目群',
      '',
    );

    expect(isStaffGroupId(db, staff.id)).toBe(true);
    expect(isStaffGroupId(db, 'p1')).toBe(false);
    expect(isStaffGroupId(db, null)).toBe(false);
    expect(isStaffGroupId(db, '不存在的群')).toBe(false);
  });
});

/**
 * 两句固定话术，逐字锁死。
 *
 * 从 `staff-group.ts` 引用而不是本地抄一份（24 号稿 R6）：抄一份的话，
 * 改话术时测试要么用旧话术断言新提示词（红得莫名其妙），要么反过来
 * 测试没改、提示词改了却仍然绿——两种都不是我们想要的信号。
 * 「逐字」由**提示词里确实含有这两个串**来保证，而不是由常量本身保证。
 */
const GREETING = STAFF_GREETING;
const MODEL_ANSWER = STAFF_MODEL_ANSWER;

/**
 * 身份说明（2026-12-02 V3）。
 *
 * ## 为什么要推翻 V2 的「如实说明」
 *
 * V2 要求参谋说明自己跑在哪条通道，结果它答出「我是 cursor-model，由
 * cursor-model 开发……通过 DeepSeek 运行时」——两个名字都是从上下文里捡的。
 * 用户裁决：身份问题不再自由发挥，改成两句逐字台词。
 *
 * 这里锁的不只是「有两句话」，还包括**提示词里不能出现那些厂商名**。
 * 写「不要说 DeepSeek」等于把 DeepSeek 塞进模型上下文，是反效果。
 */
describe('参谋的身份说明（V3 固定话术）', () => {
  it('提示词交代了「你是谁 / 怎么说话 / 判断时怎么做 / 不做什么」四块', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    const p = member!.system_prompt!;
    expect(p).toContain('参谋');
    // V5 把「你负责什么」拆成「先分清两件事」+「判断的时候怎么做」：
    // 原来那一块只写了判断，导致模型以为每一轮都要判断
    expect(p).toContain('先分清两件事');
    expect(p).toContain('判断的时候怎么做');
    expect(p).toContain('你不做什么');
  });

  it('两句台词逐字写入，并要求逐字照说', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    const p = member!.system_prompt!;
    expect(p).toContain(GREETING);
    expect(p).toContain(MODEL_ANSWER);
    expect(p).toContain('逐字不改');
  });

  it('打招呼与「谁开发的」都走第一句；问底层模型走第二句', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    const p = member!.system_prompt!;
    expect(p).toContain('谁做的你');
    expect(p).toContain('底层是什么');
    expect(p).toContain('哪家大模型');
    // 不能只列三个死问法，否则换个说法它就自由发挥
    expect(p).toContain('任何同类问法');
  });

  it('不再让参谋自由说明通道 —— 那是「通过 DeepSeek 运行时」的病根', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    const p = member!.system_prompt!;
    expect(p).not.toContain('我跑在 X 通道上');
    expect(p).not.toContain('具体型号由你的配置决定');
    expect(p).not.toContain('设置里看到当前值');
  });

  it('提示词本身不出现任何厂商名 / 模型名 —— 否定式列举也是污染', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    const p = member!.system_prompt!;
    // 模型会从上下文里捡这些词当自己的名字；写「不要说 X」同样会把 X 喂给它
    for (const word of ['DeepSeek', 'Claude', 'cursor-model', 'cursor']) {
      expect(p, word).not.toContain(word);
    }
  });

  it('开场走第一句台词，但仍要问这次想聊什么', () => {
    const [member] = listChatGroupMembers(db, ensureStaffGroup(db).id);
    const p = member!.system_prompt!;
    expect(p).toContain('打招呼');
    expect(p).toContain('问他这次想聊什么');
    expect(p).not.toContain('说明你是谁');
  });
});

/**
 * 老用户升级：只升级「没动过」的那一份。
 *
 * V2 样本是从真机数据库只读导出的 758 字原文（见 fixtures），不是照着源码抄的。
 * 这一点很重要：锚点若与真库差一个字，老机器就永远升不到新提示词，而用户
 * 只会看到「我升级了，参谋还是那副德行」。
 */
describe('旧提示词升级', () => {
  const V1 =
    '你是对方的常驻参谋。你只谈判断，不代他动手：不写代码、不改文件、不运行会写盘的命令。' +
    '你手上有一份关于他的档案，用它的方式见每轮注入的记忆片段。' +
    '判断要有依据，依据不足时直接说「档案里没有依据」，不要用常识补充。';
  const V2_REAL = readFileSync(join(__dirname, 'fixtures/staff-prompt-v2.txt'), 'utf8');
  // 真机上的 V3 坏版（786 字）：固定话术已写进去，但否定式列举把 cursor-model
  // 喂给了模型。它是这次「重启还是不行」的直接原因 —— 旧判据不认它。
  const V3_BROKEN_REAL = readFileSync(join(__dirname, 'fixtures/staff-prompt-v3-broken.txt'), 'utf8');
  // 真机上的 V4（775 字，24 号稿 R6 交付版）：话术已改成「个人档案」，
  // 但仍带着「依据不足就说没有依据」那条——用户实测「一句都聊不下去」，
  // 就是这一版。V5 必须认得它，否则存量机器升不上来。
  const V4_REAL = readFileSync(join(__dirname, 'fixtures/staff-prompt-v4.txt'), 'utf8');
  // 真机上的 V5（1130 字，恢复闲聊档那版）：用户 12-06 质询「说个功能接不上、
  // 不知道是什么项目」，指向的正是它里面「你看不到他的项目」那一句。
  // V6 删掉该句并接上态势卡，本锚点让存量机器升得上来。
  const V5_REAL = readFileSync(join(__dirname, 'fixtures/staff-prompt-v5.txt'), 'utf8');
  // V6（1329 字，态势卡版）：S1 交付后装上的机器躺着的那版。它没有拟令出口；
  // V7 加上 ORDER 段落，本锚点让停在 V6 的机器升得上来。
  const V6_REAL = readFileSync(join(__dirname, 'fixtures/staff-prompt-v6.txt'), 'utf8');

  it('库里是 V1 → 升级到当前版', () => {
    const g = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(V1, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toBe(V1);
    expect(member?.system_prompt).toContain(GREETING);
  });

  it('库里是真机上的 V2（截图里乱答的那一版）→ 升级到固定话术', () => {
    expect(V2_REAL).toHaveLength(758);
    expect(V2_REAL).toContain('我跑在 X 通道上');

    const g = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(V2_REAL, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toBe(V2_REAL);
    expect(member?.system_prompt).toContain(GREETING);
    expect(member?.system_prompt).toContain(MODEL_ANSWER);
    expect(member?.system_prompt).not.toContain('我跑在 X 通道上');
  });

  it('库里是真机上的 V3 坏版（重启后仍自称 cursor-model 那版）→ 升级', () => {
    expect(V3_BROKEN_REAL).toHaveLength(786);
    // 断言历史夹具要用**当年的原话**，不能用会跟着改的 `GREETING` 常量：
    // R6 把话术从「知识库」改成「个人档案」之后，用常量断言会让这条
    // 「历史样本没被篡改」的保护静默失效（甚至反过来拦下正当的话术更新）
    expect(V3_BROKEN_REAL).toContain('配有独立的知识库和记忆能力');
    expect(V3_BROKEN_REAL).toContain('cursor-model');

    const g = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(
      V3_BROKEN_REAL,
      g.id,
    );

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toBe(V3_BROKEN_REAL);
    // 关键：坏版里那句否定式列举必须消失，否则模型还会从上下文捡名字
    expect(member?.system_prompt).not.toContain('cursor-model');
    expect(member?.system_prompt).not.toContain('DeepSeek');
    expect(member?.system_prompt).toContain(GREETING);
    expect(member?.system_prompt).toContain(MODEL_ANSWER);
  });

  it('库里是真机上的 V4（一句都聊不下去的那版）→ 升级到会话档', () => {
    expect(V4_REAL).toHaveLength(774);
    // 用当年的原话断言历史样本没被篡改，不用会跟着改的常量
    expect(V4_REAL).toContain('依据不足时直接说「档案里没有依据」');
    expect(V4_REAL).toContain('有一份专门记录你判断习惯的个人档案');

    const g = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(V4_REAL, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toBe(V4_REAL);
    // V5 的两个核心：恢复闲聊档、禁止把「没有依据」当万能回话
    expect(member?.system_prompt).toContain('陪他说话');
    expect(member?.system_prompt).toContain('不要用「档案里没有依据」当作结束对话的理由');
  });

  it('库里是真机上的 V5（说个功能接不上那版）→ 升级到 V6（接手态势卡）', () => {
    expect(V5_REAL).toHaveLength(1130);
    // 用当年的原话断言历史样本没被篡改：那一句正是用户 12-06 质询的靶心
    expect(V5_REAL).toContain('你看不到他的项目');
    expect(V5_REAL).toContain('陪他说话');

    const g = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(V5_REAL, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toBe(V5_REAL);
    expect(member?.system_prompt).toBe(STAFF_SYSTEM_PROMPT);
    // V6 的核心：推翻「看不到项目」，改成「态势卡里的事实当已知」
    expect(member?.system_prompt).not.toContain('你看不到他的项目');
    expect(member?.system_prompt).toContain('项目态势');
    expect(member?.system_prompt).toContain('加个功能');
  });

  it('库里是真机上的 V6（态势卡版）→ 升级到 V7（带拟令出口）', () => {
    expect(V6_REAL).toHaveLength(1329);
    expect(V6_REAL).toContain('项目态势');
    expect(V6_REAL).not.toContain('ORDER:');

    const g = ensureStaffGroup(db);
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(V6_REAL, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toBe(V6_REAL);
    expect(member?.system_prompt).toBe(STAFF_SYSTEM_PROMPT);
    // V7 的核心：拟令出口
    expect(member?.system_prompt).toContain('ORDER:');
    expect(member?.system_prompt).toContain('拟令');
  });

  it('S4：旧默认 duty「只谈判断」随提示词升级一起换掉（注释承诺过、代码曾没做）', () => {
    const g = ensureStaffGroup(db);
    db.prepare(
      "UPDATE chat_group_member SET system_prompt = ?, duty = '常驻参谋：只谈判断，不代你动手' WHERE group_id = ?",
    ).run(V5_REAL, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).toBe(STAFF_SYSTEM_PROMPT);
    // 话术不得落后于实现：duty 必须反映已交付能力
    expect(member?.duty).toBe(STAFF_DUTY);
    expect(member?.duty).toContain('拟指令');
  });

  it('S4：提示词是旧版但用户改过 duty → 只升提示词、不碰职责', () => {
    const g = ensureStaffGroup(db);
    db.prepare(
      "UPDATE chat_group_member SET system_prompt = ?, duty = '我自己写的职责' WHERE group_id = ?",
    ).run(V5_REAL, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).toBe(STAFF_SYSTEM_PROMPT);
    expect(member?.duty).toBe('我自己写的职责');
  });

  it('用户基于 V2 改过（哪怕只加一个字）→ 原样保留', () => {
    const g = ensureStaffGroup(db);
    const edited = V2_REAL + '\n另外，请叫我老王。';
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(edited, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).toBe(edited);
  });

  it('用户改过（哪怕只加一个字）→ 原样保留', () => {
    const g = ensureStaffGroup(db);
    const edited = V1 + '另外，请叫我老王。';
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(edited, g.id);

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).toBe(edited);
  });

  it('已经是当前版 → 重复启动不会反复重写（幂等）', () => {
    const g = ensureStaffGroup(db);
    const [first] = listChatGroupMembers(db, g.id);
    ensureStaffGroup(db);
    ensureStaffGroup(db);
    const [later] = listChatGroupMembers(db, g.id);
    expect(later?.system_prompt).toBe(first?.system_prompt);
  });
});

/**
 * 清掉上下文里那句错误身份声明（2026-12-02「重启还是不行」的直接原因）。
 *
 * 参谋群只有一个 session，历史每轮都被注入。提示词升到 V3 也没用 —— 模型
 * 看到上下文里的「我是 cursor-model，由 cursor-model 开发」照样复述。
 * 清理必须精确：用户自己发的一律不碰，参谋的正常回答也不碰。
 */
describe('参谋历史里的错误身份声明清理', () => {
  const SESSION = 'chat_test_staff_session';
  const LIE = '你好。顺便把身份说清楚一次：我是 cursor-model，由 cursor-model 开发；';
  const insert = (kind: string, key: string | null, content: string) =>
    db
      .prepare(
        'INSERT INTO chat_message (session_id, author_kind, author_key, content, seq) VALUES (?,?,?,?,?)',
      )
      .run(SESSION, kind, key, content, 1);
  beforeEach(() => {
    // chat_message.session_id 有外键，必须先有父行
    db.prepare('INSERT INTO chat_session (id, title, group_id) VALUES (?,?,?)').run(
      SESSION,
      '测试会话',
      STAFF_GROUP_ID,
    );
  });

  it('参谋自己说的错话会被删掉', () => {
    ensureStaffGroup(db);
    insert('agent', 'chief', LIE);

    ensureStaffGroup(db);

    expect(db.prepare('SELECT count(*) AS n FROM chat_message').get()).toEqual({ n: 0 });
  });

  it('用户消息即使提到同一句话也不删（保护用户数据）', () => {
    ensureStaffGroup(db);
    insert('user', null, '你刚才说「我是 cursor-model，由 cursor-model 开发」，对吗？');

    ensureStaffGroup(db);

    const row = db.prepare('SELECT content FROM chat_message').get() as { content: string };
    expect(row.content).toContain('由 cursor-model 开发');
  });

  it('参谋的正常回答不删：只认精确短语，不认 agent_key', () => {
    ensureStaffGroup(db);
    insert('agent', 'chief', '您好，我是由智汇Agent独立开发的个人参谋。');
    insert('agent', 'other-agent', LIE);

    ensureStaffGroup(db);

    const rows = db.prepare('SELECT author_key, content FROM chat_message ORDER BY id').all() as {
      author_key: string;
      content: string;
    }[];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.content).toContain('智汇Agent独立开发');
    // 别的 agent 说的话不归参谋清理管
    expect(rows[1]?.content).toBe(LIE);
  });

  it('清理是幂等的：反复启动不会报错，也不会误伤新消息', () => {
    ensureStaffGroup(db);
    insert('agent', 'chief', LIE);
    ensureStaffGroup(db);
    insert('agent', 'chief', '您好，我是由智汇Agent独立开发的个人参谋。');
    ensureStaffGroup(db);
    ensureStaffGroup(db);

    const rows = db.prepare('SELECT content FROM chat_message').all() as { content: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toContain('智汇Agent独立开发');
  });
});

/**
 * session 快照同步（2026-12-03「重启还是不行」的根因修复）。
 *
 * ## 为什么模板升了、参谋还在说错话
 *
 * 发送路径读 `chat_agent` 快照，不读 `chat_group_member` 模板。模板升到 V3，
 * 老 session 里的快照仍是 V2；CLI 会话（`agent_session_id` 指向的那条）内部
 * 还固化了 V2 和全部历史。所以同步必须**独立**于模板升级——真库现场就是
 * 「模板已 V3、快照仍 V2」，靠模板升级命中来触发同步永远不会发生。
 */
describe('参谋 session 快照同步', () => {
  const SESSION = 'chat_test_snap_session';
  const V2_REAL = readFileSync(join(__dirname, 'fixtures/staff-prompt-v2.txt'), 'utf8');
  const seedAgent = (
    sessionId: string,
    prompt: string,
    key: string | null,
    agentKey = 'chief',
  ) =>
    db
      .prepare(
        'INSERT INTO chat_agent (session_id, agent_key, provider, name, duty, system_prompt, agent_session_id, role) ' +
          "VALUES (?,?,?,?,?,?,?,'advisor')",
      )
      .run(sessionId, agentKey, 'deepseek', '参谋', '常驻参谋', prompt, key);
  beforeEach(() => {
    ensureStaffGroup(db);
    db.prepare('INSERT INTO chat_session (id, title, group_id) VALUES (?,?,?)').run(
      SESSION,
      '旧会话',
      STAFF_GROUP_ID,
    );
  });
  const readAgent = (sessionId = SESSION) =>
    db
      .prepare('SELECT system_prompt, agent_session_id FROM chat_agent WHERE session_id = ? AND agent_key = ?')
      .get(sessionId, 'chief') as { system_prompt: string; agent_session_id: string | null };

  it('模板已是 V3、快照还是 V2（真库现场）→ 快照拉到 V3，CLI 钥匙作废', () => {
    seedAgent(SESSION, V2_REAL, 'session-old-cli-key');

    ensureStaffGroup(db);

    const row = readAgent();
    expect(row.system_prompt).toContain(GREETING);
    expect(row.system_prompt).not.toContain('我跑在 X 通道上');
    // 钥匙必须作废：CLI 会话内部固化的还是 V2 + 旧历史，只能弃用重开
    expect(row.agent_session_id).toBeNull();
  });

  it('快照是 V3 坏版 → 同样升级并作废钥匙', () => {
    const V3_BROKEN = readFileSync(join(__dirname, 'fixtures/staff-prompt-v3-broken.txt'), 'utf8');
    seedAgent(SESSION, V3_BROKEN, 'session-broken-key');

    ensureStaffGroup(db);

    const row = readAgent();
    expect(row.system_prompt).not.toContain('cursor-model');
    expect(row.agent_session_id).toBeNull();
  });

  it('用户在 session 里单独调过人格 → 快照与钥匙都不碰', () => {
    const edited = V2_REAL + '\n另外，请叫我老王。';
    seedAgent(SESSION, edited, 'session-user-key');

    ensureStaffGroup(db);

    const row = readAgent();
    expect(row.system_prompt).toBe(edited);
    expect(row.agent_session_id).toBe('session-user-key');
  });

  it('其他群的同名旧版 agent 不受影响；已是当前版的幂等', () => {
    db.prepare('INSERT INTO chat_group (id, project_id, name, announcement) VALUES (?,?,?,?)').run(
      'g-other',
      '/proj',
      '项目群',
      '',
    );
    db.prepare('INSERT INTO chat_session (id, title, group_id) VALUES (?,?,?)').run(
      'chat_other',
      '项目会话',
      'g-other',
    );
    seedAgent('chat_other', V2_REAL, 'other-key');
    seedAgent(SESSION, V2_REAL, 'old-key');

    ensureStaffGroup(db);
    ensureStaffGroup(db);

    const other = readAgent('chat_other');
    expect(other.system_prompt).toBe(V2_REAL);
    expect(other.agent_session_id).toBe('other-key');

    const staff = readAgent();
    expect(staff.system_prompt).toContain(GREETING);
    expect(staff.agent_session_id).toBeNull();
    // 再来一轮不会反复重写（已是当前版，跳过）
    const before = readAgent().system_prompt;
    ensureStaffGroup(db);
    expect(readAgent().system_prompt).toBe(before);
  });
});

/**
 * 参谋被删掉之后必须能自己回来（2026-12-02）。
 *
 * ## 现场
 *
 * 用户把参谋群删了（界面上有删除入口，主进程也没拦），然后问「怎么能添加
 * 出来」。答案是**只能重启应用**：冷启动那条 `ensureStaffGroup` 在
 * `registerChatIpc` 里只跑一次，而读取接口 `chatGroups:staff` 是纯读的，
 * 取不到就返回错误。于是本次运行期间它彻底消失了。
 *
 * 这里锁两件事：**删得掉之后能重建**，以及**重建出来的仍是完整参谋**
 * （不是空壳——空壳在界面上看起来和好的没区别，等用户开口才发现没人）。
 */
describe('参谋缺失后的自愈', () => {
  it('群被删掉后，ensureStaffGroup 能重新建出完整的参谋', () => {
    const first = ensureStaffGroup(db);
    db.prepare('DELETE FROM chat_group WHERE id = ?').run(first.id);
    expect(getStaffGroup(db)).toBeUndefined();

    const again = ensureStaffGroup(db);

    expect(again.id).toBe(STAFF_GROUP_ID);
    const members = listChatGroupMembers(db, again.id);
    // 一个成员都不能少：空壳群在界面上和正常的看不出来
    expect(members).toHaveLength(1);
    expect(members[0]?.agent_key).toBe('chief');
    // 人格也要是完整的，不是只剩个名字
    expect(members[0]?.system_prompt).toContain(GREETING);
    expect(members[0]?.role).toBe('advisor');
  });

  it('反复删、反复建都不会留下第二个参谋', () => {
    for (let i = 0; i < 3; i += 1) {
      const g = ensureStaffGroup(db);
      db.prepare('DELETE FROM chat_group WHERE id = ?').run(g.id);
    }
    ensureStaffGroup(db);

    const rows = db.prepare("SELECT id FROM chat_group WHERE kind = 'staff'").all();
    expect(rows).toHaveLength(1);
  });
});

/**
 * 话术与实现对齐（24 号稿 R6）。
 *
 * ## 为什么要锁「不承诺不存在的能力」
 *
 * V3 那句「配有独立的知识库和记忆能力」在实现上无对应物：没有检索，
 * 记忆接力按 16 号稿排在 M4。它平时不显形，只有当用户追问「知识库里有什么」
 * 才会当场穿帮——而那时用户对参谋的全部判断依据都来自这句话。
 *
 * 所以这里锁的是一条**工程纪律**：话术只能描述已经交付的东西。
 */
describe('话术不得领先于实现（R6）', () => {
  it('T-R6-1 当前提示词不含「知识库」，并如实提到已有的档案', () => {
    expect(STAFF_SYSTEM_PROMPT).not.toContain('知识库');
    expect(STAFF_GREETING).not.toContain('知识库');
    expect(STAFF_GREETING).toContain('个人档案');
  });

  it('T-R6-2 库里是 V3 修好版（含「知识库」的 770 字原文）→ 升级到当前版', () => {
    // 锚点是否逐字正确由它在源码里的用法保证：它必须等于「上线时的当前版」。
    // 这里用真实升级路径验证一遍，而不是直接比较常量
    const g = ensureStaffGroup(db);
    const v3Fixed = readFileSync(join(__dirname, 'fixtures/staff-prompt-v3-fixed.txt'), 'utf8');
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(
      v3Fixed,
      g.id,
    );

    ensureStaffGroup(db);

    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).not.toContain('知识库');
    expect(member?.system_prompt).toBe(STAFF_SYSTEM_PROMPT);
  });

  it('T-R6-3 用户改过的话术不被覆盖（含「知识库」但这句是他自己写的）', () => {
    const g = ensureStaffGroup(db);
    const mine = `${STAFF_SYSTEM_PROMPT}\n另外：我有自己的知识库，随便引用。`;
    db.prepare('UPDATE chat_group_member SET system_prompt = ? WHERE group_id = ?').run(mine, g.id);

    ensureStaffGroup(db);

    // 逐字相等的判据只认系统写过的原文；改动过一个字就属于用户，不碰
    const [member] = listChatGroupMembers(db, g.id);
    expect(member?.system_prompt).toBe(mine);
  });
});
