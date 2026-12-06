import { ShieldLogo } from './Icons';

/**
 * 左上角品牌标识：Logo + 品牌名。
 * 定位由调用方通过 className / style 注入（欢迎页要避开 macOS 红绿灯，引导页固定 left-5）。
 */
export function BrandLockup({
  t,
  className = '',
  style,
}: {
  t: (key: string) => string;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div className={`absolute top-4 flex items-center gap-2 ${className}`} style={style}>
      <ShieldLogo size={22} />
      <span className="text-white text-sm font-semibold tracking-wide">
        {t('page.welcome.brand')}
      </span>
    </div>
  );
}
