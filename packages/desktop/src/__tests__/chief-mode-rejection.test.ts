/**
 * 参谋档位拒绝（17 号稿 §C.9 T7）。
 *
 * ## 为什么这条必须有测试
 *
 * `staffModeRejection` 是「参谋不能改文件」的最后一道代码门禁：参谋是单成员群，
 * `pickSpeakersForMode` 在 execute 档照样返回它自己，真正拦住写盘的只有这条
 * 显式拒绝。它一旦被误删或放宽，参谋就静默获得了执行能力，而界面上一切正常。
 *
 * ## 规格矛盾的裁定结果（24 号稿 R4）
 *
 * §C.6 的表格原写「只允许交流档，debate / rebut 也拒绝」，同节逐档说明却把
 * 这两档标为可跑 ✅。24 号稿的裁定是**回落而不拒绝**：
 *
 * - `debate` / `rebut` 本函数返回 null（不拦），由 `chat.ts` 把 `mode` 置成
 *   undefined —— 这两档不是危险动作，出现在参谋会话里通常只是渲染层带上了
 *   项目群的残留偏好；参谋界面没有切档入口，报错等于让用户莫名被卡住。
 * - `execute` / `pipeline` 仍然显式拒绝 —— 一个会改文件、一个会在单成员群里
 *   死循环，是真正的安全边界。
 *
 * 回落路径本身由 `staff-round-cap-exemption.test.ts` 的「模式回落」用例锁住。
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

  it('T-R4-1 参谋的辩论 / 反驳档不拒绝：回落成无模式由发送路径负责', () => {
    // 这两档不是危险动作；在这里拒绝会让用户在参谋里莫名被拦，
    // 而参谋界面没有切档入口，他连「改回交流档」都做不到
    expect(staffModeRejection(true, 'debate')).toBeNull();
    expect(staffModeRejection(true, 'rebut')).toBeNull();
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
