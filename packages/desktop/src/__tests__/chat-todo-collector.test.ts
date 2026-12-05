/**
 * 待办采集器（`makeTodoCollector`）的取舍。
 *
 * ## 为什么这两条要单独钉
 *
 * 采集器决定「卡片上显示哪一版待办」，而两种错法在界面上都不报错：
 *
 * 1. **同一个发言人重复上报时取到旧的**：Claude 的 TodoWrite 是「每次重写整份
 *    清单」，一轮里会报十几次。取错了，用户看到的是十分钟前的计划，
 *    而它早就做完了。
 * 2. **多人时把上一位的清单当成这一位的**：流水线按步轮换执行者与审查者，
 *    合并全员会让上一步已作废的计划留在这一步的卡上。
 */
import { describe, expect, it } from 'vitest';
import { makeTodoCollector } from '../../electron/ipc/chat-round-sinks';

describe('待办采集器', () => {
  it('同一个发言人重复上报时取最后一次', () => {
    const c = makeTodoCollector();
    c.collect('claude', [{ content: '第一步', status: 'in_progress' }]);
    c.collect('claude', [
      { content: '第一步', status: 'completed' },
      { content: '第二步', status: 'in_progress' },
    ]);

    expect(c.latest()).toEqual([
      { content: '第一步', status: 'completed' },
      { content: '第二步', status: 'in_progress' },
    ]);
  });

  it('换一位发言人后取新那位，不把上一位的清单混进来', () => {
    const c = makeTodoCollector();
    c.collect('codex', [{ content: '执行者的计划', status: 'completed' }]);
    c.collect('claude', [{ content: '审查者的清单', status: 'pending' }]);

    expect(c.latest()).toEqual([{ content: '审查者的清单', status: 'pending' }]);
  });

  it('从没报过待办时返回 undefined（摘要里保持空串，不是 []）', () => {
    expect(makeTodoCollector().latest()).toBeUndefined();
  });

  it('报了一版空清单也是有效快照（执行者清空了待办）', () => {
    const c = makeTodoCollector();
    c.collect('claude', [{ content: '旧计划', status: 'pending' }]);
    c.collect('claude', []);

    expect(c.latest()).toEqual([]);
  });
});
