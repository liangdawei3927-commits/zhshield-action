/**
 * 参谋拟令横幅（26 号稿 S3）。
 *
 * ## 为什么是「复制」而不是「派发」
 *
 * 参谋没有写权限，项目群里的执行者能改文件——一键派发等于让参谋间接拿到
 * 写权限，且之后无法回答「这条改动是谁让做的」。所以这里只给两颗按钮：
 * 复制（用户带走，亲手派给项目群）与忽略（只是不看了，指令仍留在会话记录里）。
 *
 * ## 为什么复制要点名「去哪儿粘贴」
 *
 * 用户复制之后多半会切到项目群，但「粘贴进输入框、选执行档、点发送」这三步
 * 一步都不能少。说明摆在这里，比事后再想起来去翻文档强。
 *
 * ## 复制失败为什么要有提示
 *
 * 远端（Preview / 打包版沙箱）里 `navigator.clipboard` 可能被拒。静默失败
 * 的话用户会以为「点了没反应」；提示一句「请手动复制」并选中文本，兜底不丢内容。
 */
import { useState } from 'react';
import type { OrderProposal } from './chat-order';
import { formatOrderForHandoff } from './chat-order';
import { BannerActionButtons, BannerShell } from './BannerActionButtons';

export function StaffOrderBanner({
  order,
  onDismiss,
}: {
  order: OrderProposal;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const pick = (state: 'ok' | 'failed') => {
    setCopied(state);
    // 提示是一次性反馈：两秒后收回，横幅继续显示指令本身
    window.setTimeout(() => setCopied(null), 2000);
  };

  const copy = (): void => {
    const text = formatOrderForHandoff(order);
    // 优先异步剪贴板；失败（无权限 / 非安全上下文）时退回同步方案
    const fallback = (): void => {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(area);
        pick(ok ? 'ok' : 'failed');
      } catch {
        pick('failed');
      }
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => pick('ok'), fallback);
    } else {
      fallback();
    }
  };

  return (
    <BannerShell testId="staff-order-banner">
      <span className="flex-1 min-w-0">
        <span className="block text-[13px] font-medium text-zh-ink truncate">
          参谋拟令：可复制后到项目群签发
        </span>
        <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
          指令：{order.instruction}
        </span>
        <span className="block text-[12px] text-zh-ink-2 mt-0.5 truncate">
          验收：{order.acceptance}
        </span>
        <span className="block text-[11px] text-zh-ink-2 mt-0.5">
          {copied === 'ok'
            ? '已复制。粘贴到项目群的输入框，选执行档发送即可。'
            : copied === 'failed'
              ? '复制失败（剪贴板被系统拒绝），请手动选中上面的文字复制。'
              : '复制后切到项目群粘贴，点发送即等于由你签发。'}
        </span>
      </span>
      <BannerActionButtons primaryLabel="复制指令" onPrimary={copy} onDismiss={onDismiss} />
    </BannerShell>
  );
}
