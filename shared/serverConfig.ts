/**
 * リモート運用モード(server.ts)の設定スキーマ。設計書 §13.2。
 * IPC 契約と同じ流儀で、設定も zod スキーマで検証する。Node/Electron 非依存(スキーマのみ)。
 *
 * 実際のファイル読み込み・起動引数マージ(Node fs 依存)は electron/serverConfig.ts が担う。
 * ここは「何が有効な設定か」の単一定義のみを持つ。
 */
import { z } from 'zod'

export const serverConfigSchema = z.object({
  // WebSocket + HTTP(静的配信)のバインドアドレスと待受ポート。
  host: z.string().min(1).default('0.0.0.0'),
  port: z.number().int().min(1).max(65535).default(8080),
  // OSC 送信設定の初期値(AppState.osc の初期値をファイルで上書きする)。
  osc: z
    .object({
      ip: z.string().min(1).default('127.0.0.1'),
      port: z.number().int().min(1).max(65535).default(9000),
      enabled: z.boolean().default(false),
    })
    .default({ ip: '127.0.0.1', port: 9000, enabled: false }),
})

/** 検証・既定値適用済みの設定。 */
export type ServerConfig = z.output<typeof serverConfigSchema>
/** 検証前(ファイル/引数から集めた部分的な)設定。 */
export type ServerConfigInput = z.input<typeof serverConfigSchema>
