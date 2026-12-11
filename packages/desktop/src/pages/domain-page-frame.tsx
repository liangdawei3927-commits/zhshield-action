import type { ReactNode } from 'react';
import type { ScoreDimension } from '@zh/shared';
import type { DomainDetailPageState } from '../hooks/useDomainDetailEntry';
import { DomainSnapshotReport } from '../components/business/DomainSnapshotReport';

/**
 * 分类页三分支骨架：快照视图 → 详情视图 → 主页。
 *
 * 为什么抽这一层：依赖 / 垃圾 / 性能 / 技术债四个页面的这段判定逐字相同
 * （快照分支只差 dimension 与图标），抽走后每页只声明「详情怎么画」和主页内容，
 * 「快照优先于详情」「在主页时不进详情」两条口径只剩一份实现。
 *
 * 重构页与安全页不接这一层：它们各自还有独立视图状态，走更底层的
 * 「快照 + 读回」装配，不经过域详情合并入口。
 */
export interface DomainPageFrameProps<T> {
  /** 快照视图的评分维度（与兜底页一致） */
  dimension: ScoreDimension;
  /** 分类图标（各页自己的 NavGlyph） */
  icon: ReactNode;
  /** 域详情合并入口的返回值 */
  detail: DomainDetailPageState<T>;
  /** 详情视图：拿到报告后由各页自己渲染 */
  renderDetail: (report: T) => ReactNode;
  /** 主页分支内容（找不到详情时展示） */
  children: ReactNode;
}

export function DomainPageFrame<T>({
  dimension,
  icon,
  detail,
  renderDetail,
  children,
}: DomainPageFrameProps<T>) {
  if (detail.showSnapshot) {
    return <DomainSnapshotReport dimension={dimension} icon={icon} {...detail.snapshotViewProps} />;
  }

  if (detail.detailReport && !detail.showHome) {
    return <>{renderDetail(detail.detailReport)}</>;
  }

  return <>{children}</>;
}
