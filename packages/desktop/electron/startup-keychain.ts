/**
 * ad-hoc 构建的钥匙串兜底（macOS）。
 *
 * ## 为什么需要
 *
 * Electron 的 Safe Storage 把加密密钥存进钥匙串，条目归属与**代码签名**
 * 绑定。本机没有 Apple Developer 证书，electron-builder 只会做 ad-hoc 签名；
 * 每次重建 CDHash 都变，旧条目 `@zh/desktop Safe Storage` 的 ACL 不再认可
 * 新进程。启动时 Chromium 在主进程之外同步访问钥匙串，拿不到授权就卡在
 * `SecItemCopyMatching`，窗口永远不出现（2026-12-05 实测）。
 *
 * ## 为什么只在“不稳定签名”时兜底
 *
 * 正式 Developer ID 签名后，签名身份稳定，钥匙串条目可以正常复用。无条件
 * 关掉钥匙串等于永久放弃 Cookie 加密；这里只在 ad-hoc / 未签名构建上退到
 * mock keychain，签名配置补齐后自动恢复真实钥匙串。
 *
 * ## 为什么用 `codesign` 探测
 *
 * Electron 没有暴露“当前进程是否 ad-hoc”的运行时 API；`codesign -dv`
 * 是系统自带、无副作用的判据。它在主进程启动最早期执行一次，耗时约几十
 * 毫秒，换的是“打包版能正常出窗”。
 */
import { spawnSync } from 'node:child_process';

/** `codesign -dv` 输出里是否表明签名不稳定（ad-hoc 或完全未签名） */
export function signatureNeedsMockKeychain(output: string): boolean {
  return /Signature=adhoc/.test(output) || /code object is not signed at all/.test(output);
}

/** 调用系统 codesign 读取签名信息；失败返回空串，由调用方按“不兜底”处理 */
export function probeSignature(execPath: string): string {
  try {
    const result = spawnSync('/usr/bin/codesign', ['-dv', execPath], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
    });
    return `${result.stdout ?? ''}${result.stderr ?? ''}`;
  } catch {
    return '';
  }
}

/**
 * 是否需要在启动时追加 `--use-mock-keychain`。
 *
 * `probe` 可注入，测试不需要真的跑 codesign；生产路径用默认探测。
 */
export function shouldUseMockKeychain(opts: {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  execPath: string;
  probe?: (execPath: string) => string;
}): boolean {
  if (opts.platform !== 'darwin' || !opts.isPackaged) return false;
  const output = (opts.probe ?? probeSignature)(opts.execPath);
  return signatureNeedsMockKeychain(output);
}
