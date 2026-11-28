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
import { DocReader } from '../docs/DocReader';
import { verifyScopeLabel } from '../agent-verify/verify-logic';

/** 中间内容区：打开文档就读正文，否则是当前群的对话流；没有会话时给空态 + 重试 */
export function ChatCenter({ vm }: { vm: ChatPageVm }) {
  return (
    <div className="flex-1 flex flex-col min-w-0 bg-zh-bg">
      {vm.docOpen ? (
        <DocReader
          docs={vm.docs}
          onClose={() => vm.setDocOpen(false)}
          // 预填输入框后回到对话流：用户立刻能看到「送进去的是什么」，
          // 并接着在同一个输入框里补自己的问题。不自动发送 —— 见 DocReader 注释
          onSendToChat={(message) => {
            vm.setDraft(message);
            vm.setDocOpen(false);
          }}
        />
      ) : vm.chat.activeId === null ? (
        <EmptyTopicView
          group={vm.activeGroup}
          verifyScope={vm.verify.request ? verifyScopeLabel(vm.verify.request) : null}
          onRetry={vm.retry}
        />
      ) : (
        <TopicPane
          chat={vm.chat}
          groups={vm.groups}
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
          showAgents={vm.showAgents}
          bottomRef={vm.bottomRef}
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

/** 两个页面级弹窗：删群确认 + 群设置（新建） */
export function ChatPageDialogs({ vm }: { vm: ChatPageVm }) {
  const target = vm.pendingRemoveGroup;
  return (
    <>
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
        saving={vm.savingGroup}
        onSave={(plan) => void vm.createGroup(plan)}
        onCancel={vm.closeEditor}
      />
    </>
  );
}
