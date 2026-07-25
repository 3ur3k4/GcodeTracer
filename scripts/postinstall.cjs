/**
 * serialport(ネイティブアドオン)の2系統ビルドを分離する(設計書 §7)。
 *
 * - Electron 版(Mac 開発/パッケージ): electron が入っている → serialport を Electron ABI へ再ビルドする。
 * - ヘッドレス版(Raspberry Pi の常駐サーバ): electron が無い(Lite / --omit=dev)→ 再ビルドをスキップし、
 *   npm install が入れた素の Node ABI 向けプリビルドをそのまま使う。
 *
 * これにより Pi 上で `npm install`(または `npm install --omit=dev`)しても electron-rebuild が
 * 失敗せず、`node dist-electron/server.js` が Node ABI の serialport を読める。
 */
const { execSync } = require('node:child_process')

function electronAvailable() {
  try {
    require.resolve('electron')
    return true
  } catch {
    return false
  }
}

if (!electronAvailable()) {
  console.log('[postinstall] electron が見つかりません。serialport の Electron 向け再ビルドをスキップします(ヘッドレス想定)。')
  process.exit(0)
}

console.log('[postinstall] electron を検出。serialport を Electron ABI へ再ビルドします。')
execSync('electron-rebuild -f -w serialport', { stdio: 'inherit' })
