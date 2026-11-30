/**
 * 运行模式「范围规格」的回归（2026-11-25 晚，2026-11-30 改三档）。
 *
 * 三档之所以不是同一个按钮换皮，靠的是这份范围判据同时驱动
 * 「提示词授权段」与「一轮后的改动核对」。这里把它单独钉死：
 * 规划档一律只读，手动档不能把锁文件 / 凭据判成允许，自动档放开项目内文件。
 */
import { describe, expect, it } from 'vitest';
import {
  CHAT_PERMISSION_SPECS,
  chatPermissionLabel,
  isPathAllowed,
  normalizeAuditPath,
  permissionGrantText,
  type ChatPermission,
} from '../agent-chat/chat-permission';

describe('档位规格：默认最保守、顺序即权限由低到高', () => {
  it('三档、标签与顺序固定', () => {
    expect(CHAT_PERMISSION_SPECS.map((s) => s.id)).toEqual(['plan', 'manual', 'auto']);
    expect(CHAT_PERMISSION_SPECS.map((s) => s.label)).toEqual(['规划模式', '手动模式', '自动模式']);
    for (const s of CHAT_PERMISSION_SPECS) expect(s.hint.trim().length).toBeGreaterThan(4);
  });

  it('label 查询对缺省 / 脏值都退回「规划模式」', () => {
    expect(chatPermissionLabel(undefined)).toBe('规划模式');
    expect(chatPermissionLabel('manual')).toBe('手动模式');
    expect(chatPermissionLabel('execute' as ChatPermission)).toBe('规划模式');
  });
});

describe('路径规整：rename、点前缀、Windows 分隔符', () => {
  it('rename 取箭头右侧，去掉 ./ 与尾部斜杠', () => {
    expect(normalizeAuditPath('R  old.md -> docs/new.md')).toBe('docs/new.md');
    expect(normalizeAuditPath('./src/a.ts')).toBe('src/a.ts');
    expect(normalizeAuditPath('docs/')).toBe('docs');
    expect(normalizeAuditPath('src\\a.ts')).toBe('src/a.ts');
    expect(normalizeAuditPath('  "docs/中文.md"  ')).toBe('docs/中文.md');
  });
});

describe('isPathAllowed：范围判据是提示词与事后核对的共同真源', () => {
  const DOC_PATHS = ['README.md', 'docs/guide.md', 'notes.mdx', 'docs/架构.txt'];
  const CODE_PATHS = ['src/a.ts', 'src/App.tsx', 'tests/a.test.js', 'tsconfig.json', 'Dockerfile'];
  const PROTECTED_PATHS = [
    'package.json',
    'pnpm-lock.yaml',
    'package-lock.json',
    '.env',
    '.env.local',
    '.github/workflows/ci.yml',
  ];
  const OUTSIDE_PATHS = ['../outside.ts', '/tmp/x.ts', '.git/config', 'node_modules/x/a.js'];

  it('plan 一律不允许', () => {
    for (const p of [...DOC_PATHS, ...CODE_PATHS, ...PROTECTED_PATHS, ...OUTSIDE_PATHS]) {
      expect(isPathAllowed('plan', p)).toBe(false);
    }
  });

  it('manual 放行文档与源码，但挡住依赖 / 凭据 / CI / 项目外', () => {
    for (const p of [...DOC_PATHS, ...CODE_PATHS]) expect(isPathAllowed('manual', p)).toBe(true);
    for (const p of [...PROTECTED_PATHS, ...OUTSIDE_PATHS, 'docs/.env', 'docs/package.json']) {
      expect(isPathAllowed('manual', p)).toBe(false);
    }
  });

  it('auto 放开项目内任意文件，但不碰 git 元数据与项目外', () => {
    for (const p of [...DOC_PATHS, ...CODE_PATHS, ...PROTECTED_PATHS]) {
      expect(isPathAllowed('auto', p)).toBe(true);
    }
    for (const p of OUTSIDE_PATHS) expect(isPathAllowed('auto', p)).toBe(false);
  });

  it('脏档位按只读处理', () => {
    expect(isPathAllowed('execute' as ChatPermission, 'README.md')).toBe(false);
    expect(isPathAllowed(undefined, 'README.md')).toBe(false);
  });
});

describe('提示词授权段：逐档不同，且措辞与判据一致', () => {
  it('plan 返回空串，旧提示词逐字不变', () => {
    expect(permissionGrantText('plan')).toBe('');
    expect(permissionGrantText(undefined)).toBe('');
  });

  it('手动档要求逐次申请；自动档授权自行判断；都不宣称系统能强制阻止', () => {
    const manual = permissionGrantText('manual');
    const auto = permissionGrantText('auto');

    expect(manual).toContain('手动模式');
    expect(manual).toContain('**每一次**');
    expect(manual).toContain('停下来等用户回复');
    expect(manual).toContain('锁文件');
    expect(auto).toContain('自动模式');
    expect(auto).toContain('自行判断');
    expect(auto).toContain('构建、测试');

    expect(manual).not.toBe(auto);
    for (const p of [manual, auto]) {
      expect(p).not.toContain('已阻止');
      expect(p).toContain('不要读写项目目录之外的文件');
    }
  });
});
