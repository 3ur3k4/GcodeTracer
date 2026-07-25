/**
 * リモート運用モードの Renderer⇄Main 境界(WebSocket 実装 / 設計書 §3・§5・§10)。
 *
 * IpcGateway の Electron IPC を WebSocket に置き換えた兄弟実装。検証・ルーティング(dispatcher.ts)と
 * 状態 push の throttle/coalesce(statePush.ts)は Electron 版と完全に共有し、トランスポートのみが異なる。
 *
 * 不変条件(CLAUDE.md / 設計書 §10):
 * - シリアルを直接叩く第2経路を作らない。全クライアント操作は GatewayHandlers を経由してのみコアへ届く。
 * - 状態は単一チャンネル(stateChanged)の throttled スナップショットとして全接続クライアントへ broadcast する。
 * - 受信メッセージは必ず wsClientMessageSchema(内部で rendererToMainMessageSchema を再利用)で検証する。
 */
import type { WebSocket, WebSocketServer } from 'ws'
import {
  wsClientMessageSchema,
  type PortInfo,
  type WsServerMessage,
} from '../../shared/ipcContract'
import type { GrblState } from '../grbl/state'
import { dispatchRendererMessage, type Gateway, type GatewayHandlers } from './dispatcher'
import { StatePushThrottle } from './statePush'

const DEFAULT_PUSH_INTERVAL_MS = 100

export class WsGateway implements Gateway {
  private readonly wss: WebSocketServer
  private readonly state: GrblState
  private readonly handlers: GatewayHandlers
  private readonly push: StatePushThrottle
  private readonly clients = new Set<WebSocket>()

  private unsubscribeState: (() => void) | null = null

  constructor(
    wss: WebSocketServer,
    state: GrblState,
    handlers: GatewayHandlers,
    pushIntervalMs = DEFAULT_PUSH_INTERVAL_MS,
  ) {
    this.wss = wss
    this.state = state
    this.handlers = handlers
    this.push = new StatePushThrottle(pushIntervalMs, (s) =>
      this.broadcast({ channel: 'stateChanged', payload: s }),
    )
  }

  start(): void {
    this.wss.on('connection', this.onConnection)
    this.unsubscribeState = this.state.onChange((state) => this.push.schedule(state))
  }

  stop(): void {
    this.wss.off('connection', this.onConnection)
    this.unsubscribeState?.()
    this.unsubscribeState = null
    this.push.stop()
    for (const socket of this.clients) socket.close()
    this.clients.clear()
  }

  private onConnection = (socket: WebSocket): void => {
    this.clients.add(socket)
    socket.on('message', (data: unknown) => this.onMessage(socket, data))
    socket.on('close', () => this.clients.delete(socket))
    socket.on('error', () => this.clients.delete(socket))
    // 接続直後に現在のスナップショットを送る(ブラウザ onState の初回受信に相当)。
    this.sendTo(socket, { channel: 'stateChanged', payload: this.state.getState() })
  }

  private onMessage(socket: WebSocket, data: unknown): void {
    let raw: unknown
    try {
      raw = JSON.parse(String(data))
    } catch {
      this.state.appendConsoleLine('info', 'WSメッセージのJSON解析に失敗しました(破棄)')
      return
    }

    const parsed = wsClientMessageSchema.safeParse(raw)
    if (!parsed.success) {
      this.state.appendConsoleLine('info', `不正なWSメッセージを拒否しました: ${parsed.error.message}`)
      return
    }

    const message = parsed.data
    if (message.channel === 'listPorts') {
      void this.handleListPorts(socket, message.requestId)
      return
    }
    // channel === 'dispatch': payload は wsClientMessageSchema 内で rendererToMainMessageSchema により検証済み。
    void this.handleDispatch(message.payload)
  }

  private async handleDispatch(message: Parameters<typeof dispatchRendererMessage>[0]): Promise<void> {
    try {
      await dispatchRendererMessage(message, this.handlers)
    } catch (err) {
      this.state.appendConsoleLine('info', `操作の処理中にエラーが発生しました: ${String(err)}`)
    }
  }

  private async handleListPorts(socket: WebSocket, requestId: string): Promise<void> {
    let ports: PortInfo[]
    try {
      ports = await this.handlers.listPorts()
    } catch (err) {
      this.state.appendConsoleLine('info', `ポート一覧の取得に失敗しました: ${String(err)}`)
      ports = []
    }
    this.sendTo(socket, { channel: 'listPorts', requestId, payload: ports })
  }

  private broadcast(message: WsServerMessage): void {
    const json = JSON.stringify(message)
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) socket.send(json)
    }
  }

  private sendTo(socket: WebSocket, message: WsServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
  }
}
