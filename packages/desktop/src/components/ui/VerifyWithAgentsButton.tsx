/**
 * 「多Agent核实」按钮（VerifyWithAgentsButton.tsx）
 *
 * 放在各分类「全部复制到AI」旁边。点一下：带着当前这一整类问题切到 Agent
 * 群聊，按分类建群、拉多家厂商交叉核实「这些结论是否属实」并给修复方案。
 *
 * ## 为什么整组核实与单条核实是同一个组件
 *
 * 用户要的是「把这一批问题拿去核实」。单条也走整组那条链路（issues 只有
 * 一个元素）—— 两条链路会各自演化出不同的提示词与建群规则，
 * 最后「一条」与「一类」的核实结论口径不同，没法互相参照。
 *
 * ## 为什么不用「讨论」
 *
 * 旧按钮叫「讨论」/「讨论整组」，语义是「要不要改」。而扫描器的结论本身
 * 不可信，用户第一步要问的是「它说得对吗」。名字跟着任务走：核实。
 */
import { useCallback } from 'react';
import { useT } from '../../i18n';
import { Bounce } from './Bounce';
import { useVerifySeed } from '../../contexts/VerifySeedContext';
import type { AiFixIssue } from '../../utils/copyToAi';
import type { VerifyRequest } from '../../agent-verify/verify-logic';
import { isVerifiable, verifyScopeLabel, verifyTitleFor } from '../../agent-verify/verify-logic';

export function VerifyWithAgentsButton({
  request,
  className,
  /** 胶囊（分类头部，与「全部复制到AI」同形）或小号（问题行内） */
  shape = 'capsule',
}: {
  request: VerifyRequest;
  className?: string;
  shape?: 'capsule' | 'pill';
}) {
  const t = useT();
  const seedApi = useVerifySeed();

  const onClick = useCallback(() => {
    if (!seedApi || !isVerifiable(request)) return;
    seedApi.launch(request);
  }, [seedApi, request]);

  // 依赖缺失时整个按钮不渲染：点了没反应比没有按钮更糟
  if (!seedApi) return null;
  // 空分类不渲染：让它出现等于邀请用户核实「没有问题的问题」
  if (!isVerifiable(request)) return null;

  const shapeClass =
    shape === 'capsule'
      ? 'rounded-full px-4 py-1.5 text-xs font-semibold'
      : 'px-2 py-0.5 rounded text-[11px] font-medium';

  return (
    <Bounce
      as="button"
      onClick={onClick}
      title={t('agentVerify.buttonTitle', { scope: verifyScopeLabel(request) })}
      className={`${shapeClass} text-brand-700 bg-brand-50 hover:bg-brand-100 border-none cursor-pointer shrink-0${className ? ` ${className}` : ''}`}
    >
      {t('agentVerify.button')}
    </Bounce>
  );
}

/**
 * 单条问题的核实入口（问题行内用）。
 *
 * 七个结果页的行内按钮长得一模一样（一条问题 → 一个核实入口），只在
 * 域名文案与对齐方式上有差别。每页各写一遍 `request={{ issues: [...],
 * title: verifyTitleFor(issue), domainLabel: ... }}` 会被重构门禁判重复，
 * 更要紧的是有人改了群名规则只改一半页。收成一个组件后，规则只有一处。
 */
export function VerifySingleIssueButton({
  issue,
  domainLabel,
  className,
}: {
  issue: AiFixIssue;
  /** 域展示名（`t('nav.*')`），进核实的群名 */
  domainLabel: string;
  className?: string;
}) {
  return (
    <VerifyWithAgentsButton
      shape="pill"
      className={className}
      request={{ issues: [issue], title: verifyTitleFor(issue), domainLabel }}
    />
  );
}
