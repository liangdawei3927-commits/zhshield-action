/**
 * 「群管理」面板顶部的「群资料」：改群名 + 改群公告。
 *
 * ## 为什么单独成文件、单独成一小块，而不是塞进 `AgentEditor`
 *
 * 用户 2026-11-30 的要求：「把管理Agent改成群管理，里面不要动，添加一个群名称修改
 * 功能、群公告修改功能」。这里的「里面不要动」指的是**成员管理那块原样保留**：
 * 新加的群名/群公告编辑是它上面独立的一段，不搅动成员行的布局与增删逻辑。
 * 所以它作为 `AgentEditor` 的兄弟内容（同一张卡片顶部）存在，成员区一行不动。
 *
 * ## 为什么是「填写 + 保存」而不是失焦即存
 *
 * 改名走 `normalizeGroupName` 判「是否真的改了」（只多打空格不算改、空名不算改），
 * 公告按去首尾空行后比对。一次点击把两项一起提交（各字段只在真变时才进 patch），
 * 与 `group-editor-logic` 里「只给改动项」的口径一致 —— 不发没有变化的请求，
 * 也就不会莫名其妙地把列表顺序搅动一次。
 */
import { useEffect, useState } from 'react';
import { GROUP_NAME_MAX, normalizeGroupName } from './group-name';
import { ANNOUNCEMENT_MAX } from './group-editor-logic';

export interface GroupProfilePatch {
  name?: string;
  announcement?: string;
}

/**
 * 群资料（当前群名 + 公告 + 保存回调）打包在一起。
 *
 * 这三样在 `MessageArea → AgentEditorSlot → AgentEditor → AgentEditorHead`
 * 一路总是同时出现、逐层重复透传 —— 打包成一个对象传，既少了四份相同的属性
 * 清单，也把「群资料是一个整体」这层语义落到了类型上。
 */
export interface GroupProfile {
  name: string;
  announcement: string;
  save: (patch: GroupProfilePatch) => Promise<boolean>;
}

/**
 * 把「输入框里的草稿」折算成一次提交。
 *
 * 与 `group-editor-logic.ts` 的 `planGroupSave` 同源：名字用 `normalizeGroupName`
 * 比当前值，公告去首尾空行后比当前值，**只把真正改动的那几项放进 patch**。
 * `null` = 一项都没真改（调用方据此直接忽略，不发请求）。
 */
function planProfilePatch(
  nameDraft: string,
  noticeDraft: string,
  currentName: string,
  currentNotice: string,
): GroupProfilePatch | null {
  const patch: GroupProfilePatch = {};
  const name = normalizeGroupName(nameDraft, currentName);
  if (name) patch.name = name;
  const notice = noticeDraft.trim().slice(0, ANNOUNCEMENT_MAX);
  if (notice !== currentNotice.trim()) patch.announcement = notice;
  return patch.name === undefined && patch.announcement === undefined ? null : patch;
}

/** 群名下方那行字段：标题 + 输入框 */
function NameField({
  value,
  onChange,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
}) {
  return (
    <>
      <label className="block text-[12px] font-medium text-zh-ink mb-1" htmlFor="zh-gm-name">
        群名称
      </label>
      <input
        id="zh-gm-name"
        value={value}
        onChange={(e) => onChange(e.target.value.slice(0, GROUP_NAME_MAX))}
        onKeyDown={(e) => {
          // Enter = 保存这一屏的全部改动：只有一个主输入框，多按一次 Tab 去点按钮是多余动作
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit();
          }
        }}
        maxLength={GROUP_NAME_MAX}
        placeholder="例如：产品研发群"
        aria-label="群名称"
        className="w-full px-3 py-2 text-[13px] rounded-lg border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand"
      />
    </>
  );
}

/** 群公告那一段：标题 + 字数 + 文本域 */
function NoticeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <>
      <div className="flex items-baseline justify-between mt-3 mb-1">
        <label className="text-[12px] font-medium text-zh-ink" htmlFor="zh-gm-notice">
          群公告
        </label>
        <span className="text-[11px] text-zh-ink-2">
          {value.length}/{ANNOUNCEMENT_MAX}
        </span>
      </div>
      <textarea
        id="zh-gm-notice"
        value={value}
        onChange={(e) => onChange(e.target.value.slice(0, ANNOUNCEMENT_MAX))}
        rows={3}
        maxLength={ANNOUNCEMENT_MAX}
        placeholder="可选。比如：本群只讨论技术方案，结论请同步到文档。"
        aria-label="群公告"
        className="w-full resize-none px-3 py-2 text-[13px] leading-relaxed rounded-lg border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand"
      />
    </>
  );
}

/**
 * 群资料编辑块：群名称 + 群公告 + 一颗「保存」。
 *
 * `onSave` 成功后才把草稿规整成落库值（折叠空格 / 去尾空行），
 * 失败时草稿原样留着 —— 关掉输入等于把用户刚写的字扔掉，而他只会看到
 * 消息区顶上多一行错误提示，不知道该重填什么。按钮的可点性由「有真改动」决定，
 * 一项没改时它置灰，避免发一次「写回同样的值」的空请求。
 */
export function GroupProfileEditor({
  name,
  announcement,
  onSave,
  running,
  onClose,
}: {
  name: string;
  announcement: string;
  /** 提交改动；返回 false 表示写库失败（草稿保留） */
  onSave: (patch: GroupProfilePatch) => Promise<boolean>;
  /** 发言进行中：禁用保存，避免一边生成一边写库 */
  running: boolean;
  /** 「完成」收面板；与成员区那颗共用同一个关闭动作 */
  onClose: () => void;
}) {
  const [nameDraft, setNameDraft] = useState(name);
  const [noticeDraft, setNoticeDraft] = useState(announcement);
  const [saving, setSaving] = useState(false);

  // 面板开着时切到另一个群：群名 / 公告跟着换目标，否则输入框还停在旧群的字。
  // 落了库的改动会让这两个 prop 变成刚保存的值，此时草稿本就等于它，重置无感。
  useEffect(() => {
    setNameDraft(name);
    setNoticeDraft(announcement);
  }, [name, announcement]);

  const patch = planProfilePatch(nameDraft, noticeDraft, name, announcement);
  const nameEmpty = nameDraft.trim() === '';
  const canSave = patch !== null && !nameEmpty && !saving && !running;

  const submit = async (): Promise<void> => {
    if (!canSave || patch === null) return;
    setSaving(true);
    const ok = await onSave(patch);
    setSaving(false);
    if (ok) {
      // 规整后的值回填草稿：落库的是折叠空格 / 去尾空行的版本，别再让输入框显示原文
      if (patch.name !== undefined) setNameDraft(patch.name);
      if (patch.announcement !== undefined) setNoticeDraft(patch.announcement);
    }
  };

  return (
    <div className="mb-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[13px] font-semibold text-zh-ink">群资料</span>
        <button
          type="button"
          onClick={onClose}
          className="text-[12px] px-3 py-1 rounded-full border border-zh-line bg-zh-card text-zh-ink-2 cursor-pointer transition-colors hover:text-zh-ink"
        >
          完成
        </button>
      </div>

      <NameField value={nameDraft} onChange={setNameDraft} onSubmit={() => void submit()} />
      <NoticeField value={noticeDraft} onChange={setNoticeDraft} />

      <div className="flex items-center justify-end gap-2 mt-2">
        {nameEmpty && (
          <span className="text-[11px]" style={{ color: 'rgb(var(--zh-danger-700))' }}>
            群名不能为空
          </span>
        )}
        <button
          type="button"
          onClick={() => void submit()}
          disabled={!canSave}
          title={running ? '发言进行中，暂不能改群资料' : undefined}
          className="px-3 py-1.5 rounded-lg text-[12px] font-medium text-white border-none cursor-pointer transition-colors bg-brand-600 hover:bg-brand-800 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  );
}
