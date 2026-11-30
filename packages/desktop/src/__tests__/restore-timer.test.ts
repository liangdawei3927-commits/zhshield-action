/**
 * 「临时提示自动还原」的定时器语义。
 *
 * 两处手写实现各漏了一半（卸载不清理 / 连点不去重），所以这里把两条都钉成断言：
 * 任何一处以后回退成裸 `setTimeout`，都要先过这几个用例。
 *
 * 用假时钟而不是真等待：真等 1.5 秒会让这套测试慢一个数量级，
 * 而且「没到点就不该还原」这种断言在真实时间下必然不稳定。
 */
import { describe, expect, it } from 'vitest';
import { createRestoreTimer } from '../components/ui/restore-timer';

/** 可手动推进的假时钟 */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const jobs = new Map<number, { at: number; fn: () => void }>();

  const schedule = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    seq += 1;
    jobs.set(seq, { at: now + ms, fn });
    return seq as unknown as ReturnType<typeof setTimeout>;
  };
  const clear = (id: ReturnType<typeof setTimeout>): void => {
    jobs.delete(id as unknown as number);
  };
  const advance = (ms: number): void => {
    now += ms;
    for (const [id, job] of [...jobs.entries()]) {
      if (job.at <= now) {
        jobs.delete(id);
        job.fn();
      }
    }
  };
  return { schedule, clear, advance, count: () => jobs.size };
}

function make(delay = 1500) {
  const clock = fakeClock();
  let restored = 0;
  const timer = createRestoreTimer(
    () => {
      restored += 1;
    },
    delay,
    clock.schedule,
    clock.clear,
  );
  return { clock, timer, restored: () => restored };
}

describe('还原定时器', () => {
  it('到点执行一次', () => {
    const { clock, timer, restored } = make();
    timer.schedule();
    expect(timer.pending()).toBe(true);

    clock.advance(1499);
    expect(restored()).toBe(0);

    clock.advance(1);
    expect(restored()).toBe(1);
    expect(timer.pending()).toBe(false);
  });

  it('没排过就不执行，也不留垃圾定时器', () => {
    const { clock, timer, restored } = make();
    expect(timer.pending()).toBe(false);
    clock.advance(5000);
    expect(restored()).toBe(0);
    expect(clock.count()).toBe(0);
  });

  it('连点：前一个被取消，只执行最后一个（不会提前抹掉第二次提示）', () => {
    const { clock, timer, restored } = make();

    timer.schedule(); // t=0，本应在 1500 还原
    clock.advance(1000);
    timer.schedule(); // t=1000，本应在 2500 还原
    expect(clock.count()).toBe(1);

    // 第一个如果还在，t=1500 就会误触发
    clock.advance(500);
    expect(restored()).toBe(0);

    clock.advance(1000);
    expect(restored()).toBe(1);
  });

  it('卸载（dispose）后到点也不执行 —— 不得对已卸载组件写 state', () => {
    const { clock, timer, restored } = make();
    timer.schedule();
    timer.dispose();
    expect(timer.pending()).toBe(false);

    clock.advance(5000);
    expect(restored()).toBe(0);
  });

  it('dispose 可重复调用，不抛错也不误删别的定时器', () => {
    const { clock, timer, restored } = make();
    timer.schedule();
    timer.dispose();
    timer.dispose();

    timer.schedule();
    clock.advance(1500);
    expect(restored()).toBe(1);
  });

  it('回调里再次 schedule 不被自己清掉', () => {
    const clock = fakeClock();
    let fired = 0;
    const timer = createRestoreTimer(
      () => {
        fired += 1;
        if (fired === 1) timer.schedule();
      },
      100,
      clock.schedule,
      clock.clear,
    );
    timer.schedule();

    clock.advance(100);
    expect(fired).toBe(1);
    // 回调里排的那一个必须还在（实现里是先清 id 再跑回调）
    expect(timer.pending()).toBe(true);

    clock.advance(100);
    expect(fired).toBe(2);
  });
});
