/**
 * 顶栏「码盾 / Agent」工作区切换按钮（侧边栏开关左侧）。
 *
 * ## 为什么单个按钮而不是两个并排的标签
 *
 * 这两个工作区是**互斥的两种版式**，不是同一页面里的两页内容。做成两个并排的
 * 分段标签会让它看起来像「同一页的 tab」——用户会期待切回去时页面状态不丢，
 * 而实际上切到 Agent 侧会把整条十域导航与设置侧边栏一起撤掉。
 *
 * 单按钮只表达一件事：「去另一边」。按钮写的是**目的地**：码盾主页显示 `Agent`，
 * Agent 页显示 `Shield`，点一下就是它写的字。2026-11-25 移除了按钮内的图标
 * （双对话气泡/盾牌），纯文字更直接，也避免旧构建里出现「图标 + 未翻译键名」。
 */
import type { WorkspaceMode } from '../../app-logic-types';
import { useT } from '../../i18n';

export function WorkspaceSwitchButton({
  current,
  onSwitch,
}: {
  current: WorkspaceMode;
  onSwitch: () => void;
}) {
  const t = useT();
  const target: WorkspaceMode = current === 'agent' ? 'shield' : 'agent';
  // 只写目的地：在码盾主页看到 Agent，在 Agent 页看到 Shield
  const label = target === 'agent' ? 'Agent' : 'Shield';
  const hint = target === 'agent' ? t('layout.switchToAgent') : t('layout.switchToShield');

  return (
    <button
      onClick={onSwitch}
      aria-label={hint}
      title={hint}
      data-workspace-switch={target}
      className="flex items-center border-none cursor-pointer transition-colors hover:bg-white/25"
      style={{
        height: 26,
        padding: '0 10px',
        borderRadius: 'var(--zh-radius-sm)',
        background: 'rgba(255,255,255,0.18)',
        color: 'rgb(var(--zh-text-on-brand))',
        fontSize: 'var(--zh-font-sm)',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </button>
  );
}
