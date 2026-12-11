/**
 * 参与者编辑表单（从 AgentEditor 拆出，让主面板守住 400 行文件门禁）。
 *
 * 表单字段与「删除/补齐」是两个独立职责：这里管「怎么编辑一位参与者」，
 * 主面板管「成员列表 + 增删动作」。混在一处时改一个字段要在几百行里找位置。
 *
 * ## provider 为什么不在这里改
 *
 * `agent_session_id` 是各家 CLI 的会话钥匙（Claude/Gemini 是 uuid，Codex 是
 * thread_id），跨家不通用，硬改会让续聊失败。所以厂商在「一键补齐 / 添加参与者」
 * 时就定下来，编辑表单不再提供切换入口 —— 要换厂商请删掉重建。
 * `provider` 仍保留在 draft 中，保存时原样写回，避免丢字段。
 */
import { useState } from 'react';
import type { ChatAgent } from './chat-core';
import { PrimaryButton } from '../components/ui/PrimaryButton';
import { SecondaryButton } from '../components/ui/SecondaryButton';
import { ProviderBadge } from './ProviderLogo';
import { ModelPicker } from './ModelPicker';
import { providerDisplayName } from './provider-catalog';
import {
  CHAT_AGENT_ROLE_SPECS,
  normalizeChatAgentRole,
  type ChatAgentRole,
} from './chat-role';

/**
 * 表单字段组（从 AgentForm 拆出：输入多了会让该组件被判 oversized）
 *
 * ## 2026-12-01：厂商 LOGO 与名称固定，不支持修改删除
 *
 * 用户原话：「把厂商 LOGO 和名字固定写死，不支持修改删除」。理由与
 * 「provider 不能在编辑里改」同源：一个参与者就是「某一家的某一个 CLI」，
 * 名字可改会让「这行到底是谁在说话」失去锚点。故名称从输入框改成
 * 厂商目录里的只读显示名（`providerDisplayName`）—— 不可改、不可清空、无删除入口。
 *
 * 布局也随之重排：`[LOGO] [固定名称] │ [模型选择器]`，分割线紧贴名称之后，
 * 剩下的宽度整套留给模型名。原来名称输入框占满整条，分割线被挤到最右侧，
 * 「自动 · Fable 5.2 MAX Fast」这种稍长的值就放不下了（用户截图里那处挤压即由此而来）。
 */
function AgentFields({
  provider,
  model,
  duty,
  role,
  prompt,
  onChange,
}: {
  provider: string;
  model: string;
  duty: string;
  role: ChatAgentRole;
  prompt: string;
  onChange: (patch: {
    model?: string;
    duty?: string;
    role?: ChatAgentRole;
    prompt?: string;
  }) => void;
}) {
  const inputCls =
    'zh-input-breathe w-full mt-1 px-2 py-1.5 text-[13px] rounded border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand';

  return (
    <>
      {/* Agent名 + 模型合成一格（LOGO + 固定名称 + 行尾模型下拉），与「一句话职责」并成一行 */}
      <div className="grid grid-cols-2 gap-2 mb-2">
        <label className="block">
          <span className="text-[12px] text-zh-ink-2">Agent名 · 模型</span>
          <span
            className="zh-input-breathe flex h-8 items-center gap-1.5 mt-1 px-2 rounded border border-zh-line bg-zh-card focus-within:border-brand"
            data-provider={provider}
          >
            <ProviderBadge provider={provider} size={18} />
            {/* 名称固定：只读文本，不再有输入框（也就没有「清空 / 改名」这条路）。
                max-w 是给最长的那家（WorkBuddy）兜底的：真放不下就省略号，不撑破格子。 */}
            <span
              className="max-w-[88px] shrink-0 truncate text-[13px] text-zh-ink"
              title="厂商与名称固定，不支持修改或删除"
            >
              {providerDisplayName(provider)}
            </span>
            {/* 分割线紧贴名称：左侧不再被输入框占宽，剩下的宽度全给模型名 */}
            <span className="flex min-w-0 flex-1 items-center border-l border-zh-line pl-1.5">
              <ModelPicker
                provider={provider}
                value={model}
                onChange={(v) => onChange({ model: v })}
                variant="inline"
              />
            </span>
          </span>
        </label>
        <label className="block">
          <span className="text-[12px] text-zh-ink-2">一句话职责（界面显示）</span>
          <input
            value={duty}
            onChange={(e) => onChange({ duty: e.target.value })}
            className={`${inputCls} h-8`}
            placeholder="如：偏工程实现与代码细节"
          />
        </label>
      </div>

      <RoleField role={role} onChange={(r) => onChange({ role: r })} />

      <PromptField value={prompt} inputCls={inputCls} onChange={(v) => onChange({ prompt: v })} />
    </>
  );
}

/**
 * 角色选择（从 AgentFields 拆出：它把该组件推过 80 行门禁）。
 *
 * 角色决定默认权限：审查者 / 顾问即便本轮选了写档也只读，所以必须
 * 在编辑表单里可见可改，而不是藏进别处。
 * 下拉框不接呼吸动效：呼吸是提示「在这里输入」，下拉没有输入动作。
 */
function RoleField({
  role,
  onChange,
}: {
  role: ChatAgentRole;
  onChange: (role: ChatAgentRole) => void;
}) {
  const cls =
    'w-full mt-1 px-2 py-1.5 text-[13px] rounded border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand h-8';
  return (
    <label className="block mb-2">
      <span className="text-[12px] text-zh-ink-2">角色（决定能否改文件）</span>
      <select
        value={role}
        onChange={(e) => onChange(normalizeChatAgentRole(e.target.value))}
        className={cls}
        title={CHAT_AGENT_ROLE_SPECS.find((s) => s.id === role)?.hint}
      >
        {CHAT_AGENT_ROLE_SPECS.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label} —— {s.hint}
          </option>
        ))}
      </select>
    </label>
  );
}

/** 人格提示词输入（从 AgentFields 拆出：它把该组件推到 84 行，阈值 80） */
function PromptField({
  value,
  inputCls,
  onChange,
}: {
  value: string;
  inputCls: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-[12px] text-zh-ink-2">
        人格提示词（可选 —— 真正的差异来自模型本身，不必强行设定立场）
      </span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={4}
        className={`${inputCls} font-mono leading-relaxed`}
        placeholder="留空则只用人格中的默认讨论纪律。"
      />
    </label>
  );
}

/** 一个参与者的编辑表单 */
export function AgentForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: ChatAgent;
  onSave: (a: ChatAgent) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState({
    model: initial.model ?? '',
    duty: initial.duty,
    role: normalizeChatAgentRole(initial.role ?? 'executor'),
    prompt: initial.systemPrompt,
  });
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true);
    const ok = await onSave({
      ...initial,
      // 名称固定为厂商显示名（表单里没有改名入口，这里也不接受别名）
      name: providerDisplayName(initial.provider),
      // 空串表示交给 CLI 决定，不写死模型名（模型名会过期）
      model: draft.model.trim() === '' ? null : draft.model.trim(),
      duty: draft.duty.trim(),
      role: draft.role,
      // 提示词原样保存：前后空白在提示词里可能有意义（分段）
      systemPrompt: draft.prompt,
    });
    setSaving(false);
    if (!ok) setNote('保存失败，请查看上方错误提示');
  };

  return (
    <div className="rounded-lg border border-zh-line p-3 mb-2">
      <AgentFields
        provider={initial.provider}
        {...draft}
        onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
      />

      {note && (
        <p className="text-[12px] m-0 mt-1.5" style={{ color: 'rgb(var(--zh-danger-700))' }}>
          {note}
        </p>
      )}

      {/* 保存 / 收起靠右：与表单字段的右边界对齐，视觉重心落在表单末尾 */}
      <div className="flex items-center justify-end gap-2 mt-2">
        <PrimaryButton onClick={() => void submit()} loading={saving} loadingLabel="保存中…">
          保存
        </PrimaryButton>
        <SecondaryButton onClick={onCancel}>收起</SecondaryButton>
      </div>
    </div>
  );
}
