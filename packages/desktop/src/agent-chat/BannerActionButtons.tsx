/**
 * 横幅右侧的「主操作 + 忽略」按钮组（三条提案横幅共用）。
 *
 * ## 为什么值得单独一个文件
 *
 * 档案提案、交接确认、参谋拟令三个横幅各写一遍同款按钮对，先是样式
 * 漂移（一处改了圆角另一处没改），后来直接被门禁判成 duplicated-code。
 * 按钮文案不同（确认写入 / 确认交接 / 复制指令），形状完全相同 ——
 * 收成一处之后，「主按钮长什么样」只有一个答案。
 */
import { PrimaryButton } from '../components/ui/PrimaryButton';
import { SecondaryButton } from '../components/ui/SecondaryButton';

/**
 * 提案横幅的外壳（底色 + 左右排布 + 底边线）。
 *
 * 档案提案 / 交接确认 / 参谋拟令三条横幅共用同一个形状，各写一遍时
 * 样式已漂移过（一处改了间距另一处没改），也被门禁判成 duplicated-code。
 * 只包壳、不管内容：每条横幅的正文结构各自不同，硬统一会把说明挤变形。
 */
export function BannerShell({
  children,
  testId,
}: {
  children: React.ReactNode;
  /** 测试锚点；缺省不带 `data-testid`，避免存量快照漂移 */
  testId?: string;
}) {
  return (
    <div
      className="px-4 py-2 shrink-0 flex items-center gap-3 border-b border-zh-line"
      style={{ background: 'rgb(var(--zh-bg-tertiary))' }}
      data-testid={testId}
    >
      {children}
    </div>
  );
}

export function BannerActionButtons({
  primaryLabel,
  onPrimary,
  onDismiss,
  disabled = false,
}: {
  primaryLabel: string;
  onPrimary: () => void;
  onDismiss: () => void;
  /** 有轮次在跑时两颗一起禁用：主进程同一窗口只允许一个进行中的任务 */
  disabled?: boolean;
}) {
  return (
    <>
      <PrimaryButton
        onClick={onPrimary}
        disabled={disabled}
        className="shrink-0 h-7 px-3 text-[12px]"
      >
        {primaryLabel}
      </PrimaryButton>
      <SecondaryButton onClick={onDismiss} disabled={disabled} className="shrink-0 h-7 px-3 text-[12px]">
        忽略
      </SecondaryButton>
    </>
  );
}
