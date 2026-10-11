/**
 * リモート運用モード(server.ts)の設定スキーマ。設計書 §13.2。
 * IPC 契約と同じ流儀で、設定も zod スキーマで検証する。Node/Electron 非依存(スキーマのみ)。
 *
 * 実際のファイル読み込み・起動引数マージ(Node fs 依存)は electron/serverConfig.ts が担う。
 * ここは「何が有効な設定か」の単一定義のみを持つ。
 */
import { z } from 'zod'

export const serverConfigSchema = z
  .object({
    // WebSocket + HTTP(静的配信)のバインドアドレスと待受ポート。
    host: z.string().min(1).default('0.0.0.0'),
    port: z.number().int().min(1).max(65535).default(8080),
    // 公開用の入口(設計書 §8)。Tailscale Funnel の転送先にする。指定するとこのポートでも待ち受け、
    // ここからの接続にだけ accessKey を要求する(port 側は tailnet/LAN 内専用としてキー不要)。
    publicPort: z.number().int().min(1).max(65535).optional(),
    // WebSocket 接続に必須とする合言葉(設計書 §8)。推測されないよう 16 文字以上を要求する。
    // publicPort 指定時はその入口にだけ、未指定なら port に適用する。未設定なら認証なし。
    accessKey: z.string().min(16).optional(),
    // OSC 送信設定の初期値(AppState.osc の初期値をファイルで上書きする)。
    osc: z
      .object({
        ip: z.string().min(1).default('127.0.0.1'),
        port: z.number().int().min(1).max(65535).default(9000),
        enabled: z.boolean().default(false),
      })
      .default({ ip: '127.0.0.1', port: 9000, enabled: false }),
    // 起動時のシリアル自動接続。autoConnect が有効なら、Arduino と判定できるポートへ baudRate で接続する。
    serial: z
      .object({
        autoConnect: z.boolean().default(true),
        baudRate: z.number().int().positive().default(115200),
      })
      .default({ autoConnect: true, baudRate: 115200 }),
  })
  .refine((c) => c.publicPort === undefined || c.accessKey !== undefined, {
    message: 'publicPort を使うには accessKey が必要です(キー無しの公開入口は作れません)',
    path: ['accessKey'],
  })
  .refine((c) => c.publicPort === undefined || c.publicPort !== c.port, {
    message: 'publicPort は port と別の番号にしてください',
    path: ['publicPort'],
  })

/** 検証・既定値適用済みの設定。 */
export type ServerConfig = z.output<typeof serverConfigSchema>
/** 検証前(ファイル/引数から集めた部分的な)設定。 */
export type ServerConfigInput = z.input<typeof serverConfigSchema>
