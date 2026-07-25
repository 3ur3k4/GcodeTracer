/**
 * `window.api` の供給元を実行環境に応じて確定させる。
 * - Electron: preload.ts が既に `window.api` を注入済み → 何もしない。
 * - ブラウザ(リモート運用でサーバが配信した dist/): preload が無いので WS クライアントを注入する。
 *
 * 同一の dist バンドルが両モードで動く(設計書 §4)。判定は `window.api` の有無のみで行う。
 */
import { createWsApi } from './wsClient'

export function ensureApi(): void {
  if ((window as { api?: unknown }).api) return
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = `${protocol}//${window.location.host}`
  window.api = createWsApi(url)
}
