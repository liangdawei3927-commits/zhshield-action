/**
 * 群设置弹窗：群名 + 群公告 + 邀请哪几家 Agent。
 *
 * ## 为什么不用 `window.prompt`
 *
 * 改名原来写的是 `window.prompt('群名', g.name)`。但 Electron 的渲染进程
 * **没有实现 `prompt`**（Chromium 里它是被禁用的对话框 API），点「改」只会往
 * 控制台打 `prompt() is not supported` —— 桌面版等于没有改名功能。
 *
 * ## 为什么把「邀请 Agent」也放进这个弹窗
 *
 * 群的三个可配置项（名字 / 公告 / 成员）是同一件事的三个面：都在决定
 * 「这个群是什么」。分成三个入口时，用户要在侧边栏小图标、Agent 栏、
 * 输入区之间来回找，而它们各自只改一样东西。合成一个弹窗后，
 * 侧边栏那个「+」一次就能配好。
 *
 * ## 编辑模式的来历（2026-11-26 后暂无入口）
 *
 * 行尾铅笔曾经用同一个弹窗做「编辑」（改群名 / 群公告 / 邀请 Agent）。
 * 用户后来要求删掉铅笔（「没用了」），于是当前唯一调用方只传 `group: null`。
 * `group` 参数与回填逻辑**故意保留**：它们是这个组件的一半语义，
 * 将来若把入口挪到别处（例如点击栏头的群名）不用重写。
 *
 * ## 为什么初值直接进 useState、调用处还要给 `key`
 *
 * 初值放进 effect 的话，首帧会先闪一个空输入框。调用方在每次打开时换 `key`，
 * 重挂载一次，初值天然正确，也就不需要「用 effect 把旧值同步过去」这种容易漏的写法，
 * 取消后也不会把上次写了一半的名字/公告带进下一次。
 *
 * 提交内容由 `group-editor-logic.ts` 折算（只给改动项、校验在那一处），
 * 本组件只管把用户输入原样交出去。
 */
import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { ChatGroupSummary } from './chat-contract';
import {
  ANNOUNCEMENT_MAX,
  NAME_MAX,
  allProvidersSelected,
  canSaveDraft,
  initialDraft,
  planGroupSave,
  setAllProviders,
  toggleProvider,
} from './group-editor-logic';
import type { ProviderCatalogEntry } from './provider-catalog';
import { useProviderOrder } from './provider-order-context';
import { ProviderBadge } from './ProviderLogo';
import { ModalShell } from '../components/ui/ModalShell';

/** 对话框的草稿状态与提交动作（抽出来让主组件只负责布局） */
function useGroupEditorDraft(
  group: ChatGroupSummary | null,
  /* 新建时用来避开重名；编辑已有群时无意义（见 `initialDraft`） */
  existingNames: readonly string[],
  saving: boolean,
  onSave: (plan: ReturnType<typeof planGroupSave>) => void,
) {
  const [draft, setDraft] = useState(() => initialDraft(group, existingNames));
  const canSave = canSaveDraft(draft) && !saving;

  const submit = (): void => {
    if (!canSave) return;
    const plan = planGroupSave(draft, group);
    if (!plan.error) onSave(plan);
  };

  // 厂商目录顺序（用户可拖排）：全选要按这个顺序，头像拼图才不会跳
  const { order, providers } = useProviderOrder();
  const allSelected = allProvidersSelected(draft.providers);

  return {
    draft,
    setDraft,
    canSave,
    submit,
    providers,
    allSelected,
    toggleAll: (): void => setDraft((d) => setAllProviders(d, !allProvidersSelected(d.providers), order)),
    toggleOne: (id: string): void => setDraft((d) => toggleProvider(d, id)),
  };
}

export function GroupEditorDialog({
  open,
  group,
  existingNames = [],
  saving = false,
  onSave,
  onCancel,
}: {
  /** 关闭时传 false（此时 group 无意义） */
  open: boolean;
  /** 正在编辑的群；null = 新建 */
  group: ChatGroupSummary | null;
  /**
   * 已有群名（新建时用来避开重名）。
   *
   * 不给也不会坏（退回固定「新群聊」），但线上必须给：否则弹窗里显示
   * 一个名字、保存后主进程改成另一个，用户会以为系统改了他的输入。
   */
  existingNames?: readonly string[];
  /** 保存中：禁用按钮 —— 建群重复点击会建出两个群 */
  saving?: boolean;
  onSave: (plan: ReturnType<typeof planGroupSave>) => void;
  onCancel: () => void;
}) {
  const { draft, setDraft, canSave, submit, providers, allSelected, toggleAll, toggleOne } =
    useGroupEditorDraft(group, existingNames, saving, onSave);
  const nameRef = useRef<HTMLInputElement>(null);
  const editing = group !== null;

  // 挂载即聚焦并全选原名：改名多是「改一两个字」，不该让用户先全删一遍
  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  if (!open) return null;

  return (
    <ModalShell
      ariaLabel={editing ? '编辑群设置' : '新建群聊'}
      onDismiss={onCancel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <DialogIntro editing={editing} />

      <MetaFields
        name={draft.name}
        announcement={draft.announcement}
        nameRef={nameRef}
        onName={(v) => setDraft({ ...draft, name: v.slice(0, NAME_MAX) })}
        onAnnouncement={(v) => setDraft({ ...draft, announcement: v.slice(0, ANNOUNCEMENT_MAX) })}
        onSubmit={submit}
      />

      <PickerHeading allSelected={allSelected} onToggleAll={toggleAll} />
      <AgentPickList providers={providers} chosen={draft.providers} onToggle={toggleOne} />

      <DialogFooter
        canSave={canSave}
        saving={saving}
        editing={editing}
        onCancel={onCancel}
        onSave={submit}
      />
    </ModalShell>
  );
}

/**
 * 标题 + 一句说明。
 *
 * 抽出来只为压主组件的行数（门禁 80 行），但顺带把「这个弹窗管三件事」
 * 的解释收在一处 —— 标题上写「新建群聊 / 编辑群设置」，副标题说明三个字段各自的意义。
 */
function DialogIntro({ editing }: { editing: boolean }) {
  return (
    <>
      <h3 className="text-base font-bold text-zh-ink m-0 mb-1">
        {editing ? '编辑群设置' : '新建群聊'}
      </h3>
      <p className="text-[12px] text-zh-ink-2 m-0 mb-4">
        群名就是这段会话的标题；公告进群就能看到；成员决定谁能在群里发言。
      </p>
    </>
  );
}

/**
 * 群名 + 群公告两个字段。
 *
 * 从主组件抽出的原因：主组件已到 133 行（阈值 80），而这两块是可独立描述的
 * 「受控输入」—— 事件处理也从这里走，主组件只剩「提交 / 勾选 / 关闭」三个。
 * 字数计数与 `maxLength` 同源（`NAME_MAX` / `ANNOUNCEMENT_MAX`），不各写一个数。
 */
function MetaFields({
  name,
  announcement,
  nameRef,
  onName,
  onAnnouncement,
  onSubmit,
}: {
  name: string;
  announcement: string;
  nameRef: Ref<HTMLInputElement>;
  onName: (v: string) => void;
  onAnnouncement: (v: string) => void;
  onSubmit: () => void;
}) {
  return (
    <>
      <label className="block text-[12px] font-medium text-zh-ink mb-1" htmlFor="zh-group-name">
        群名称
      </label>
      <input
        id="zh-group-name"
        ref={nameRef}
        value={name}
        onChange={(e) => onName(e.target.value)}
        onKeyDown={(e) => {
          // Enter = 提交：这个弹窗只有一个主输入框，多按一次 Tab 去点按钮是多余动作
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit();
          }
        }}
        maxLength={NAME_MAX}
        placeholder="例如：产品研发群"
        aria-label="群名称"
        className="w-full px-3 py-2 text-[13px] rounded-lg border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand"
      />

      <div className="flex items-baseline justify-between mt-4 mb-1">
        <label className="text-[12px] font-medium text-zh-ink" htmlFor="zh-group-notice">
          群公告
        </label>
        <span className="text-[11px] text-zh-ink-2">
          {announcement.length}/{ANNOUNCEMENT_MAX}
        </span>
      </div>
      <textarea
        id="zh-group-notice"
        value={announcement}
        onChange={(e) => onAnnouncement(e.target.value)}
        rows={3}
        maxLength={ANNOUNCEMENT_MAX}
        placeholder="可选。比如：本群只讨论技术方案，结论请同步到文档。"
        aria-label="群公告"
        className="w-full resize-none px-3 py-2 text-[13px] leading-relaxed rounded-lg border border-zh-line bg-zh-card text-zh-ink outline-none focus:border-brand"
      />
    </>
  );
}

/** 取消 / 创建两个按钮。单独成组件只为让主组件读起来是「一屏表单」而不是一串按钮属性 */
function DialogFooter({
  canSave,
  saving,
  editing,
  onCancel,
  onSave,
}: {
  canSave: boolean;
  saving: boolean;
  editing: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex items-center justify-end gap-3 mt-4">
      <button
        type="button"
        onClick={onCancel}
        className="px-4 py-2 rounded-lg text-sm font-medium text-zh-ink-2 bg-zh-panel hover:bg-zh-line border-none cursor-pointer transition-colors"
      >
        取消
      </button>
      <button
        type="button"
        onClick={onSave}
        disabled={!canSave}
        className="px-4 py-2 rounded-lg text-sm font-medium text-white border-none cursor-pointer transition-colors bg-brand-600 hover:bg-brand-800 disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {saving ? '保存中…' : editing ? '保存' : '创建'}
      </button>
    </div>
  );
}

/**
 * 成员区标题 + 全选开关。
 *
 * 全选做成**可回切**的「全选 / 取消全选」文字胶囊（不是一次性动作）：五家全勾上后
 * 按钮原地变成「取消全选」，用户不用一家一家退。视觉上复用勾选行同款品牌浅底
 * 令牌（`bg-brand-50 / text-brand-700 / hover:bg-brand-100`），放在标题右端不占列表行高。
 */
function PickerHeading({
  allSelected,
  onToggleAll,
}: {
  allSelected: boolean;
  onToggleAll: () => void;
}) {
  return (
    <div className="flex items-center justify-between mt-4 mb-1">
      <p className="text-[12px] font-medium text-zh-ink m-0">邀请 Agent 进群</p>
      <button
        type="button"
        onClick={onToggleAll}
        aria-label={allSelected ? '取消全选所有 Agent' : '全选所有 Agent'}
        className="text-[11px] font-medium rounded-full px-2 py-0.5 border-none cursor-pointer transition-colors bg-brand-50 text-brand-700 hover:bg-brand-100"
      >
        {allSelected ? '取消全选' : '全选'}
      </button>
    </div>
  );
}

/**
 * 五家厂商的勾选列表。
 *
 * 抽成子组件的原因：主组件已经碰到「单组件 150 行」的门禁线，而这段是可
 * 独立描述的重复结构（图标 + 名字 + 一句职责）。勾选态用品牌浅底而不是
 * 只靠一个小勾 —— 用户一眼要能数清「这个群里有几个人」。
 *
 * 图标统一走 `ProviderBadge`：与一级竖栏 / 群头像 / 发言气泡同源的官方 LOGO。
 * 2026-11-26 前这里拿 `catalog.color + glyph` 自己画字母方块，竖栏换成
 * 官方图形后它不会自动跟着变 —— 这是「建群弹窗里图标还是旧的」的根因。
 */
function AgentPickList({
  providers,
  chosen,
  onToggle,
}: {
  /** 已按侧边栏偏好排好序的目录条目；与侧边栏同源，拖动后这里跟着变 */
  providers: readonly ProviderCatalogEntry[];
  chosen: readonly string[];
  onToggle: (id: string) => void;
}) {
  const none = chosen.length === 0;
  return (
    <>
      <div className="flex flex-col gap-1" role="group" aria-label="邀请 Agent 进群">
        {providers.map((p) => {
          const checked = chosen.includes(p.id);
          return (
            <label
              key={p.id}
              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer border ${
                checked ? 'border-brand-200 bg-brand-50' : 'border-zh-line bg-zh-card'
              }`}
            >
              <input
                type="checkbox"
                className="sr-only"
                checked={checked}
                onChange={() => onToggle(p.id)}
                aria-label={`邀请 ${p.label} 进群`}
              />
              <span
                aria-hidden="true"
                className="shrink-0 w-4 h-4 rounded flex items-center justify-center text-[10px] font-bold text-white"
                style={{
                  background: checked ? 'rgb(var(--zh-brand))' : 'transparent',
                  border: checked ? 'none' : '1px solid rgb(var(--zh-line))',
                }}
              >
                {checked ? '✓' : ''}
              </span>
              {/* 与侧边栏 / 群头像 / 发言气泡同源：官方图形 + 官方品牌色，
                  不再用 catalog 的 color + glyph 自己画字母方块（会与竖栏 LOGO 漂移） */}
              <ProviderBadge provider={p.id} size={20} />
              <span className="min-w-0 flex flex-col">
                <span className="text-[12px] font-medium text-zh-ink">{p.label}</span>
                <span className="text-[11px] leading-snug text-zh-ink-2 truncate">{p.duty}</span>
              </span>
            </label>
          );
        })}
      </div>
      {none && (
        <p className="text-[11px] m-0 mt-1.5" style={{ color: 'rgb(var(--zh-danger-700))' }}>
          至少勾一家，否则这个群里没有人能发言。
        </p>
      )}
      <p className="text-[11px] leading-snug text-zh-ink-2 m-0 mt-1.5">
        这里管的是内置厂商；在「管理Agent」里自建的成员不会被这里改动。
      </p>
    </>
  );
}
