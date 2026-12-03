/**
 * 「LOGO + 名称」光学对齐的守卫。
 *
 * 用户两次反馈聊天窗口品牌栏的盾牌 LOGO 和「智汇码盾」对不上。第一版我把方向做反了
 * （按几何推算「墨迹偏下 ⇒ 上移」），在真机上反而更歪 —— 这个文件就是为了防止再犯。
 *
 * 关键在于：**偏差方向不能靠几何推算**。文字那一侧的墨迹中心由真实字体决定
 * （Tailwind `font-sans` → `ui-sans-serif`/SF），字体墨迹在行盒里不居中，
 * 与盾牌自身的 12.75≠12 叠加后，净结果是「LOGO 偏上」。
 *
 * 实测口径（本项目约定的量法）：启动打包后的真实 Electron 应用，
 * `Emulation.setDeviceMetricsOverride` dpr=4 让文字按 4× 重新栅格化，
 * 逐值扫描 LOGO 位移，按「到背景色的覆盖度加权」算墨迹重心。
 * 18px 尺寸下文字重心恒定 20.82：
 *   dy=-0.50 → LOGO 19.91（偏高 0.90，错误方向）
 *   dy=+0.45 → LOGO 20.80（偏高 0.02）← 采用
 *   dy=+0.50 → LOGO 20.91（偏低 0.10）
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '../i18n';
import { TitleBar } from '../components/layout/title-bar';
import { ShieldLogo } from '../components/ui/Icons';

vi.stubGlobal('navigator', { language: 'zh-Hans' });

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(<I18nProvider>{node}</I18nProvider>);
}

/** 取出渲染出的 SVG 上的 translateY 位移值（没有补偿返回 null） */
function logoShift(html: string): number | null {
  const m = html.match(/translateY\((-?[\d.]+)px\)/);
  return m ? Number(m[1]) : null;
}

describe('「LOGO + 名称」在品牌栏里的光学对齐', () => {
  it('品牌栏的 LOGO 带**向下**的补偿位移（方向靠实测，不靠几何推算）', () => {
    const html = render(<TitleBar onOpenSettings={() => {}} sidebarOpen={false} />);
    const shift = logoShift(html);
    expect(shift, '品牌栏 LOGO 必须有 translateY 补偿').not.toBeNull();
    // 实测结论：盾牌墨迹相对同排文字偏上，所以要往下推。
    // 写成「不能是负数」比写死数值更能表达意图 —— 数值调整是正常的，方向错才是 bug。
    expect(shift!, 'LOGO 补偿方向必须是向下（正数），向上会越推越歪').toBeGreaterThan(0);
    expect(shift!).toBeCloseTo(0.45, 2);
  });

  it('补偿量与尺寸等比，不是写死的绝对值（否则大尺寸会过冲）', () => {
    const small = logoShift(renderToStaticMarkup(<ShieldLogo size={18} textAligned />))!;
    const large = logoShift(renderToStaticMarkup(<ShieldLogo size={72} textAligned />))!;
    expect(small).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(0);
    expect(large / small).toBeCloseTo(72 / 18, 1);
  });

  it('独立展示（无文字并排）保持几何居中，不加位移', () => {
    // 欢迎页 80px、屏保 56px 这类居中大 LOGO，补偿反而会让它偏离视觉中心
    const html = renderToStaticMarkup(<ShieldLogo size={80} />);
    expect(logoShift(html)).toBeNull();
  });

  it('并排用到「LOGO + 文字」的两个位置都开了补偿', () => {
    // 品牌栏（聊天窗口顶部）与侧边栏头部是同款排版，只修一处会留下不一致
    const titleBar = render(<TitleBar onOpenSettings={() => {}} sidebarOpen={false} />);
    expect(logoShift(titleBar)).not.toBeNull();

    // 侧边栏头部走的是 sidebar-sections.tsx 的 SidebarHeader，源码级确认它也传了 textAligned
    const src = require('node:fs').readFileSync(
      require('node:path').resolve(
        require('node:path').dirname(require('node:url').fileURLToPath(import.meta.url)),
        '..',
        'components/layout/sidebar-sections.tsx',
      ),
      'utf-8',
    ) as string;
    expect(src).toContain('<ShieldLogo size={18} textAligned />');
  });
});
