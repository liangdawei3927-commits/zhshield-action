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

/** 表单字段组（从 AgentForm 拆出：输入多了会让该组件被判 oversized） */
function AgentFields({
  provider,
  name,
  model,
  duty,
  prompt,
  onChange,
}: {
  provider: string;
  name: string;
  model: string;
  duty: string;
  prompt: string;
  onChange: (patch: { name?: string; model?: string; duty?: string; prompt?: string }) => void;
}) {
  const inputCls =
    'zh-input-breathe w-full mt-1 px-2 py-1.5 text-[13px] rounded border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand';

  return (
    <>
      {/* 2026-11-27：Agent名 + 模型合成一格（LOGO + 名称 + 行尾模型下拉），
          与「一句话职责」并成一行。两列各占一半，窄面板里名称用 min-w-0 让位。 */}
      <div className="grid grid-cols-2 gap-2 mb-2">
        <label className="block">
          <span className="text-[12px] text-zh-ink-2">Agent名 · 模型</span>
          <span
            className="zh-input-breathe flex h-8 items-center gap-1.5 mt-1 px-2 rounded border border-zh-line bg-zh-card focus-within:border-brand"
            data-provider={provider}
          >
            <ProviderBadge provider={provider} size={18} />
            <input
              value={name}
              onChange={(e) => onChange({ name: e.target.value })}
              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13px] text-zh-ink"
              placeholder="如：Claude"
            />
            <span className="shrink-0 border-l border-zh-line pl-1.5">
              <ModelPicker
                provider={provider}
                value={model}
                onChange={(v) => onChange({ model: v })}
                compact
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

      <PromptField value={prompt} inputCls={inputCls} onChange={(v) => onChange({ prompt: v })} />
    </>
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
    name: initial.name,
    model: initial.model ?? '',
    duty: initial.duty,
    prompt: initial.systemPrompt,
  });
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const submit = async () => {
    if (!draft.name.trim()) {
      setNote('Agent名不能为空');
      return;
    }
    setSaving(true);
    const ok = await onSave({
      ...initial,
      name: draft.name.trim(),
      // 空串表示交给 CLI 决定，不写死模型名（模型名会过期）
      model: draft.model.trim() === '' ? null : draft.model.trim(),
      duty: draft.duty.trim(),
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
