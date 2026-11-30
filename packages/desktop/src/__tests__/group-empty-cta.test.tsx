/**
 * 群聊栏的空态必须是「一个动作」，不是两句引导语。
 *
 * 2026-11-25 用户要求把「还没有群聊 / 新建一个群，再从左侧 Agent 栏把 Claude / Codex 拉进来。」
 * 换成一句建群 CTA —— 空态里用户唯一想做的事就是建群，
 * 而这句 CTA 背后是 `onCreateGroup`：主进程会给它默认名「新群聊」**并落默认成员**
 * （见 `electron/ipc/chat-groups.ts`），所以点一下就有能发言的群，不需要再去左边拉人。
 *
 * node 环境无 DOM，只做结构断言（点击行为由 `onCreateGroup` 的同名回调保证，
 * 与栏头「+」按钮共用同一个入口）。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GroupSidebar } from '../agent-chat/GroupSidebar';
import type { ChatGroupSummary } from '../agent-chat/chat-contract';

function renderSidebar(groups: readonly ChatGroupSummary[]): string {
  return renderToStaticMarkup(
    <GroupSidebar
      groups={groups}
      activeGroupId={null}
      loading={false}
      onSelectGroup={() => {}}
      onCreateGroup={() => {}}
      onRemoveGroup={() => {}}
    />,
  );
}

const ONE_GROUP: ChatGroupSummary = {
  id: 'g1',
  name: '重构讨论',
  project_id: '/tmp/p',
  sessionCount: 0,
  providers: ['claude'],
  lastActiveAt: '2026-11-25T00:00:00.000Z',
  lastMessage: null,
  unread: false,
  created_at: '2026-11-25T00:00:00.000Z',
  updated_at: '2026-11-25T00:00:00.000Z',
};

describe('群聊栏空态', () => {
  it('只留一句 CTA，旧的「还没有群聊 + 去左边拉人」两句说明都不再出现', () => {
    const html = renderSidebar([]);
    expect(html).toContain('创建 Agent 群聊');
    expect(html).not.toContain('还没有群聊');
    expect(html).not.toContain('拉进来');
  });

  it('CTA 是按钮（能点），不是一段灰字说明', () => {
    expect(renderSidebar([])).toMatch(/<button[^>]*>创建 Agent 群聊<\/button>/);
  });

  it('已经有群时不渲染这条 CTA（否则会顶着群列表喊「创建」）', () => {
    const html = renderSidebar([ONE_GROUP]);
    expect(html).not.toContain('创建 Agent 群聊');
    expect(html).toContain('重构讨论');
  });
});
