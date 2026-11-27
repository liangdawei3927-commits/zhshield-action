/**
 * 分类动作条：「多Agent核实」+「全部复制到AI」（VerifyActionsRow.tsx）
 *
 * ## 为什么这两个按钮必须成对出现
 *
 * 用户面对一类问题只有两个真实选择：
 * 1. **不信这些结论** → 核实（让多家交叉验证是否属实、怎么修）；
 * 2. **信了，要动手** → 复制（把清单交给自己的 AI 工具去改）。
 * 顺序也是这个顺序：先判真伪，再谈修改。
 *
 * ## 为什么要收成一个组件
 *
 * 十个结果页各写一遍这两个按钮时，重构门禁实测出同一段代码被复制到
 * 七个文件里。重复的代价不只是难看：有人把「先核实再复制」的顺序调换、
 * 或给某一页漏掉核实入口，都不会有任何测试报警。
 */
import { useT } from '../../i18n';
import { CopyAllToAiButton } from './CopyAllToAiButton';
import { VerifyWithAgentsButton } from './VerifyWithAgentsButton';
import type { AiFixIssue } from '../../utils/copyToAi';

export function VerifyActionsRow({
  issues,
  title,
  domainLabel,
  onCopyAll,
  className,
}: {
  issues: readonly AiFixIssue[];
  /** 分类标题（如「重复代码」），进核实的群名 */
  title: string;
  /** 域展示名（`t('nav.*')`），进核实的群名 */
  domainLabel: string;
  onCopyAll: () => void;
  className?: string;
}) {
  const t = useT();
  return (
    <div className={`flex items-center gap-2 shrink-0${className ? ` ${className}` : ''}`}>
      <VerifyWithAgentsButton request={{ issues: [...issues], title, domainLabel }} />
      <CopyAllToAiButton onClick={onCopyAll} label={t('common.copyAllToAi')} />
    </div>
  );
}
