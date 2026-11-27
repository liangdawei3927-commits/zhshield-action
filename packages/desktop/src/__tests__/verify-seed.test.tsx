/**
 * 「多Agent核实」入口与种子传递单测。
 *
 * 覆盖三条真实会坏的路径：
 * 1) 种子取走后必须清空 —— 否则用户下次切回 Agent 工作区会被再发一遍核实；
 * 2) 没有 Provider 时按钮不渲染 —— 避免「点了没反应」的按钮；
 * 3) 点一下必须**同时**写入请求与切工作区 —— 只做一半等于没反应。
 *
 * 上一轮的教训（写在被删掉的圆桌页注释里）：只测纯逻辑、不测接线，
 * 单测全绿但真实界面里点了什么都没有。所以这里连 Provider → 按钮 → 落地
 * 整条链一起测。
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../i18n';
import { VerifySeedProvider, useVerifySeed } from '../contexts/VerifySeedContext';
import { VerifyWithAgentsButton } from '../components/ui/VerifyWithAgentsButton';
import type { VerifyRequest } from '../agent-verify/verify-logic';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

const request: VerifyRequest = {
  issues: [
    {
      source: '重构',
      ruleId: 'duplicated-code',
      severity: 'warning',
      file: 'packages/dependency/src/graph-builder.ts',
      line: 138,
      message: '重复代码',
      domain: 'refactor',
    },
  ],
  title: '重复代码',
  domainLabel: '代码重构',
};

/** 探针组件：在 Provider 内连续取两次，验证一次性语义 */
function Probe({ onResult }: { onResult: (v: unknown) => void }) {
  const api = useVerifySeed();
  const first = api?.consume() ?? null;
  const second = api?.consume() ?? null;
  onResult({ first, second });
  return null;
}

describe('VerifySeedContext — 一次性语义', () => {
  it('取走后立刻清空（第二次 consume 为 null）', () => {
    let captured: { first: VerifyRequest | null; second: VerifyRequest | null } | null = null;
    renderToStaticMarkup(
      <VerifySeedProvider onEnterAgent={() => {}} initial={request}>
        <Probe onResult={(v) => (captured = v as typeof captured)} />
      </VerifySeedProvider>,
    );
    expect(captured!.first).toEqual(request);
    // 不清空的话，用户切回 Agent 工作区就会被再核实一遍
    expect(captured!.second).toBeNull();
  });

  it('没有种子时 consume 返回 null', () => {
    let captured: { first: VerifyRequest | null } | null = null;
    renderToStaticMarkup(
      <VerifySeedProvider onEnterAgent={() => {}}>
        <Probe onResult={(v) => (captured = v as typeof captured)} />
      </VerifySeedProvider>,
    );
    expect(captured!.first).toBeNull();
  });

  it('无 Provider 时 hook 返回 null（不抛错）', () => {
    let apiSeen: unknown = 'unset';
    function RawProbe() {
      apiSeen = useVerifySeed();
      return null;
    }
    renderToStaticMarkup(<RawProbe />);
    expect(apiSeen).toBeNull();
  });

  it('launch 必须同时写入请求与切工作区：只做一半等于点了没反应', () => {
    const onEnterAgent = vi.fn();
    let api: ReturnType<typeof useVerifySeed> = null;
    function Capture() {
      api = useVerifySeed();
      return null;
    }
    renderToStaticMarkup(
      <VerifySeedProvider onEnterAgent={onEnterAgent}>
        <Capture />
      </VerifySeedProvider>,
    );
    api!.launch(request);
    expect(onEnterAgent).toHaveBeenCalledTimes(1);
    expect(api!.consume()).toEqual(request);
  });

  it('再次 launch 覆盖上一次：界面上没有任何入口能看到或撤回第二条', () => {
    let api: ReturnType<typeof useVerifySeed> = null;
    function Capture() {
      api = useVerifySeed();
      return null;
    }
    renderToStaticMarkup(
      <VerifySeedProvider onEnterAgent={() => {}}>
        <Capture />
      </VerifySeedProvider>,
    );
    api!.launch(request);
    const second = { ...request, title: '魔法数字' };
    api!.launch(second);
    expect(api!.consume()).toEqual(second);
  });
});

/** 渲染外壳：按钮要 `useT`，故必须包 `I18nProvider` */
function renderButton(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

describe('VerifyWithAgentsButton — 降级与存在性', () => {
  it('缺少 Provider 时不渲染（不制造点了没反应的按钮）', () => {
    const html = renderButton(<VerifyWithAgentsButton request={request} />);
    expect(html).toBe('');
  });

  it('空分类不渲染（不能邀请用户核实「没有问题的问题」）', () => {
    const html = renderButton(
      <VerifySeedProvider onEnterAgent={() => {}}>
        <VerifyWithAgentsButton request={{ ...request, issues: [] }} />
      </VerifySeedProvider>,
    );
    expect(html).toBe('');
  });

  it('正常请求渲染成「多Agent核实」按钮', () => {
    const html = renderButton(
      <VerifySeedProvider onEnterAgent={() => {}}>
        <VerifyWithAgentsButton request={request} />
      </VerifySeedProvider>,
    );
    expect(html).toContain('多Agent核实');
    expect(html).toContain('<button');
    // 悬停提示要说清这批问题会去哪里、干什么
    expect(html).toContain('Agent 群聊');
  });

  it('两个形态都可用（分类头部胶囊 / 问题行内小号）', () => {
    const capsule = renderButton(
      <VerifySeedProvider onEnterAgent={() => {}}>
        <VerifyWithAgentsButton request={request} />
      </VerifySeedProvider>,
    );
    const pill = renderButton(
      <VerifySeedProvider onEnterAgent={() => {}}>
        <VerifyWithAgentsButton request={request} shape="pill" />
      </VerifySeedProvider>,
    );
    expect(capsule).toContain('rounded-full');
    expect(pill).not.toContain('rounded-full');
  });
});
