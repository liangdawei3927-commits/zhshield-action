/**
 * 群自动命名（13 号稿 §1.4）。
 *
 * 稿子原话：「截图中两个群同时叫『新群聊』，列表中无法区分。需补自动命名规则」。
 *
 * 这里是整个改动里最容易做过头的地方，所以先钉死「不该改的别改」：
 * 用户起的名字只要不重名，一个字符都不许动 —— 改名只为解决「分不清」，
 * 不是替用户美化列表。
 */
import { describe, expect, it } from 'vitest';
import { uniqueGroupName } from '../agent-chat/group-naming';

const MAX = 40;
const existing = (...names: string[]) => names.map((name) => ({ name }));

describe('不重名时原样返回', () => {
  it('用户起的名字不动：连首尾空白之外的一个字符也不改', () => {
    expect(uniqueGroupName('前端重构', existing(), ['Claude', 'Codex'], MAX)).toBe('前端重构');
  });

  it('只 trim，不做其他美化', () => {
    expect(uniqueGroupName('  前端重构  ', existing(), ['Claude'], MAX)).toBe('前端重构');
  });

  it('已有别的群但不同名 → 不触发改名', () => {
    expect(uniqueGroupName('后端', existing('前端', '设计'), ['Claude'], MAX)).toBe('后端');
  });
});

describe('重名时用厂商区分', () => {
  it('默认的「新群聊」撞名 → 带上勾选的厂商', () => {
    expect(uniqueGroupName('新群聊', existing('新群聊'), ['Claude', 'Codex'], MAX)).toBe(
      '新群聊 · Claude/Codex',
    );
  });

  it('只取前两家厂商：更多家里侧边栏头像已经表达了成员构成', () => {
    expect(
      uniqueGroupName('新群聊', existing('新群聊'), ['Claude', 'Codex', 'Gemini'], MAX),
    ).toBe('新群聊 · Claude/Codex');
  });

  it('没有厂商信息时直接走序号：弹窗还没选人，别把「还没选」写进名字', () => {
    expect(uniqueGroupName('新群聊', existing('新群聊'), [], MAX)).toBe('新群聊 2');
    expect(uniqueGroupName('新群聊', existing('新群聊', '新群聊 2'), [], MAX)).toBe('新群聊 3');
  });
});

describe('同名同成员时靠序号区分', () => {
  it('第一个带厂商，第二个才加序号（先进先得，第一个保留最干净的形式）', () => {
    const first = uniqueGroupName('新群聊', existing('新群聊'), ['Claude', 'Codex'], MAX);
    expect(first).toBe('新群聊 · Claude/Codex');

    const second = uniqueGroupName(
      '新群聊',
      existing('新群聊', first),
      ['Claude', 'Codex'],
      MAX,
    );
    expect(second).toBe('新群聊 · Claude/Codex 2');
  });

  it('序号一直往后找，不会撞上已存在的', () => {
    const third = uniqueGroupName(
      '新群聊',
      existing('新群聊', '新群聊 · Claude/Codex', '新群聊 · Claude/Codex 2'),
      ['Claude', 'Codex'],
      MAX,
    );
    expect(third).toBe('新群聊 · Claude/Codex 3');
  });
});

describe('长度上限', () => {
  it('装饰后超长要截断并留省略号，仍不肯超出上限', () => {
    const long = '这是一个很长很长很长很长很长很长很长很长很长很长的群名';
    // 先让基础名本身就在上限内、但加上厂商后超长
    const out = uniqueGroupName(long, existing(long), ['Claude', 'Codex'], MAX);
    expect(out.length).toBeLessThanOrEqual(MAX);
    expect(out.endsWith('…')).toBe(true);
  });

  it('不重名时不截断（长度规整是编辑弹窗的职责，不是这里的）', () => {
    const long = 'x'.repeat(80);
    expect(uniqueGroupName(long, existing(), ['Claude'], MAX)).toBe(long);
  });
});
