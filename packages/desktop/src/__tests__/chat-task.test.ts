/**
 * 执行档的任务标记解析与「接着干」提示。
 *
 * 这是执行档唯一能自动停下来的判据（用户选了「执行者自报」），所以
 * 解析必须扛住模型的花式写法；解析不出来时要**当成没完**，不能当成完。
 */
import { describe, expect, it } from 'vitest';
import { parseTaskSignal, taskContinueNote } from '../agent-chat/chat-task';

describe('TASK 标记解析', () => {
  it('标准两种格式', () => {
    expect(parseTaskSignal('改完了。\nTASK: DONE').status).toBe('done');
    expect(parseTaskSignal('还差测试。\nTASK: CONTINUE 补单测').status).toBe('continue');
  });

  it('带 Markdown 包裹与全角冒号也认得（模型经常这么写）', () => {
    expect(parseTaskSignal('已完成\n**TASK：DONE**').status).toBe('done');
    expect(parseTaskSignal('`TASK: CONTINUE` 跑测试').status).toBe('continue');
  });

  it('取最后一条标记：先 CONTINUE 后 DONE 就是完成', () => {
    const text = 'TASK: CONTINUE 补单测\n……做完了……\nTASK: DONE';
    expect(parseTaskSignal(text).status).toBe('done');
  });

  it('CONTINUE 后面那句「下一步」被带出来', () => {
    const s = parseTaskSignal('TASK: CONTINUE 改完 chat-round 的超时重试');
    expect(s.nextStep).toBe('改完 chat-round 的超时重试');
  });

  it('没有标记 → unknown（按未完成处理，跑到硬顶为止）', () => {
    expect(parseTaskSignal('我改了三个文件。').status).toBe('unknown');
    expect(parseTaskSignal('').status).toBe('unknown');
  });
});

describe('接着干的提示', () => {
  it('带上上一轮自报的下一步，避免从头再来', () => {
    const note = taskContinueNote(3, '补单测');
    expect(note).toContain('第 3 轮');
    expect(note).toContain('补单测');
  });

  it('没有下一步时让模型自己判断，仍强调不要重做已完成的改动', () => {
    const note = taskContinueNote(2);
    expect(note).toContain('按你自己的判断');
    expect(note).toContain('不要重做');
  });
});
