/**
 * 侧边栏厂商拖动排序的契约。
 *
 * 两层验证：
 * 1. 纯函数层 —— 归一化、换序、持久化（脏值 / 存储不可用都要回落）；
 * 2. SSR 结构层 —— 侧边栏与建群弹窗读**同一份**顺序，且格子可拖动。
 *
 * 真人手感的"拖起来顺不顺"测不到，这里锁的是「拖完之后次序被正确应用」这条链。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProviderRail } from '../agent-chat/ProviderRail';
import { GroupEditorDialog } from '../agent-chat/GroupEditorDialog';
import { ProviderOrderProvider } from '../agent-chat/provider-order-context';
import { initialDraft, setAllProviders } from '../agent-chat/group-editor-logic';
import { PROVIDER_CATALOG } from '../agent-chat/provider-catalog';
import {
  DEFAULT_PROVIDER_ORDER,
  PROVIDER_ORDER_KEY,
  loadProviderOrder,
  normalizeProviderOrder,
  orderedProviders,
  reorderProvider,
  sameProviderOrder,
  saveProviderOrder,
} from '../agent-chat/provider-order';

/** 从 SSR HTML 里按出现顺序抽厂商 id，去重（侧边栏格子的 button 与徽标都带这个属性） */
function providersInHtml(html: string): string[] {
  return [...new Set([...html.matchAll(/data-provider="([^"]+)"/g)].map((m) => m[1]!))];
}

/**
 * 弹窗按勾选框的 aria-label 抽：它对每家都有，按目录 label 反查 id 才不会漏人。
 * （LOGO 的 data-provider 现在强弱家都有，但那是徽标结构，不该承担顺序语义。）
 */
function dialogProvidersInHtml(html: string): string[] {
  return [...html.matchAll(/aria-label="邀请 ([^"]+) 进群"/g)]
    .map((m) => PROVIDER_CATALOG.find((p) => p.label === m[1])?.id)
    .filter((id): id is string => id !== undefined);
}

function stubStorage(seed: Record<string, string> = {}): Map<string, string> {
  const map = new Map(Object.entries(seed));
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  });
  return map;
}

afterEach(() => vi.unstubAllGlobals());

describe('provider-order：顺序归一化', () => {
  it('过滤未知 id、去重、按输入顺序保留已知项', () => {
    expect(normalizeProviderOrder(['codex', 'claude', 'codex', 'ghost', 42])).toEqual([
      'codex',
      'claude',
      ...['gemini', 'opencode', 'cursor', 'workbuddy', 'deepseek', 'glm'],
    ]);
  });

  it('缺失的厂商按目录默认顺序补到尾部，保证一家都不少', () => {
    const result = normalizeProviderOrder(['cursor']);
    expect(result[0]).toBe('cursor');
    expect(result.slice(1)).toEqual(DEFAULT_PROVIDER_ORDER.filter((id) => id !== 'cursor'));
    expect(new Set(result).size).toBe(DEFAULT_PROVIDER_ORDER.length);
  });

  it('非数组 / null 一律回落默认序，不炸侧边栏', () => {
    expect(normalizeProviderOrder(null)).toEqual([...DEFAULT_PROVIDER_ORDER]);
    expect(normalizeProviderOrder({ 0: 'claude' })).toEqual([...DEFAULT_PROVIDER_ORDER]);
  });

  it('orderedProviders 与归一化后的 id 顺序逐项一致', () => {
    const ids = normalizeProviderOrder(['cursor', 'claude']);
    expect(orderedProviders(['cursor', 'claude']).map((p) => p.id)).toEqual(ids);
  });
});

describe('provider-order：拖动换序', () => {
  it('拖到前面的格子：被拖者插到目标位置，其余顺延', () => {
    expect(reorderProvider(DEFAULT_PROVIDER_ORDER, 'cursor', 'claude')).toEqual([
      'cursor',
      'claude',
      'codex',
      'gemini',
      'opencode',
      'workbuddy',
      'deepseek',
      'glm',
    ]);
  });

  it('拖到后面的格子：被拖者落到目标位置', () => {
    expect(reorderProvider(DEFAULT_PROVIDER_ORDER, 'claude', 'workbuddy')).toEqual([
      'codex',
      'gemini',
      'opencode',
      'cursor',
      'workbuddy',
      'claude',
      'deepseek',
      'glm',
    ]);
  });

  it('同 id / 未知 id 不改次序，且不修改原数组', () => {
    const base = [...DEFAULT_PROVIDER_ORDER];
    expect(reorderProvider(base, 'claude', 'claude')).toEqual(base);
    expect(reorderProvider(base, 'ghost', 'claude')).toEqual(base);
    expect(base).toEqual([...DEFAULT_PROVIDER_ORDER]);
  });

  it('sameProviderOrder 逐项比较，顺序不同就是不同', () => {
    expect(sameProviderOrder(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameProviderOrder(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameProviderOrder(['a'], ['a', 'b'])).toBe(false);
  });
});

describe('provider-order：持久化', () => {
  it('写后读回同一顺序，且存的是补齐后的完整列表', () => {
    const map = stubStorage();
    saveProviderOrder(['cursor', 'claude']);
    expect(JSON.parse(map.get(PROVIDER_ORDER_KEY)!)).toEqual(
      normalizeProviderOrder(['cursor', 'claude']),
    );
    expect(loadProviderOrder()).toEqual(normalizeProviderOrder(['cursor', 'claude']));
  });

  it('坏 JSON / 脏数组回落默认序', () => {
    stubStorage({ [PROVIDER_ORDER_KEY]: '{not json' });
    expect(loadProviderOrder()).toEqual([...DEFAULT_PROVIDER_ORDER]);
    stubStorage({ [PROVIDER_ORDER_KEY]: '["ghost","ghost"]' });
    expect(loadProviderOrder()).toEqual([...DEFAULT_PROVIDER_ORDER]);
  });

  it('localStorage 不可用时读写都不炸，退回默认序', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadProviderOrder()).toEqual([...DEFAULT_PROVIDER_ORDER]);
    expect(() => saveProviderOrder(['cursor'])).not.toThrow();
  });
});

describe('侧边栏与建群弹窗共享顺序', () => {
  const customOrder = normalizeProviderOrder(['cursor', 'claude']);

  it('侧边栏按自定义顺序渲染，且格子可拖动、有排序提示', () => {
    const html = renderToStaticMarkup(
      <ProviderOrderProvider initialOrder={customOrder}>
        <ProviderRail
          providersInGroup={[]}
          channels={[]}
          disabled={false}
          onAddProvider={() => {}}
        />
      </ProviderOrderProvider>,
    );
    expect(providersInHtml(html)).toEqual(customOrder);
    expect(html).toMatch(/draggable=/);
    expect(html).toContain('按住拖动可调整顺序');
  });

  it('建群弹窗按同一顺序渲染勾选列表', () => {
    const html = renderToStaticMarkup(
      <ProviderOrderProvider initialOrder={customOrder}>
        <GroupEditorDialog open group={null} onSave={() => {}} onCancel={() => {}} />
      </ProviderOrderProvider>,
    );
    expect(dialogProvidersInHtml(html)).toEqual(customOrder);
  });

  it('两处顺序逐项一致：拖动后建群列表跟着变', () => {
    const rail = renderToStaticMarkup(
      <ProviderOrderProvider initialOrder={customOrder}>
        <ProviderRail
          providersInGroup={[]}
          channels={[]}
          disabled={false}
          onAddProvider={() => {}}
        />
      </ProviderOrderProvider>,
    );
    const dialog = renderToStaticMarkup(
      <ProviderOrderProvider initialOrder={customOrder}>
        <GroupEditorDialog open group={null} onSave={() => {}} onCancel={() => {}} />
      </ProviderOrderProvider>,
    );
    expect(dialogProvidersInHtml(dialog)).toEqual(providersInHtml(rail));
  });

  it('全选按当前侧边栏顺序铺开，不是写死的目录顺序', () => {
    const plan = setAllProviders(initialDraft(null), true, customOrder);
    expect(plan.providers).toEqual(customOrder);
  });

  it('没有 Provider 包裹时回落目录默认序（既有单组件测试不受影响）', () => {
    const html = renderToStaticMarkup(
      <ProviderRail
        providersInGroup={[]}
        channels={[]}
        disabled={false}
        onAddProvider={() => {}}
      />,
    );
    expect(providersInHtml(html)).toEqual([...DEFAULT_PROVIDER_ORDER]);
  });
});
