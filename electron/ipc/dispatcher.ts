/**
 * トランスポート非依存の Renderer→Main 契約層。
 * Electron IPC(IpcGateway)と WebSocket(WsGateway)の双方が、ここの検証・ルーティングを共有する。
 * このファイルは ipcMain / WebSocket / BrowserWindow のいずれにも依存しない。
 */
import {
  rendererToMainMessageSchema,
  type DiagnosticLogContent,
  type JobLines,
  type PortInfo,
  type RendererToMainMessage,
} from '../../shared/ipcContract'

/**
 * トランスポート非依存のゲートウェイ。start/stop のライフサイクルのみを公開する。
 * IpcGateway(Electron IPC)/ WsGateway(WebSocket)が実装する。
 */
export interface Gateway {
  start(): void
  stop(): void
}

/**
 * Renderer→Main の全ユーザー操作の実処理。トランスポート(Electron IPC / WebSocket)に依存しない。
 * `revealFile` のみ Electron 固有だが、リモート版では no-op を注入する(設計書 §6)。
 */
export interface GatewayHandlers {
  connect(path: string, baudRate: number): void | Promise<void>
  disconnect(): void | Promise<void>
  sendCommand(command: string): void
  jog(x: number, y: number, z: number, stepSize: number): void
  zero(axis: 'X' | 'Y' | 'Z'): void
  gotoWorkZero(): void
  home(): void
  unlock(): void
  softReset(): void
  /** 画面側の例外を診断ログへ書く(機械操作ではない)。 */
  reportClientError(source: string, message: string, stack?: string, level?: 'error' | 'warn'): void
  // ジョブの登録・破棄・開始(設計書 §14.7)。lines を持つのはサーバ側の LoadedJob だけ。
  loadFile(fileName: string, lines: string[]): void
  clearFile(): void
  start(startLine: number): void
  pause(): void
  resume(): void
  cancel(): void
  // ジョブキュー(electron/job/jobQueue.ts)。本文を持つのはキューだけ。
  queueAdd(fileName: string, lines: string[]): void
  queueRemove(id: string): void
  queueClear(): void
  queueConfirm(): void
  setPollInterval(ms: number): void
  updateOscSettings(ip: string, port: number, enabled: boolean): void
  updateJobSettings(returnToOriginOnComplete: boolean): void
  /** GRBL の設定値を `$$` で読み直す(表示用)。 */
  refreshGrblSettings(): void
  revealFile(filePath: string): void
  listPorts(): Promise<PortInfo[]>
  /** ロード済みジョブの本文。状態pushに載せない大きなデータを要求時に1回だけ返す。 */
  getJobLines(): JobLines
  /** 診断ログの末尾。読み取り専用で、制御権に関わらず返す。 */
  getDiagnosticLog(): DiagnosticLogContent
}

export type ParseResult =
  | { ok: true; message: RendererToMainMessage }
  | { ok: false; error: string }

/**
 * 生の受信データを `rendererToMainMessageSchema` で検証する。
 * 検証ロジックは Electron 版と WS 版で共通(設計書 §5)。ログ・破棄の扱いは呼び出し側に委ねる。
 */
export function parseRendererMessage(raw: unknown): ParseResult {
  const parsed = rendererToMainMessageSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, error: parsed.error.message }
  return { ok: true, message: parsed.data }
}

/**
 * 検証済みメッセージを対応するハンドラへルーティングする。純粋なルーティングのみを行い、
 * 例外は握りつぶさず呼び出し側(各 Gateway)の try/catch に委ねる。
 */
export async function dispatchRendererMessage(
  message: RendererToMainMessage,
  handlers: GatewayHandlers,
): Promise<void> {
  switch (message.type) {
    case 'connect':
      await handlers.connect(message.path, message.baudRate)
      break
    case 'disconnect':
      await handlers.disconnect()
      break
    case 'send-command':
      handlers.sendCommand(message.command)
      break
    case 'jog':
      handlers.jog(message.x, message.y, message.z, message.stepSize)
      break
    case 'zero':
      handlers.zero(message.axis)
      break
    case 'goto-work-zero':
      handlers.gotoWorkZero()
      break
    case 'home':
      handlers.home()
      break
    case 'unlock':
      handlers.unlock()
      break
    case 'soft-reset':
      handlers.softReset()
      break
    case 'load-file':
      handlers.loadFile(message.fileName, message.lines)
      break
    case 'clear-file':
      handlers.clearFile()
      break
    case 'start':
      handlers.start(message.startLine)
      break
    case 'pause':
      handlers.pause()
      break
    case 'resume':
      handlers.resume()
      break
    case 'cancel':
      handlers.cancel()
      break
    case 'queue-add':
      handlers.queueAdd(message.fileName, message.lines)
      break
    case 'queue-remove':
      handlers.queueRemove(message.id)
      break
    case 'queue-clear':
      handlers.queueClear()
      break
    case 'queue-confirm':
      handlers.queueConfirm()
      break
    case 'set-poll-interval':
      handlers.setPollInterval(message.ms)
      break
    case 'update-osc-settings':
      handlers.updateOscSettings(message.ip, message.port, message.enabled)
      break
    case 'update-job-settings':
      handlers.updateJobSettings(message.returnToOriginOnComplete)
      break
    case 'refresh-grbl-settings':
      handlers.refreshGrblSettings()
      break
    case 'reveal-file':
      handlers.revealFile(message.filePath)
      break
    case 'report-client-error':
      handlers.reportClientError(message.source, message.message, message.stack, message.level)
      break
    case 'acquire-control':
    case 'release-control':
      // 制御権の取得/解放は接続スコープの操作。各 Gateway が接続情報付きで先に処理し、
      // ここには到達しない(到達しても機械操作ではないため no-op)。
      break
  }
}
