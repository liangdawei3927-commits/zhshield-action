/**
 * 中间区「没有可显示会话」时的空态文案（2026-11-26）。
 *
 * 用户原话：把「选择或新建一个群聊 / 一个群就是一个会话，点左侧群名即可开始；
 * 点 Agent 栏里的格子，就能把对应的 AI 拉进群。」改成
 * 「创建一个 Agent 群聊，马上进入多 Agent 协同交流」。
 *
 * 两句版式保留（上一行灰、下一行实），只是因为空态要靠层级才有重心；
 * 这里锁的是**语义**：第一句是动作，第二句是结果，旧的机制说明不再出现。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EmptyTopicView } from '../agent-chat/chat-page-views';

describe('中间区空态：一个动作 + 一句结果', () => {
  const html = renderToStaticMarkup(<EmptyTopicView group={null} onRetry={() => {}} />);

  it('动作句是「创建一个 Agent 群聊」', () => {
    expect(html).toContain('创建一个 Agent 群聊');
  });

  it('结果句是「马上进入多 Agent 协同交流」', () => {
    expect(html).toContain('马上进入多 Agent 协同交流');
  });

  it('旧的机制说明不再出现（说了怎么做，却没说能得到什么）', () => {
    expect(html).not.toContain('选择或新建一个群聊');
    expect(html).not.toContain('点左侧群名即可开始');
    expect(html).not.toContain('拉进群');
  });

  it('有当前群时仍走「正在打开」分支，不显示建群引导', () => {
    const open = renderToStaticMarkup(
      <EmptyTopicView
        group={
          {
            id: 'g1',
            name: '重构讨论',
            project_id: '/tmp/p',
            sessionCount: 0,
            providers: [],
            lastActiveAt: '2026-11-26T00:00:00.000Z',
            lastMessage: null,
            created_at: '2026-11-26T00:00:00.000Z',
            updated_at: '2026-11-26T00:00:00.000Z',
          } as never
        }
        onRetry={() => {}}
      />,
    );
    expect(open).toContain('正在打开「重构讨论」…');
    expect(open).not.toContain('创建一个 Agent 群聊');
  });
});

/**
 * 「多Agent核实」带问题过来时，建群 + 拉人 + 探测通道要好几秒。
 *
 * 不说清在等什么，用户会以为按钮没反应并反复去点结果页那一枚 —— 那会连着建群。
 * 所以这一段必须显式写出「在为什么准备」以及「正在挑模型」。
 */
describe('中间区空态：带着核实任务时要说清在等什么', () => {
  const html = renderToStaticMarkup(
    <EmptyTopicView group={null} verifyScope="重复代码 213 处" onRetry={() => {}} />,
  );

  it('标题点明正在为哪一批问题准备群聊', () => {
    expect(html).toContain('重复代码 213 处');
    expect(html).toContain('Agent 群聊');
  });

  it('副标题说明正在挑可用模型、随后就把问题发出去', () => {
    expect(html).toContain('模型');
  });

  it('不再显示「创建一个 Agent 群聊」：这不是用户在新建群，是系统在建', () => {
    expect(html).not.toContain('创建一个 Agent 群聊');
  });

  it('没有核实任务时回到常规空态（不把「正在准备」挂在普通入口上）', () => {
    const plain = renderToStaticMarkup(<EmptyTopicView group={null} onRetry={() => {}} />);
    expect(plain).not.toContain('正在为');
  });
});
