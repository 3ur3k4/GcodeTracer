/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * dev:server(`vite --mode server`)専用。WS バックエンド(server.ts)が別ポートで動くため、
   * その待受ポートを注入する(`.env.server` で定義)。本番ビルドでは未定義 → 同一オリジンへ接続。
   */
  readonly VITE_WS_PORT?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
