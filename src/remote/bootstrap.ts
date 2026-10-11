/**
 * `window.api` の供給元を実行環境に応じて確定させる。
 * - Electron: preload.ts が既に `window.api` を注入済み → 何もしない。
 * - ブラウザ(リモート運用でサーバが配信した dist/): preload が無いので WS クライアントを注入する。
 *
 * 同一の dist バンドルが両モードで動く(設計書 §4)。判定は `window.api` の有無のみで行う。
 */
import { resolveAccessKey } from './accessKey'
import { createWsApi } from './wsClient'

export function ensureApi(): void {
  if ((window as { api?: unknown }).api) return
  window.api = createWsApi(resolveWsUrl())
}

function resolveWsUrl(): string {
  const base = resolveWsBaseUrl()
  // アクセスキー(設計書 §8)はサーバの WsGateway が接続受理時に照合する。キー無しなら付けない。
  const accessKey = resolveAccessKey()
  return accessKey ? `${base}/?key=${encodeURIComponent(accessKey)}` : base
}

function resolveWsBaseUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  // dev:server(`vite --mode server`)時は、ページを配信する Vite dev サーバと WS バックエンド
  // (server.ts)がポート違いになる。VITE_WS_PORT が注入されていれば同一ホストのそのポートへ繋ぐ。
  // 本番(server.ts が dist を配信)では VITE_WS_PORT は未定義 → 同一オリジンへ接続(従来どおり)。
  const devWsPort = import.meta.env.VITE_WS_PORT
  if (devWsPort) return `${protocol}//${window.location.hostname}:${devWsPort}`
  return `${protocol}//${window.location.host}`
}
