/**
 * 参谋档位拒绝（17 号稿 §C.9 T7）。
 *
 * ## 为什么这条必须有测试
 *
 * `staffModeRejection` 是「参谋不能改文件」的最后一道代码门禁：参谋是单成员群，
 * `pickSpeakersForMode` 在 execute 档照样返回它自己，真正拦住写盘的只有这条
 * 显式拒绝。它一旦被误删或放宽，参谋就静默获得了执行能力，而界面上一切正常。
 *
 * ## 规格自身的矛盾（本测试不锁定）
 *
 * §C.6 的表格写「只允许交流档，debate / rebut 也拒绝」，但同节逐档说明里
 * 又把 debate / rebut 标为可跑 ✅。两处冲突，本次不为这两档断言，
 * 待产品裁定（见 `21-参谋-M2前缺口清单-2026-12-02.md`）。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/zh-test-userdata' },
}));

import { staffModeRejection } from '../../electron/ipc/staff-session-opts';

describe('staffModeRejection（§C.6 / T7）', () => {
  it('参谋的执行档与流水线档被显式拒绝', () => {
    const execute = staffModeRejection(true, 'execute');
    const pipeline = staffModeRejection(true, 'pipeline');

    expect(execute).toBeTruthy();
    expect(pipeline).toBeTruthy();
    // 拒绝理由要能读：用户得知道该去哪儿做这件事，而不是只看到一句报错
    expect(execute).toContain('执行');
    expect(pipeline).toContain('流水线');
  });

  it('参谋的交流档放行', () => {
    expect(staffModeRejection(true, 'exchange')).toBeNull();
  });

  it('档位缺省时不拦（旧调用方逐字不变）', () => {
    expect(staffModeRejection(true, undefined)).toBeNull();
  });

  it('群聊会话任何档位都不拦（回归：不得误伤项目群）', () => {
    for (const mode of ['exchange', 'debate', 'rebut', 'execute', 'pipeline']) {
      expect(staffModeRejection(false, mode)).toBeNull();
    }
  });
});
