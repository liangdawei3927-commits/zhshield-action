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
