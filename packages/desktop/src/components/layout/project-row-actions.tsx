/**
 * 侧边栏项目行的行内动作按钮（画像 / 报告 / 移除）。
 *
 * 从 `sidebar-projects.tsx` 拆出：那个文件已到 405 行（阈值 400），而这一组按钮
 * 自带图形与点击回调，本身就是「一列可点的图标」这样一件完整的事。
 *
 * ## 2026-11-26：删掉行尾那枚「切到 Agent 工作区」
 *
 * 用户原话：「把侧边栏的项目管理里面的『切换到 Agent 多模型讨论』按钮删除，
 * 应该顶部导航栏已经有了 Agent 页面切换按钮了」。同一个动作有两个入口时，
 * 用户会先怀疑「这两个是不是不一样」，而它们其实完全等价（都调 `onToggleWorkspace`）。
 * 顶部那条是常驻可见的，这里那枚只在悬停时出现 —— 留常驻的那个。
 *
 * ## 2026-12：删掉「多 Agent 圆桌」那枚
 *
 * 圆桌页整块下线（用户：多 Agent 圆桌功能其实是有问题的）。它的用途已被
 * 结果页的「多Agent核实」覆盖：那枚按钮直接带着当前分类的问题去 Agent 群聊，
 * 用户不必先跳到一张空页面再从下拉里找问题。
 *
 * 文档已迁到 Agent 工作区右侧栏（2026-11-25），不再作为盾侧页面入口。
 */
import type { ReactNode } from 'react';
import { SectionIcon } from '../ui/Icons';
import { useT } from '../../i18n';

/** 行内动作只需要项目的展示名与路径，不依赖完整 ProjectInfo */
export interface ProjectRowRef {
  name: string;
  path: string;
}

/** 行内动作按钮的公共外观：三枚按钮只差图标、危险色与是否右留白 */
function RowActionButton({
  onClick,
  label,
  title,
  danger,
  children,
}: {
  onClick: () => void;
  label: string;
  title?: string;
  danger?: boolean;
  children: ReactNode;
}) {
  const tone = danger
    ? 'hover:text-danger-500 hover:bg-danger-50'
    : 'hover:text-zh-ink-2 hover:bg-zh-panel';
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={title}
      className={`${danger ? 'shrink-0 mr-2' : 'shrink-0'} flex items-center justify-center w-7 h-7 rounded-md border-none cursor-pointer text-zh-muted ${tone} transition-colors`}
    >
      {children}
    </button>
  );
}

/**
 * 行内动作图标外壳：复用 `Icons.tsx` 的 `SectionIcon`（14×14、2 描边）。
 *
 * 曾经这里有一份 13×13 的同构外壳 —— 与共享外壳只差 1px，重构门禁把它记为跨文件重复。
 * 那一像素肉眼不可见，不值得为它养第二份 svg 属性表。
 */
const RowGlyph = SectionIcon;

/** 项目画像（人像） */
function ProfileGlyph() {
  return (
    <RowGlyph>
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </RowGlyph>
  );
}

/** 报告中心（文档） */
function ReportsGlyph() {
  return (
    <RowGlyph>
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6M8 13h8M8 17h5" />
    </RowGlyph>
  );
}

/** 删除项目（垃圾桶） */
function TrashGlyph() {
  return (
    <RowGlyph>
      <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6M14 11v6" />
    </RowGlyph>
  );
}

export interface ProjectRowActionsProps {
  project: ProjectRowRef;
  index: number;
  onClose: () => void;
  onRequestDelete: (p: ProjectRowRef) => void;
  onOpenProjectProfile: (project: ProjectRowRef, index: number) => void;
  onOpenProjectReports: () => void;
}

export function ProjectRowActions({
  project,
  index,
  onClose,
  onRequestDelete,
  onOpenProjectProfile,
  onOpenProjectReports,
}: ProjectRowActionsProps) {
  const t = useT();
  return (
    <>
      <RowActionButton
        onClick={() => {
          onOpenProjectProfile(project, index);
          onClose();
        }}
        label={t('layout.profile')}
      >
        <ProfileGlyph />
      </RowActionButton>
      <RowActionButton
        onClick={onOpenProjectReports}
        label={t('nav.reports')}
        title={t('nav.reports')}
      >
        <ReportsGlyph />
      </RowActionButton>
      <RowActionButton
        onClick={() => onRequestDelete(project)}
        label={t('layout.deleteProject', { name: project.name })}
        danger
      >
        <TrashGlyph />
      </RowActionButton>
    </>
  );
}
