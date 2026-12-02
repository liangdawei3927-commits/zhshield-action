/**
 * 主区内容与页面级弹窗（从 ChatPage 的 JSX 里拆出）。
 *
 * ## 为什么单独成文件而不是塞进 `chat-page-views.tsx`
 *
 * views 那个文件是「消息区长什么样」（头像、气泡、输入框、公告横幅），
 * 而这里管的是**装配**：文档阅读区与对话流二选一、两个弹窗挂在页面根节点。
 * 前者随聊天样式改，后者随页面结构改，混在一起之后
 * `chat-page-views.tsx` 会越过 400 行文件阈值，且两种改动互相干扰。
 *
 * ## 弹窗为什么必须在侧边栏之外
 *
 * 左右两栏都是 `overflow: auto`，`position: fixed` 的后代会被裁掉 ——
 * 弹窗必须挂在这个页面的根节点上（也就是这里），不能挂在 GroupSidebar 内部。
 */
import type { ChatPageVm } from './chat-page-core';
import { EmptyTopicView, RemoveGroupDialog, TopicPane } from './chat-page-views';
import { GroupEditorDialog } from './GroupEditorDialog';
import { AttachmentPreview } from './AttachmentPreview';
import { DocReader } from '../docs/DocReader';
import { verifyScopeLabel } from '../agent-verify/verify-logic';
import { useT } from '../i18n';
import { useToast } from '../components/ui/toast-logic';

/** 中间内容区：打开文档就读正文，否则是当前群的对话流；没有会话时给空态 + 重试 */
export function ChatCenter({ vm }: { vm: ChatPageVm }) {
  const t = useT();
  const { toast } = useToast();
  return (
    <div className="flex-1 flex flex-col min-w-0 bg-zh-bg">
      {vm.docOpen ? (
        <DocReader
          docs={vm.docs}
          onClose={() => vm.setDocOpen(false)}
          /**
           * 复制完成后的回执。
           *
           * 不回到对话流、也不预填输入框：复制的产物进的是系统剪贴板，
           * 用户要去哪个群贴、贴几次都是他自己的事 —— 把界面强行切走反而打断阅读。
           *
           * 检出结果在这里口头提醒而不是塞进剪贴板：剪贴板要保持成一段能贴进任意
           * 窗口的干净路径，多一段警告就成了莫名其妙的噪声；但注入的风险是真实的
           * （AI 用 Read 打开后照样会读到正文），所以不能不说。
           */
          onCopied={(outcome, where) => {
            if (!outcome.ok) {
              toast(t('toast.copyFailed'), 'error');
              return;
            }
            if (outcome.findings.length === 0) {
              toast(t('docs.copiedPathHint', { path: where }), 'success');
              return;
            }
            const lines = outcome.findings.map((f) => f.line).join('、');
            toast(t('docs.copiedPathWithRisk', { path: where, lines }), 'warning');
          }}
        />
      ) : vm.chat.activeId === null ? (
        <EmptyTopicView
          group={vm.activeGroup}
          hasGroups={vm.groups.groups.length > 0}
          verifyScope={vm.verify.request ? verifyScopeLabel(vm.verify.request) : null}
          onRetry={vm.retry}
        />
      ) : (
        <TopicPane
          chat={vm.chat}
          groups={vm.groups}
          solo={vm.solo}
          groupName={vm.activeGroup?.name ?? ''}
          announcement={vm.activeGroup?.announcement ?? ''}
          missing={vm.missing}
          docsEntry={{
            count: vm.docs.openPaths.length,
            open: () => vm.setDocOpen(true),
          }}
          draft={vm.draft}
          mention={vm.mention}
          attachments={vm.attachments}
          picking={vm.attach.picking}
          projectPath={vm.projectPath}
          onPickAttachment={vm.attach.pick}
          onRemoveAttachment={vm.attach.remove}
          onPreviewAttachment={vm.setAttachmentPreview}
          showAgents={vm.showAgents}
          scrollRef={vm.scrollRef}
          setDraft={vm.setDraft}
          setMention={vm.setMention}
          setShowAgents={vm.setShowAgents}
          onRemoveAgent={vm.removeAgent}
          onAddProvider={async (provider) => {
            await vm.addProvider(provider);
          }}
          unusedProviders={vm.unusedProviders}
          send={vm.send}
          t={vm.t}
        />
      )}
    </div>
  );
}

/** 页面级弹窗：删群确认 + 群设置 + 附件大图 */
export function ChatPageDialogs({ vm }: { vm: ChatPageVm }) {
  const target = vm.pendingRemoveGroup;
  return (
    <>
      {/*
        看图浮层。挂这里而不是输入卡片里：卡片是 `Bounce`（带 transform），
        `fixed` 后代会被它当成包含块，遮罩就只盖住那张卡片了。
      */}
      <AttachmentPreview item={vm.attachmentPreview} onClose={() => vm.setAttachmentPreview(null)} />

      <RemoveGroupDialog
        target={target}
        onConfirm={() => {
          if (target) void vm.groups.removeGroup(target.id);
          vm.setPendingRemoveGroup(null);
        }}
        onCancel={() => vm.setPendingRemoveGroup(null)}
      />

      {/*
        `key` 跟着 open 换：弹窗只在挂载时取初值（见 GroupEditorDialog 注释），
        复用同一个实例会让上一次取消时写的名字/公告留在下一次打开里。
        只有新建一种模式，`group` 恒为 null。
      */}
      <GroupEditorDialog
        key={vm.editorOpen ? 'new-group' : 'closed'}
        open={vm.editorOpen}
        group={null}
        // 传当前群名列表：默认名据此避开重名，弹窗里看到的就是最终落库的名字
        existingNames={vm.groups.groups.map((g) => g.name)}
        saving={vm.savingGroup}
        onSave={(plan) => void vm.createGroup(plan)}
        onCancel={vm.closeEditor}
      />
    </>
  );
}
