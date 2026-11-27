/**
 * 写权限「范围规格」的回归（2026-11-25 晚）。
 *
 * 四档之所以不是同一个按钮换皮，靠的是这份范围判据同时驱动
 * 「提示词授权段」与「一轮后的改动核对」。这里把它单独钉死：
 * 改文档档不能把 .ts 判成允许，改代码档不能把锁文件判成允许。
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
  it('四档、标签与顺序固定', () => {
    expect(CHAT_PERMISSION_SPECS.map((s) => s.id)).toEqual(['discuss', 'docs', 'code', 'all']);
    expect(CHAT_PERMISSION_SPECS.map((s) => s.label)).toEqual([
      '只讨论',
      '改文档',
      '改代码',
      '全允许',
    ]);
    for (const s of CHAT_PERMISSION_SPECS) expect(s.hint.trim().length).toBeGreaterThan(4);
  });

  it('label 查询对缺省 / 脏值都退回「只讨论」', () => {
    expect(chatPermissionLabel(undefined)).toBe('只讨论');
    expect(chatPermissionLabel('code')).toBe('改代码');
    expect(chatPermissionLabel('execute' as ChatPermission)).toBe('只讨论');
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

  it('discuss 一律不允许', () => {
    for (const p of [...DOC_PATHS, ...CODE_PATHS, ...PROTECTED_PATHS, ...OUTSIDE_PATHS]) {
      expect(isPathAllowed('discuss', p)).toBe(false);
    }
  });

  it('docs 只放行文档类文件，连 docs/ 里的凭据与依赖清单也挡住', () => {
    for (const p of DOC_PATHS) expect(isPathAllowed('docs', p)).toBe(true);
    for (const p of [...CODE_PATHS, ...PROTECTED_PATHS, 'docs/.env', 'docs/package.json']) {
      expect(isPathAllowed('docs', p)).toBe(false);
    }
  });

  it('code 放行源码与配置，但挡住依赖 / 凭据 / CI / 项目外', () => {
    for (const p of [...DOC_PATHS, ...CODE_PATHS]) expect(isPathAllowed('code', p)).toBe(true);
    for (const p of [...PROTECTED_PATHS, ...OUTSIDE_PATHS]) {
      expect(isPathAllowed('code', p)).toBe(false);
    }
  });

  it('all 放开项目内任意文件，但不碰 git 元数据与项目外', () => {
    for (const p of [...DOC_PATHS, ...CODE_PATHS, ...PROTECTED_PATHS]) {
      expect(isPathAllowed('all', p)).toBe(true);
    }
    for (const p of OUTSIDE_PATHS) expect(isPathAllowed('all', p)).toBe(false);
  });

  it('脏档位按只读处理', () => {
    expect(isPathAllowed('execute' as ChatPermission, 'README.md')).toBe(false);
    expect(isPathAllowed(undefined, 'README.md')).toBe(false);
  });
});

describe('提示词授权段：逐档不同，且措辞与判据一致', () => {
  it('discuss 返回空串，旧提示词逐字不变', () => {
    expect(permissionGrantText('discuss')).toBe('');
    expect(permissionGrantText(undefined)).toBe('');
  });

  it('三档写档各自点明被挡住的东西，不宣称系统能强制阻止', () => {
    const docs = permissionGrantText('docs');
    const code = permissionGrantText('code');
    const all = permissionGrantText('all');

    expect(docs).toContain('仅文档');
    expect(docs).toContain('docs/');
    expect(docs).toContain('严格不要修改源码');
    expect(code).toContain('文档与代码');
    expect(code).toContain('锁文件');
    expect(all).toContain('全允许');
    expect(all).toContain('构建、测试');

    expect(new Set([docs, code, all]).size).toBe(3);
    for (const p of [docs, code, all]) {
      expect(p).not.toContain('已阻止');
      expect(p).toContain('不要读写项目目录之外的文件');
    }
  });
});
