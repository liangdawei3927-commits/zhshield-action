/**
 * 聊天输入卡片边框呼吸（2026-11-27，用户指「说点什么…」那个输入框）。
 *
 * 与编辑表单的呼吸是同一份 keyframes（`zh-input-breathe`），但输入卡片本身
 * 已经是 `Bounce`（`.zh-bounce` 占用了 `animation: zh-bounce-enter`）。
 * CSS 里同一元素只能有一份 `animation` 声明，后来者整条覆盖 —— 若在卡片上
 * 直接挂 `.zh-input-breathe`，会把入场弹跳挤掉。故用 `.zh-composer-breathe`
 * 把两条动画并列声明。
 *
 * 这里锁三件事：卡片挂上专属类、CSS 把两条动画并列、聚焦时只停呼吸保弹跳。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatComposer } from '../agent-chat/ChatViews';

const SRC = join(__dirname, '..');
const css = readFileSync(join(SRC, 'index.css'), 'utf8');

type ComposerProps = Parameters<typeof ChatComposer>[0];

const COMPOSER: ComposerProps = {
  agents: [],
  draft: '',
  mention: [],
  running: false,
  disabled: false,
  mode: 'exchange',
  permission: 'discuss',
  disclaimer: '',
  onDraft: () => {},
  onMention: () => {},
  onMode: () => {},
  onPermission: () => {},
  onSend: () => {},
  onStop: () => {},
  onConclude: () => {},
  onPickAttachment: () => {},
  onRemoveAttachment: () => {},
  onPreviewAttachment: () => {},
};

const composerHtml = (over: Partial<ComposerProps> = {}) =>
  renderToStaticMarkup(<ChatComposer {...COMPOSER} {...over} />);

describe('聊天输入卡片呼吸动效', () => {
  it('只讨论档的卡片挂上 zh-composer-breathe，且保留 zh-bounce 入场弹跳', () => {
    const h = composerHtml();
    const at = h.indexOf('zh-bounce rounded-xl');
    expect(at).toBeGreaterThan(-1);
    const tag = h.slice(at, h.indexOf('>', at));
    expect(tag).toContain('zh-composer-breathe');
    // 不能因为加呼吸而把既有弹跳类挤掉
    expect(tag).toContain('zh-bounce');
  });

  it('写档（危险色）卡片同样带呼吸类，不因换皮丢掉动效', () => {
    const h = composerHtml({ permission: 'all' });
    const at = h.indexOf('zh-bounce rounded-xl border border-danger-300');
    expect(at).toBeGreaterThan(-1);
    const tag = h.slice(at, h.indexOf('>', at));
    expect(tag).toContain('zh-composer-breathe');
  });

  it('CSS 把入场弹跳与呼吸并列声明（不覆盖 zh-bounce-enter）', () => {
    const at = css.indexOf('.zh-bounce.zh-composer-breathe {');
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf('}', at));
    expect(block).toContain('zh-bounce-enter');
    expect(block).toContain('zh-input-breathe');
    // 复用同一份 keyframes，不另起新动画
    expect(css).toContain('@keyframes zh-input-breathe');
  });

  it('聚焦时只停呼吸、保留入场弹跳（否则呼吸会盖住 focus-within 边框色）', () => {
    const at = css.indexOf('.zh-bounce.zh-composer-breathe:focus-within {');
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf('}', at));
    expect(block).toContain('zh-bounce-enter');
    expect(block).not.toContain('zh-input-breathe');
  });

  it('prefers-reduced-motion 下卡片回到只播入场弹跳', () => {
    const rm = css.slice(
      css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('.zh-composer-breathe')),
    );
    expect(rm.slice(0, 400)).toContain('.zh-composer-breathe');
    expect(rm.slice(0, 400)).toContain('zh-bounce-enter');
  });

  it('组件不私写 @keyframes / animation（与 Bounce 约束一致）', () => {
    const src = readFileSync(join(SRC, 'agent-chat/ChatViews.tsx'), 'utf8');
    expect(src).not.toContain('@keyframes');
    expect(src).not.toMatch(/animation:/);
  });
});
