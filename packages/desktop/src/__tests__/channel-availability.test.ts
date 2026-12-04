/**
 * 通道可用性的四态判定（`channel-availability.ts`）。
 *
 * 守的是一个用户实测报上来的现象：「明明装了，一会儿提示没装，一会儿又正常」。
 *
 * 根因不在安装状态，而在判定把两件事混成了一件：
 * 探测**超时**（没测出来）与探测**失败**（确认没装）都被折成
 * `available: false`，界面于是把「没测准」说成「未装」。实测的
 * `--version` 耗时里，gemini 36–50s、workbuddy 33–43s 恰好落在当时
 * 15s 超时的另一侧 —— 同一个装好的 CLI 每次探测都在抛硬币。
 *
 * 这里的断言都很短，但它们锁的是「不许把没测准说成没装」这条纪律：
 * 一旦有人把四态改回布尔，界面上那句误导人的「未装」就回来了。
 */
import { describe, expect, it } from 'vitest';
import {
  channelAvailability,
  channelAvailabilityNote,
  channelProbeReason,
} from '../agent-chat/channel-availability';
import type { ChannelProbeInfo } from '../agent-chat/chat-contract';

const info = (over: Partial<ChannelProbeInfo>): ChannelProbeInfo => ({
  provider: 'gemini',
  label: 'Gemini',
  available: false,
  ...over,
});

describe('通道可用性：四态', () => {
  it('没有该 provider 的记录时是「还没探过」，不是「未装」', () => {
    // 挂载初期 channels 是空数组。这里若返回 missing，界面会在探测完成前
    // 先闪一片「未装」—— 用户看到的就是「一会儿未装一会儿正常」
    expect(channelAvailability([], 'gemini')).toBe('unprobed');
    expect(channelAvailability([info({ provider: 'claude', available: true })], 'gemini')).toBe(
      'unprobed',
    );
  });

  it('探到可用就是 available', () => {
    expect(channelAvailability([info({ available: true, detail: '0.71.1' })], 'gemini')).toBe(
      'available',
    );
  });

  it('确认失败（进程不在 / 退出码非零）才是 missing', () => {
    expect(channelAvailability([info({ error: '找不到 gemini' })], 'gemini')).toBe('missing');
  });

  it('超时打上 indeterminate 后是 unknown，不能算 missing', () => {
    // 这是本次修复的核心：同一份 `{available:false}`，有没有 indeterminate
    // 决定界面说的是「未装」还是「未探准」
    expect(channelAvailability([info({ indeterminate: true, error: '探测超时' })], 'gemini')).toBe(
      'unknown',
    );
  });

  it('available 优先于 indeterminate（探到了就是探到了）', () => {
    // 同时给两个字段是脏数据，但按「探到了」处理比按「没测准」处理更符合事实
    expect(channelAvailability([info({ available: true, indeterminate: true })], 'gemini')).toBe(
      'available',
    );
  });
});

describe('通道可用性：文案', () => {
  it('只有 missing 才说「未装」', () => {
    expect(channelAvailabilityNote('missing')).toBe('未装');
  });

  it('unknown 不说「未装」——那句会把人推去重装一个装好的东西', () => {
    const note = channelAvailabilityNote('unknown');
    expect(note).not.toContain('未装');
    expect(note).toBeTruthy();
  });

  it('可用与未探过都不显示角标文案', () => {
    expect(channelAvailabilityNote('available')).toBe('');
    expect(channelAvailabilityNote('unprobed')).toBe('');
  });
});

/**
 * 探测原话的透出（2026-12-04）。
 *
 * 「未装 / 未探准」只是结论，成因全在 `probe.error` 里。真实事故：Gemini 的
 * 代理壳指向了一个已删除的适配器，进程起来了却以 `MODULE_NOT_FOUND` 退出 1，
 * 而当时这条 error 根本没被生成 —— 界面只剩一个橙点，用户跑去重装了一个
 * 本来就装好的 CLI。
 *
 * 所以这里锁两件事：不可用时原话必须拿得到；可用时不许拿（否则界面会挂上
 * 一条早已过期的失败原因）。
 */
describe('通道可用性：探测原话', () => {
  it('不可用时把 error 原话透出来（这是「为什么用不了」的唯一来源）', () => {
    const reason = channelProbeReason(
      [info({ error: 'spawn /x/gemini-proxy ENOENT：Cannot find module' })],
      'gemini',
    );
    expect(reason).toContain('Cannot find module');
  });

  it('可用时不给原话：过期的失败原因会误导人', () => {
    expect(
      channelProbeReason([info({ available: true, error: '上次探测的旧错误' })], 'gemini'),
    ).toBeNull();
  });

  it('没有记录 / error 为空串时给 null（界面据此不渲染那一行）', () => {
    expect(channelProbeReason([], 'gemini')).toBeNull();
    expect(channelProbeReason([info({ error: '   ' })], 'gemini')).toBeNull();
  });

  it('只认自己那一家：别家的失败原因不能串过来', () => {
    const channels = [
      info({ provider: 'claude', error: 'claude 挂了' }),
      info({ provider: 'gemini', error: 'gemini 挂了' }),
    ];
    expect(channelProbeReason(channels, 'gemini')).toBe('gemini 挂了');
  });
});
