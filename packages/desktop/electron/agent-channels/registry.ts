/**
 * 通道注册表：按 provider 取通道实现。
 *
 * 加一家厂商只需在这里注册，调度层与 UI 无需改动 —— 这是做适配层的目的。
 */
import { claudeChannel } from './claude';
import { codexChannel } from './codex';
import { cursorChannel } from './cursor';
import { deepseekChannel } from './deepseek';
import { geminiChannel } from './gemini';
import { opencodeChannel } from './opencode';
import { workbuddyChannel } from './workbuddy';
import type { AgentChannel, AgentProvider } from './types';

/** 已支持的通道 */
export const CHANNELS: Record<AgentProvider, AgentChannel> = {
  claude: claudeChannel,
  codex: codexChannel,
  gemini: geminiChannel,
  opencode: opencodeChannel,
  cursor: cursorChannel,
  workbuddy: workbuddyChannel,
  deepseek: deepseekChannel,
};

/**
 * 全部 provider，按推荐的默认发言顺序排列。
 *
 * 顺序即「默认拉谁进群」的优先级：前三家是经过实测验证的，
 * OpenCode / Cursor 排后面 —— 不是歧视，而是前者只读沙箱与续聊都实测过，
 * 后者一个（Cursor）本机还没装过，让新用户先把稳的用起来。
 * DeepSeek Harness 排在末位：本机刚接入（2026-11-27），
 * 会话续聊与权限档都实测过，但它的模型来自用户自己的 profile 配置，
 * 别人装好后未必先跑通，不宜排进默认群。
 */
export const PROVIDER_ORDER: readonly AgentProvider[] = [
  'claude',
  'codex',
  'gemini',
  'opencode',
  'cursor',
  'workbuddy',
  'deepseek',
];

export function getChannel(provider: string): AgentChannel | null {
  for (const p of PROVIDER_ORDER) {
    if (p === provider) return CHANNELS[p];
  }
  // 未知 provider：可能是用户手填的自定义通道名，调用方据 null 给出「不支持的厂商」
  return null;
}

/** 展示名（未知 provider 原样返回，便于自定义通道扩展） */
export function providerLabel(provider: string): string {
  return getChannel(provider)?.label ?? provider;
}

/**
 * 给用户手动验证某一家用的命令。
 *
 * 这条提示原先在 chat-round 里写死成 claude/codex/gemini 三行，
 * 于是「群里还有 OpenCode / Cursor / WorkBuddy」时，用户照着这三行跑完
 * 全是绿的，却仍然一次都发不出话 —— 提示把人引到了没参与的命令上。
 * 按实际失败的 provider 生成，才能指到该查的那一家。
 */
export function verifyCommand(provider: string): string | null {
  switch (provider) {
    case 'claude':
      return 'claude -p "hi"';
    case 'codex':
      return 'codex exec "hi"';
    case 'gemini':
      return 'gemini -p "hi"';
    case 'opencode':
      return 'opencode run "hi"';
    case 'cursor':
      return 'cursor-agent -p "hi"';
    case 'workbuddy':
      return 'codebuddy -p "hi"';
    case 'deepseek':
      return 'dsh headless "hi"';
    default:
      return null;
  }
}

/** 探测全部通道的可用性 */
export async function probeAll(): Promise<
  Array<{ provider: AgentProvider; label: string; available: boolean; detail?: string; error?: string }>
> {
  const results = await Promise.all(
    PROVIDER_ORDER.map(async (provider) => {
      const channel = CHANNELS[provider];
      const probe = await channel.probe();
      return {
        provider,
        label: channel.label,
        available: probe.available,
        detail: probe.detail,
        error: probe.error,
      };
    }),
  );
  return results;
}
