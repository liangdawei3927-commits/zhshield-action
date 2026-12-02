/**
 * 厂商官方 LOGO 与徽标（常亮模式）。
 *
 * 一级 Agent 竖栏里每家都显示自己的品牌图形，且**恒为饱和彩色**；
 * 群行头像、成员条、发言气泡也统一走这里，避免「同一家在两处长得不一样」。
 * 状态（在不在群）由 `ProviderRail` 的小勾角标与 title / aria 承担，不再靠明暗。
 *
 * 图形与官方品牌色数据见 `provider-logos.ts`；这里只负责尺寸与填色。
 */
import { providerColor, providerGlyph } from './provider-catalog';
import { PROVIDER_LOGO_SPECS, providerBrandColors } from './provider-logos';
import { STAFF_AGENT_KEY } from './staff-mark';
import { StaffAvatar } from './StaffMark';

export function ProviderLogo({
  provider,
  size = 21,
  color = '#fff',
  fallback,
}: {
  provider: string;
  size?: number;
  color?: string;
  /** 未知厂商时不白屏：回落到目录里的单字符徽标 */
  fallback?: string;
}): JSX.Element {
  const spec = PROVIDER_LOGO_SPECS[provider];
  if (!spec) return <span className="text-[15px] font-semibold">{fallback ?? '?'}</span>;
  // 官方指南要求「符号不得改色」的厂商走整段内联：保留渐变与圆角容器，
  // 只由外层 span 控制尺寸。ID 在资源里已加前缀，多实例并存不会串色。
  if (spec.rawSvg) {
    return (
      <span
        className="inline-flex shrink-0"
        style={{ width: size, height: size }}
        data-provider={provider}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: spec.rawSvg }}
      />
    );
  }
  // 有渐变定义的厂商（Gemini 四角星）：在 svg 内挂一个 `<linearGradient>`，
  // path 的 fill 指向它。所有实例定义相同、共用同一 id，重复渲染不会串色。
  const gradientId = spec.gradient?.id;
  return (
    <svg
      width={size}
      height={size}
      viewBox={spec.viewBox}
      fill={color}
      data-provider={provider}
      aria-hidden="true"
      focusable="false"
    >
      {spec.gradient && (
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            {spec.gradient.stops.map((s) => (
              <stop key={s.offset} offset={s.offset} stopColor={s.color} />
            ))}
          </linearGradient>
        </defs>
      )}
      {spec.paths.map((d, i) => (
        <path key={i} d={d} fill={gradientId ? `url(#${gradientId})` : undefined} />
      ))}
    </svg>
  );
}

/**
 * 圆角方形厂商徽标：官方品牌底 + 官方浅色 LOGO。
 *
 * 成员条与发言气泡共用这一个组件 —— 以前两处各画一个 8px 纯色圆点，
 * 一级竖栏换 LOGO 后它们不会自动跟着变，这正是「群聊里图标还是旧的」的根因。
 *
 * 2026-11-26：形状统一成圆角方形，与侧栏格子、群头像、官方多色符号一致；
 * 此前是 rounded-full 圆点，跟 WorkBuddy 自带的方形符号混在一起很跳。
 *
 * ## `agentKey` 为什么存在（2026-12-02）
 *
 * 参谋的 provider 是 DeepSeek（16 号稿 §8.2 的裁决），但它不是 DeepSeek 的
 * 产品 —— 只按 provider 画，参谋的每一句发言旁边都会挂一枚 DeepSeek 蓝鲸，
 * 用户看到的是「我在跟 DeepSeek 说话」。而 §8.3 允许换 provider，图形若绑在
 * provider 上，换厂商那天参谋的长相会跟着变。
 *
 * 所以身份优先于厂商：`agentKey === 'chief'` 时走参谋自己的标识，
 * 其余调用方不传该参数，行为与从前逐字一致。
 */
export function ProviderBadge({
  provider,
  size = 14,
  agentKey,
}: {
  provider: string;
  size?: number;
  agentKey?: string | null;
}): JSX.Element {
  if (agentKey === STAFF_AGENT_KEY) return <StaffAvatar size={size} />;
  // 多色官方符号自带圆角容器，再套一层彩色圆反而变成「方块套圆」。
  if (PROVIDER_LOGO_SPECS[provider]?.rawSvg) {
    return <ProviderLogo provider={provider} size={size} />;
  }
  const { background, foreground } = providerBrandColors(provider, providerColor(provider));
  return (
    <span
      className="shrink-0 inline-flex items-center justify-center rounded-md"
      style={{ width: size, height: size, background }}
      aria-hidden="true"
    >
      <ProviderLogo
        provider={provider}
        size={Math.max(8, Math.round(size * 0.66))}
        color={foreground}
        fallback={providerGlyph(provider)}
      />
    </span>
  );
}
