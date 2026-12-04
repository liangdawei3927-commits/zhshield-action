/**
 * ad-hoc 签名钥匙串兜底的判定（macOS）。
 *
 * 真实现场：本机无 Developer ID 证书，electron-builder 做 ad-hoc 签名；
 * 重建后 CDHash 变化，旧钥匙串条目 ACL 不认新进程，Chromium 在主进程之外
 * 卡在 SecItemCopyMatching。这里锁住“只有不稳定签名才退回 mock keychain”，
 * 防止正式签名版也被永久关掉钥匙串。
 */
import { describe, expect, it } from 'vitest';
import {
  shouldUseMockKeychain,
  signatureNeedsMockKeychain,
} from '../../electron/startup-keychain';

describe('签名输出判定', () => {
  it('ad-hoc 与完全未签名需要兜底', () => {
    expect(signatureNeedsMockKeychain('Signature=adhoc\nTeamIdentifier=not set')).toBe(true);
    expect(signatureNeedsMockKeychain('code object is not signed at all')).toBe(true);
  });

  it('Developer ID 正式签名不需要兜底', () => {
    expect(
      signatureNeedsMockKeychain(
        'Authority=Developer ID Application: Example (TEAM)\nAuthority=Developer ID Certification Authority',
      ),
    ).toBe(false);
  });

  it('探测失败（空输出）不擅自关闭钥匙串', () => {
    expect(signatureNeedsMockKeychain('')).toBe(false);
  });
});

describe('启动策略', () => {
  const base = { platform: 'darwin' as NodeJS.Platform, isPackaged: true, execPath: '/app/bin' };

  it('macOS 打包 + ad-hoc 签名才启用 mock keychain', () => {
    expect(
      shouldUseMockKeychain({ ...base, probe: () => 'Signature=adhoc' }),
    ).toBe(true);
  });

  it('macOS 打包 + 正式签名保持真实钥匙串', () => {
    expect(
      shouldUseMockKeychain({ ...base, probe: () => 'Authority=Developer ID Application: X' }),
    ).toBe(false);
  });

  it('开发模式不启用：dev Electron 的 keychain 路径本来正常', () => {
    expect(
      shouldUseMockKeychain({
        ...base,
        isPackaged: false,
        probe: () => 'Signature=adhoc',
      }),
    ).toBe(false);
  });

  it('非 macOS 不启用', () => {
    expect(
      shouldUseMockKeychain({
        ...base,
        platform: 'win32',
        probe: () => 'Signature=adhoc',
      }),
    ).toBe(false);
  });
});
