/**
 * 群设置（名称 / 公告 / 邀请 Agent）：纯逻辑 + 弹窗结构 + 「不许再用 window.prompt」。
 *
 * 历史：改名原来写的是 `window.prompt('群名', g.name)`，而 **Electron 渲染进程没有
 * 实现 `prompt`**（Chromium 里它是被禁用的对话框 API）—— 点「改」在桌面版只会往
 * 控制台打 `prompt() is not supported`，界面毫无反应。用户反馈「群组名称改不了」。
 *
 * 2026-11-26 起同一个弹窗还管群公告与成员（+ 号 = 新建）。
 * 同日晚些时候用户要求删掉群行行尾的铅笔（「没用了」），编辑入口随之消失：
 * 弹窗仍支持 `group` 回填（有单测），但 ChatPage 只传 `null`。
 * node 环境无 DOM：弹窗只做结构断言，提交折算规则由 `planGroupSave` 覆盖。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { GroupEditorDialog } from '../agent-chat/GroupEditorDialog';
import {
  ALL_PROVIDER_IDS,
  ANNOUNCEMENT_MAX,
  allProvidersSelected,
  canSaveDraft,
  cleanProviders,
  initialDraft,
  planGroupSave,
  setAllProviders,
  toggleProvider,
} from '../agent-chat/group-editor-logic';
import { GROUP_NAME_MAX, normalizeGroupName } from '../agent-chat/group-name';
import { PROVIDER_CATALOG } from '../agent-chat/provider-catalog';
import type { ChatGroupSummary } from '../agent-chat/chat-contract';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const GROUP: ChatGroupSummary = {
  id: 'g1',
  name: '项目交流群',
  announcement: '只讨论方案，结论同步到文档。',
  project_id: '/tmp/p',
  sessionCount: 1,
  providers: ['claude', 'codex'],
  lastActiveAt: '2026-11-25T00:00:00.000Z',
  lastMessage: null,
  unread: false,
  created_at: '2026-11-25T00:00:00.000Z',
  updated_at: '2026-11-25T00:00:00.000Z',
};

describe('normalizeGroupName：什么才算「改了名字」', () => {
  it('正常改名去掉首尾空格', () => {
    expect(normalizeGroupName('  前端开发群 ', '项目交流群')).toBe('前端开发群');
  });

  it('中间连续空白折叠成一个空格（中文输入法容易带全角空格）', () => {
    expect(normalizeGroupName('前端   开发群', '项目交流群')).toBe('前端 开发群');
  });

  it('空名 / 纯空格 = 不发请求', () => {
    expect(normalizeGroupName('', '项目交流群')).toBeNull();
    expect(normalizeGroupName('   ', '项目交流群')).toBeNull();
  });

  it('只多打了空格算没改', () => {
    expect(normalizeGroupName('项目交流群 ', '项目交流群')).toBeNull();
    expect(normalizeGroupName(' 项目交流群', '项目交流群')).toBeNull();
  });

  it('超长按上限截断，不把整个名字交给 IPC 去炸数据库', () => {
    const long = '群'.repeat(GROUP_NAME_MAX + 20);
    expect(normalizeGroupName(long, 'x')).toHaveLength(GROUP_NAME_MAX);
  });
});

describe('planGroupSave：只提交真正改动的字段', () => {
  it('新建：名字 / 公告 / 成员都提交', () => {
    const picked = toggleProvider(initialDraft(null), 'claude');
    const plan = planGroupSave(picked, null);
    expect(plan.error).toBeNull();
    expect(plan.patch.name).toBe('新群聊');
    // 默认公告为空 ⇒ 不写这个键（等价于写空串，少一次无意义更新）
    expect(plan.patch.announcement).toBeUndefined();
    expect(plan.providers).toEqual(['claude']);
  });

  it('新建时名字为空 / 只勾零家都能被拦住', () => {
    const picked = toggleProvider(initialDraft(null), 'claude');
    expect(planGroupSave({ ...picked, name: '   ' }, null).error).toBe('群名不能为空');
    // 默认零勾 ⇒ 直接创建会被拦住，不会建出无人发言的空群
    expect(planGroupSave(initialDraft(null), null).error).toBe('群里至少要留一个 Agent');
  });

  it('编辑时没改任何东西 ⇒ patch 为空且 providers 为 null（不发请求）', () => {
    const plan = planGroupSave(initialDraft(GROUP), GROUP);
    expect(plan.error).toBeNull();
    expect(plan.patch).toEqual({});
    expect(plan.providers).toBeNull();
  });

  it('只多打空格 / 尾部换行不算改（否则弹窗关了却看不出变化）', () => {
    const plan = planGroupSave(
      {
        name: '项目交流群  ',
        announcement: '只讨论方案，结论同步到文档。\n',
        providers: GROUP.providers,
      },
      GROUP,
    );
    expect(plan.patch).toEqual({});
    expect(plan.providers).toBeNull();
  });

  it('改公告只带 announcement，不动名字', () => {
    const plan = planGroupSave({ ...initialDraft(GROUP), announcement: '本周只看性能' }, GROUP);
    expect(plan.patch).toEqual({ announcement: '本周只看性能' });
    expect(plan.providers).toBeNull();
  });

  it('勾选顺序变了但成员没变 ⇒ 不写成员', () => {
    const plan = planGroupSave({ ...initialDraft(GROUP), providers: ['codex', 'claude'] }, GROUP);
    expect(plan.providers).toBeNull();
  });

  it('邀请一家新 Agent ⇒ 只带 providers', () => {
    const plan = planGroupSave(
      { ...initialDraft(GROUP), providers: ['claude', 'codex', 'gemini'] },
      GROUP,
    );
    expect(plan.patch).toEqual({});
    expect(plan.providers).toEqual(['claude', 'codex', 'gemini']);
  });

  it('公告超长按上限截断', () => {
    const plan = planGroupSave(
      { ...initialDraft(GROUP), announcement: 'x'.repeat(ANNOUNCEMENT_MAX + 30) },
      GROUP,
    );
    expect(plan.patch.announcement).toHaveLength(ANNOUNCEMENT_MAX);
  });

  it('未知厂商被过滤（目录之外的 id 不写进组）', () => {
    expect(cleanProviders(['claude', 'nope', 'claude'])).toEqual(['claude']);
    const plan = planGroupSave(
      { ...initialDraft(GROUP), providers: ['claude', 'codex', 'nope'] },
      GROUP,
    );
    expect(plan.providers).toBeNull();
  });

  it('勾选按点击顺序追加，已勾的再点一次就取消（不改原对象）', () => {
    const base = initialDraft(null); // 新建默认零勾
    const added = toggleProvider(base, 'gemini');
    expect(added.providers).toEqual(['gemini']);
    // 纯函数：原 draft 不动，否则同一分支里连点两次会读到同一个引用
    expect(base.providers).toEqual([]);

    const two = toggleProvider(added, 'claude');
    expect(two.providers).toEqual(['gemini', 'claude']);
    expect(toggleProvider(two, 'gemini').providers).toEqual(['claude']);
    // 取消再勾回来：回到队尾而不是原位置（成员顺序就是头像拼图顺序）
    expect(toggleProvider(toggleProvider(two, 'gemini'), 'gemini').providers).toEqual([
      'claude',
      'gemini',
    ]);
  });
});

describe('全选：一键勾满全部厂商 / 一键清空', () => {
  it('全选按目录顺序铺开，且与目录条数一致', () => {
    const all = setAllProviders(initialDraft(null), true);
    // 按目录取数，不写死家数：目录后来加 WorkBuddy 时这条曾假红
    expect(all.providers).toEqual([...ALL_PROVIDER_IDS]);
    expect(allProvidersSelected(all.providers)).toBe(true);
  });

  it('取消全选清空，但不动名字与公告（纯函数）', () => {
    const base = { ...initialDraft(null), name: '我的群', announcement: '公告' };
    const none = setAllProviders(base, false);
    expect(none.providers).toEqual([]);
    expect(none.name).toBe('我的群');
    expect(none.announcement).toBe('公告');
    expect(base.providers).toEqual([]);
  });

  it('新建默认零勾不算全选；只要漏一家就不算', () => {
    expect(initialDraft(null).providers).toEqual([]);
    expect(allProvidersSelected(initialDraft(null).providers)).toBe(false);
    expect(allProvidersSelected([])).toBe(false);
    expect(allProvidersSelected(['claude', 'codex', 'gemini', 'opencode'])).toBe(false);
  });

  it('脏数据里混了未知厂商，也不能误判成全选（按目录逐家判，不比长度）', () => {
    expect(allProvidersSelected([...ALL_PROVIDER_IDS, 'unknown'])).toBe(true);
    expect(allProvidersSelected(['claude', 'codex', 'gemini', 'opencode', 'unknown'])).toBe(false);
  });

  it('全选后的草稿提交出去仍是全部厂商，没有被截断', () => {
    const plan = planGroupSave(setAllProviders(initialDraft(null), true), null);
    expect(plan.error).toBeNull();
    expect(plan.providers).toEqual([...ALL_PROVIDER_IDS]);
  });
});

describe('canSaveDraft：保存按钮的判据与提交判据同源', () => {
  it('名字非空且至少一家才可点：新建零勾时创建按钮就该置灰', () => {
    expect(canSaveDraft(initialDraft(null))).toBe(false);
    expect(canSaveDraft(toggleProvider(initialDraft(null), 'claude'))).toBe(true);
    expect(canSaveDraft({ ...toggleProvider(initialDraft(null), 'claude'), name: ' ' })).toBe(
      false,
    );
  });
});

describe('群设置弹窗', () => {
  it('关着（open=false）时不渲染任何东西', () => {
    expect(
      renderToStaticMarkup(
        <GroupEditorDialog open={false} group={null} onSave={() => {}} onCancel={() => {}} />,
      ),
    ).toBe('');
  });

  it('新建态：三输入齐全、标题「新建群聊」，全部厂商列出但默认零勾', () => {
    const html = renderToStaticMarkup(
      <GroupEditorDialog open group={null} onSave={() => {}} onCancel={() => {}} />,
    );
    expect(html).toContain('新建群聊');
    expect(html).toContain('aria-label="群名称"');
    expect(html).toContain('aria-label="群公告"');
    expect(html).toContain('aria-label="邀请 Agent 进群"');
    expect(html).toContain('value="新群聊"');
    expect(html.split('type="checkbox"').length - 1).toBe(ALL_PROVIDER_IDS.length);
    expect(html.split('checked=""').length - 1).toBe(0);
    // 零勾 ⇒ 红字提示 + 创建按钮置灰（不建出无人发言的空群）
    expect(html).toContain('至少勾一家');
    const at = html.indexOf('>创建</button>');
    expect(html.slice(html.lastIndexOf('<button', at), at)).toContain('disabled=""');
  });

  it('邀请列表用各家官方 LOGO，不再画 catalog 的字母方块', () => {
    const html = renderToStaticMarkup(
      <GroupEditorDialog open group={null} onSave={() => {}} onCancel={() => {}} />,
    );
    // ProviderLogo 给单色厂商渲染带 data-provider 的 svg；WorkBuddy 的多色官方符号
    // 由外层 span 带同一属性 —— 内联 svg 不能在本测试里二次断言，这里查 span 即可
    for (const id of PROVIDER_CATALOG.map((p) => p.id)) {
      expect(html).toContain(`data-provider="${id}"`);
    }
    expect(html.split('data-provider=').length - 1).toBe(PROVIDER_CATALOG.length);
    expect(html).not.toContain('w-5 h-5 rounded-md');
  });

  it('成员区标题右端有全选按钮，与勾选行同款品牌浅底令牌', () => {
    const html = renderToStaticMarkup(
      <GroupEditorDialog open group={null} onSave={() => {}} onCancel={() => {}} />,
    );
    // 默认零勾 ⇒ 显示「全选」；按钮在勾选列表之前（标题行内，不占列表行高）
    expect(html).toContain('aria-label="全选所有 Agent"');
    expect(html).toContain('>全选</button>');
    expect(html.indexOf('>全选</button>')).toBeLessThan(html.indexOf('role="group"'));
    const at = html.indexOf('aria-label="全选所有 Agent"');
    const btn = html.slice(html.lastIndexOf('<button', at), html.indexOf('>', at));
    for (const token of ['bg-brand-50', 'text-brand-700', 'hover:bg-brand-100']) {
      expect(btn).toContain(token);
    }
  });

  it('全部勾上时按钮回切成「取消全选」，不是一次性动作', () => {
    const allGroup: ChatGroupSummary = { ...GROUP, providers: [...ALL_PROVIDER_IDS] };
    const html = renderToStaticMarkup(
      <GroupEditorDialog open group={allGroup} onSave={() => {}} onCancel={() => {}} />,
    );
    expect(html.split('checked=""').length - 1).toBe(ALL_PROVIDER_IDS.length);
    expect(html).toContain('aria-label="取消全选所有 Agent"');
    expect(html).toContain('>取消全选</button>');
    expect(html).not.toContain('aria-label="全选所有 Agent"');
  });

  it('编辑态：标题、名字、公告都回填，勾选按群现状', () => {
    const html = renderToStaticMarkup(
      <GroupEditorDialog open group={GROUP} onSave={() => {}} onCancel={() => {}} />,
    );
    expect(html).toContain('编辑群设置');
    expect(html).toContain('value="项目交流群"');
    expect(html).toContain('只讨论方案，结论同步到文档。');
    expect(html.split('checked=""').length - 1).toBe(2);
    expect(html).toContain('保存');
    // 已有内容的群，保存按钮初始就可点（不是一堆置灰按钮当装饰）
    expect(html).not.toContain('aria-label="群名称" disabled');
  });

  /**
   * 初值只在挂载时取一次（`useState(() => initialDraft(group))`），所以调用方
   * **必须**在每次打开时换 `key`：否则取消后写了一半的名字/公告会留在下次打开里。
   * 2026-11-26 前 key 是「模式 + 群 id」，编辑入口去掉后只需跟 open 走。
   */
  it('调用方每次打开都换 key：取消后不把上次的输入带进下一次', () => {
    const center = readFileSync(resolve(SRC_DIR, 'agent-chat/chat-page-center.tsx'), 'utf-8');
    expect(center).toMatch(/key=\{vm\.editorOpen \? 'new-group' : 'closed'\}/);
  });
});

describe('不许再用 window.prompt（Electron 没实现）', () => {
  it('ChatPage 与弹窗组件里都不出现 window.prompt', () => {
    for (const file of ['pages/ChatPage.tsx', 'agent-chat/GroupEditorDialog.tsx']) {
      // 先剥注释再断言：注释里解释「为什么不能用 prompt」是合法的，
      // 本仓库踩过「断言命中注释」的坑，不能靠改注释措辞来绕
      const src = readFileSync(resolve(SRC_DIR, file), 'utf-8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(src, `${file} 里又有人写了 window.prompt`).not.toContain('window.prompt');
    }
  });
});

/**
 * 接线守卫：入口点在哪、弹窗什么时候开。
 *
 * 这两条用源码断言而不是渲染断言 —— ChatPage 需要三个 hook（会话 / 群 / 文档），
 * 在 node 环境里造齐它们只会测出「mock 写对了」。真正会出错的形态是
 * 「+ 号又变回直接建群」和「行尾铅笔又长回来」，那两处都是**调用表达式 /
 * 组件结构**，读源码比读渲染树更直接。
 */
describe('入口接线：「+」= 新建（弹窗），行尾不再有编辑入口', () => {
  // 2026-11-26 页面拆成「状态（core）+ 装配（ChatPage / center）」三层，
  // 接线断言跟着拆：三份源码拼成一个 surface，任一处复活旧接线都会红
  const page = readFileSync(resolve(SRC_DIR, 'pages/ChatPage.tsx'), 'utf-8');
  const core = readFileSync(resolve(SRC_DIR, 'agent-chat/chat-page-core.ts'), 'utf-8');
  const center = readFileSync(resolve(SRC_DIR, 'agent-chat/chat-page-center.tsx'), 'utf-8');
  const surface = [page, core, center].join('\n');
  const sidebar = readFileSync(resolve(SRC_DIR, 'agent-chat/GroupSidebar.tsx'), 'utf-8');

  it('「+」打开新建弹窗，而不是直接 createGroup', () => {
    expect(page).toContain('onCreateGroup={vm.openEditor}');
    // openEditor 只做「开弹窗」这一件事，落库在 createGroup 里
    expect(core).toContain('openEditor: () => setEditorOpen(true)');
    expect(surface).not.toContain('void groups.createGroup()');
  });

  it('行尾铅笔已移除：不再有编辑回调、图标与触发点', () => {
    // 2026-11-26 用户原话：「把群里后面的那个铅笔删除吧没用了」
    expect(surface).not.toContain('onEditGroup');
    expect(sidebar).not.toContain('PencilGlyph');
    expect(sidebar).not.toContain('编辑群设置');
    expect(sidebar).not.toContain('onRenameGroup');
  });

  it('删掉编辑入口后不再假装「先写群信息再对齐成员」：保存只有新建一条路', () => {
    // 这两个调用属于编辑态；入口删了还留着调用就是不可达代码
    expect(surface).not.toContain('groups.updateGroup');
    expect(surface).not.toContain('groups.setGroupProviders');
  });

  it('公告有渲染出口：栏头小喇叭开关 + 顶部浮出的卡片（空公告不渲染）', () => {
    // 2026-11-30 用户要求「群公告收成一个图标跟在群名称的后面 Agent 的前面，
    // 这样就不占用聊天页面」——横幅从消息区移除，改由栏头一颗图标 + 浮层承担。
    const views = readFileSync(resolve(SRC_DIR, 'agent-chat/chat-page-views.tsx'), 'utf-8');
    const bar = readFileSync(resolve(SRC_DIR, 'agent-chat/AgentBar.tsx'), 'utf-8');
    const badge = readFileSync(
      resolve(SRC_DIR, 'agent-chat/GroupAnnouncementButton.tsx'),
      'utf-8',
    );
    // 栏头是受控开关；卡片在消息区顶部浮出
    expect(bar).toContain('<GroupAnnouncementToggle');
    expect(views).toContain('<GroupAnnouncementCard');
    // 卡片保留原来的横幅外观：三行截断
    expect(badge).toContain('line-clamp-3');
    // 进出场过渡：靠 opacity / translate 过渡，关闭态不挡消息点击
    expect(badge).toContain('transition-all');
    expect(badge).toContain('opacity-0');
    expect(badge).toContain('pointer-events-none');
    // 空公告要早退，避免留一张空卡片
    expect(badge).toContain("if (body === '') return null;");
  });
});
