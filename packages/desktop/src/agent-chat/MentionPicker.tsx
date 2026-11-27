/**
 * 输入区的「让谁回答」选择器（2026-11-25 晚）。
 *
 * ## 为什么从「一排胶囊」改成「一个按钮 + 下拉」
 *
 * 原来工具行左侧是「让谁说」三个字加一排胶囊：`所有人` + 每个 Agent 一枚，
 * 多选、空选即所有人。两个问题：
 *
 * 1. 群里 5 家时这一排会折成两行，把输入卡片顶高，而「选谁」是低频动作，
 *    默认就该是「所有人」—— 低频且默认值明确的东西不该常驻占位。
 * 2. 多选在群聊里没有对应语义。真实需求是「这次我只问 Claude」，
 *    而不是「这次问 Claude 和 Codex 但不问 Gemini」——后者用户要靠
 *    @ 文本再表达一遍，两种表达还会打架（`parseMentions` 与 `mention` 求并集）。
 *
 * 所以收成一枚按钮：默认 `@ 所有Agent`，点开是当前群的成员单选。
 * 数据形态没变（`mention: string[]`，空数组 = 所有人），下游 `resolveTargets`
 * 不用改一行 —— 单选只是把这个数组的长度限制成 0 或 1。
 */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ChatAgent } from './chat-core';
import { ProviderBadge } from './ProviderLogo';
import { ComposerGlyph } from './composer-glyphs';
import { PickerMenu, PickerRow, PickerSelect } from './picker-shell';
import { BRAND_PILL_TONE } from './pill-tone';

/** 触发按钮与菜单项共用的 24px 高度，与右侧「并发/串行」开关同高 */
const CHIP =
  'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300';
const CHIP_ALL = `${CHIP} ${BRAND_PILL_TONE}`;
/**
 * 指定了某一家时换成更深一档的品牌底 + 实描边。
 *
 * 三颗胶囊现在都带品牌浅底（用户要求和管理Agent统一），只靠 50/300 的
 * 深浅差已经看不出「范围被收窄」—— 所以底色、描边同时拉开一档，
 * 「这一条只问某一家」还得一眼能认出来。
 */
const CHIP_ONE = `${CHIP} border-brand-600 bg-brand-100 text-brand-700 hover:border-brand-700`;

/** 菜单项：24px 行高、选中项打勾，`menuitemradio` 表达「单选」 */
function MenuRow({
  checked,
  onPick,
  icon,
  label,
}: {
  checked: boolean;
  onPick: () => void;
  icon: ReactNode;
  label: string;
}) {
  return <PickerRow checked={checked} onPick={onPick} icon={icon} label={label} />;
}

export interface MentionMenuProps {
  agents: readonly ChatAgent[];
  /** 空数组 = 所有 Agent；单选后只会有一个 key */
  mention: readonly string[];
  onPick: (keys: string[]) => void;
}

/**
 * 单选 → `mention` 数组的映射（唯一入口）。
 *
 * 下游 `resolveTargets` 的契约是「空数组 = 所有人」，所以「所有Agent」这一项
 * 必须产出 `[]` 而不是「全部 key 的列表」—— 后者在群里加了新成员之后就不再等于所有人。
 * 抽成函数是为了让「单选」这条约束能被单测钉住：这里返回长度永远不会超过 1。
 */
export function mentionKeysFor(agentKey: string | null): string[] {
  return agentKey === null ? [] : [agentKey];
}

/**
 * 下拉面板。单独导出是为了能直接测：触发后才有它，
 * 而 SSR 渲染的 `ChatComposer` 永远是收起态（`useState(false)`）。
 */
export function MentionMenu({ agents, mention, onPick }: MentionMenuProps) {
  const all = mention.length === 0;
  return (
    <PickerMenu label="让谁回答">
      <MenuRow
        checked={all}
        onPick={() => onPick(mentionKeysFor(null))}
        icon={<ComposerGlyph kind="all" />}
        label="所有Agent"
      />
      {agents.length > 0 && <span className="my-0.5 h-px bg-zh-line" role="separator" />}
      {agents.map((a) => (
        <MenuRow
          key={a.key}
          checked={mention.includes(a.key)}
          onPick={() => onPick(mentionKeysFor(a.key))}
          icon={<ProviderBadge provider={a.provider} size={13} />}
          label={a.name}
        />
      ))}
    </PickerMenu>
  );
}

/**
 * 触发器 + 下拉。默认「所有Agent」，点开后单选。
 *
 * 关闭时机有三个：选中一项、点面板外、按 Esc。少一个都会出现
 * 「菜单飘在输入框上方挡住消息」的尴尬状态。
 */
export function MentionPicker({
  agents,
  mention,
  onChange,
}: {
  agents: readonly ChatAgent[];
  mention: readonly string[];
  onChange: (keys: string[]) => void;
}) {
  // 单个 key 才算「指定了某人」；历史状态的多个 key 一律按「所有Agent」处理
  const only = mention.length === 1 ? agents.find((a) => a.key === mention[0]) : undefined;
  const label = only?.name ?? '所有Agent';

  return (
    <PickerSelect
      ariaLabel={`让谁回答：${label}`}
      title={
        only ? `只有 ${label} 回答；点这里可以改回所有 Agent` : '群内每家都回答；点这里可以只问某一家'
      }
      className={only ? CHIP_ONE : CHIP_ALL}
      triggerContent={() => (
        <>
          <ComposerGlyph kind="at" />
          {label}
        </>
      )}
      menu={(close) => (
        <MentionMenu
          agents={agents}
          mention={mention}
          onPick={(keys) => {
            onChange(keys);
            close();
          }}
        />
      )}
    />
  );
}
