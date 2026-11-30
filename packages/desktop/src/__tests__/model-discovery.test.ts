/**
 * 本机模型发现（`electron/model-local-discovery.ts`）里可纯测的那部分。
 *
 * 「读盘 + 起子进程」不在这里测：那需要真的装七家 CLI，属于人工实测范畴
 * （见 `agent-channels/types.ts` 的耗时表）。这里只钉两件事：
 *
 * 1. Codex 的 TOML 配置能被正确抓出模型名（它是唯一一个非 JSON 的配置）；
 * 2. 读不到 / 格式坏时一律返回空数组 —— 菜单据此回落到内置清单，不许抛。
 */
import { describe, expect, it } from 'vitest';
import { collectTomlModels } from '../../electron/model-local-discovery';

describe('collectTomlModels：Codex 配置里的模型名', () => {
  it('抓顶层 model 与各 profile 里的 model', () => {
    const raw = [
      'model = "gpt-5.2-codex"',
      'approval_policy = "on-request"',
      '',
      '[profiles.fast]',
      'model = "gpt-5.2-mini"',
      '',
      '[profiles.deep]',
      'model = "gpt-5.2"',
    ].join('\n');
    expect(collectTomlModels(raw)).toEqual(['gpt-5.2-codex', 'gpt-5.2-mini', 'gpt-5.2']);
  });

  it('不把别家的键收进来（只认 model / default_model）', () => {
    const raw = ['model_provider = "local"', 'model_context_window = 272000'].join('\n');
    expect(collectTomlModels(raw)).toEqual([]);
  });

  it('单引号写法与缩进也能读', () => {
    const raw = ["  default_model = 'gpt-5.2'"].join('\n');
    expect(collectTomlModels(raw)).toEqual(['gpt-5.2']);
  });

  it('空配置 / 空值不会产出脏条目', () => {
    expect(collectTomlModels('')).toEqual([]);
    expect(collectTomlModels('model = ""')).toEqual([]);
  });
});
