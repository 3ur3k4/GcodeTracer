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
 *
 * 制御権ポリシー(設計書 §8):
 * - 接続ごとに clientId を割り当て、hello で通知する。制御権を持つ 1 クライアントのみ操作でき、他は閲覧専用。
 * - 制御権は state.ts が単一管理する(holderId)。取得は先着優先(奥取不可)、解放/切断で null に戻す。
 * - 接続の受理はここ 1 箇所で判定する。入口(WsEntrance)は複数持てる(例: tailnet 内専用と Funnel 公開)。
 *   accessKey 付きの入口では、接続 URL の `key` クエリが一致しない接続を clientId を振らずに
 *   WS_CLOSE_UNAUTHORIZED で閉じる(状態も送らない)。入口が違っても clientId・制御権・状態 push は共通。
 * - 切断の検知は close イベントだけに頼らない。回線断・電波不良では TCP が half-open のまま残り close が
 *   届かず、消えたクライアントが制御権を握り続ける。そこで ping/pong のハートビートを打ち、
 *   1 周期のあいだ pong(または任意のフレーム)が返らないソケットは切断扱いにして制御権を解放する。
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { WebSocket, WebSocketServer } from 'ws'
import {
  WS_CLOSE_UNAUTHORIZED,
  wsClientMessageSchema,
  type PortInfo,
  type RendererToMainMessage,
  type WsServerMessage,
} from '../../shared/ipcContract'
import type { GrblState } from '../grbl/state'
import { dispatchRendererMessage, type Gateway, type GatewayHandlers } from './dispatcher'
import { StatePushThrottle } from './statePush'

const DEFAULT_PUSH_INTERVAL_MS = 100
// 応答が無いと判定するまでの周期。無応答ソケットは 1〜2 周期(5〜10 秒)で切断扱いになる。
const DEFAULT_HEARTBEAT_INTERVAL_MS = 5000

export interface WsGatewayOptions {
  /** 状態 push の throttle 周期。 */
  pushIntervalMs?: number
  /** ハートビート(ping)の周期。 */
  heartbeatIntervalMs?: number
  /**
   * アクセスキー不一致で接続を拒否したときの通知(診断ログ用)。拒否された側の画面には理由が届かない
   * (接続自体が成立しない)ため、サーバ側で残す。公開入口では連続しうるので間引きは受け手に任せる。
   */
  onUnauthorized?: (remoteAddress: string | undefined) => void
}

/** 接続を受け付ける入口。入口ごとにアクセスキーの要否が決まる。 */
export interface WsEntrance {
  server: WebSocketServer
  /** 設定時は接続 URL の `key` クエリとの一致を必須にする。未設定なら認証なし。 */
  accessKey?: string
}

interface BoundEntrance {
  server: WebSocketServer
  keyDigest: Buffer | null
  onConnection: (socket: WebSocket, req?: IncomingMessage) => void
}

export class WsGateway implements Gateway {
  private readonly entrances: BoundEntrance[]
  private readonly state: GrblState
  private readonly handlers: GatewayHandlers
  private readonly push: StatePushThrottle
  // socket → clientId。制御権照合と切断時の自動解放に使う。
  private readonly clients = new Map<WebSocket, string>()
  private clientCounter = 0
  // 直前の ping に対してまだ何も返してこないソケット。次の周期でも残っていれば切断扱いにする。
  private readonly awaitingPong = new Set<WebSocket>()
  private readonly heartbeatIntervalMs: number
  private readonly onUnauthorized: (remoteAddress: string | undefined) => void
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  private unsubscribeState: (() => void) | null = null

  constructor(
    entrances: WsEntrance[],
    state: GrblState,
    handlers: GatewayHandlers,
    options: WsGatewayOptions = {},
  ) {
    const pushIntervalMs = options.pushIntervalMs ?? DEFAULT_PUSH_INTERVAL_MS
    this.entrances = entrances.map((entrance) => {
      const keyDigest = entrance.accessKey === undefined ? null : digest(entrance.accessKey)
      return {
        server: entrance.server,
        keyDigest,
        onConnection: (socket: WebSocket, req?: IncomingMessage) => this.onConnection(socket, keyDigest, req),
      }
    })
    this.state = state
    this.handlers = handlers
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS
    this.onUnauthorized = options.onUnauthorized ?? (() => {})
    this.push = new StatePushThrottle(pushIntervalMs, (s) =>
      this.broadcast({ channel: 'stateChanged', payload: s }),
    )
  }

  start(): void {
    for (const entrance of this.entrances) entrance.server.on('connection', entrance.onConnection)
    this.unsubscribeState = this.state.onChange((state) => this.push.schedule(state))
    this.heartbeatTimer = setInterval(() => this.heartbeat(), this.heartbeatIntervalMs)
  }

  stop(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    for (const entrance of this.entrances) entrance.server.off('connection', entrance.onConnection)
    this.unsubscribeState?.()
    this.unsubscribeState = null
    this.push.stop()
    for (const socket of this.clients.keys()) socket.close()
    this.clients.clear()
    this.awaitingPong.clear()
  }

  /** 前周期の ping に無応答のソケットを切断扱いにし、残りへ次の ping を打つ。 */
  private heartbeat(): void {
    for (const socket of [...this.clients.keys()]) {
      if (this.awaitingPong.has(socket)) {
        // terminate は close を待たずに破棄する(half-open では close ハンドシェイクも届かない)。
        // close イベントの到着時期に依存せず、ここで直ちに制御権を解放する。
        socket.terminate()
        this.onDisconnect(socket)
        continue
      }
      this.awaitingPong.add(socket)
      socket.ping()
    }
  }

  private onConnection(socket: WebSocket, keyDigest: Buffer | null, req?: IncomingMessage): void {
    if (!isAuthorized(keyDigest, req)) {
      this.onUnauthorized(req?.socket?.remoteAddress)
      socket.close(WS_CLOSE_UNAUTHORIZED, 'unauthorized')
      return
    }
    const clientId = `c-${++this.clientCounter}`
    this.clients.set(socket, clientId)
    socket.on('message', (data: unknown) => {
      this.awaitingPong.delete(socket)
      this.onMessage(socket, data)
    })
    socket.on('pong', () => this.awaitingPong.delete(socket))
    socket.on('close', () => this.onDisconnect(socket))
    socket.on('error', () => this.onDisconnect(socket))
    // 接続直後に clientId(hello)と現在のスナップショットを送る。
    this.sendTo(socket, { channel: 'hello', clientId })
    this.sendTo(socket, { channel: 'stateChanged', payload: this.state.getState() })
  }

  private onDisconnect(socket: WebSocket): void {
    const clientId = this.clients.get(socket)
    this.clients.delete(socket)
    this.awaitingPong.delete(socket)
    // 制御クライアントが切断されたら制御権を解放する(設計書 §8: ジョブは継続、自動 Feed Hold はしない)。
    if (clientId !== undefined && this.state.getControlHolder() === clientId) {
      this.state.setControlHolder(null)
    }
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
      // ポート一覧は読み取り専用。制御権に関わらず応答する。
      void this.handleListPorts(socket, message.requestId)
      return
    }
    if (message.channel === 'jobLines') {
      // ロード済みジョブの本文も読み取り専用。閲覧専用クライアント(ペンダント等)が軌跡を描くために使う。
      this.sendTo(socket, { channel: 'jobLines', requestId: message.requestId, payload: this.handlers.getJobLines() })
      return
    }
    if (message.channel === 'diagnosticLog') {
      // 診断ログも読み取り専用。認証済みの接続(アクセスキー照合済み)にだけ届くため、
      // HTTP の取得口を別に設けてキーを URL に載せる必要がない。
      this.sendTo(socket, { channel: 'diagnosticLog', requestId: message.requestId, payload: this.handlers.getDiagnosticLog() })
      return
    }
    // channel === 'dispatch': payload は wsClientMessageSchema 内で rendererToMainMessageSchema により検証済み。
    this.handleDispatch(socket, message.payload)
  }

  private handleDispatch(socket: WebSocket, message: RendererToMainMessage): void {
    const clientId = this.clients.get(socket)
    if (clientId === undefined) return

    // 制御権の取得/解放は接続スコープの操作。機械操作より先にここで処理する。
    if (message.type === 'acquire-control') {
      // 先着優先: 誰も保持していないときのみ取得できる(奥取不可)。
      if (this.state.getControlHolder() === null) this.state.setControlHolder(clientId)
      return
    }
    if (message.type === 'release-control') {
      if (this.state.getControlHolder() === clientId) this.state.setControlHolder(null)
      return
    }

    // エラー報告は機械操作ではない。閲覧専用クライアント(ペンダント等)の不具合も追えるよう常に受け付ける。
    if (message.type === 'report-client-error') {
      void this.routeDispatch(message)
      return
    }

    // それ以外の機械操作は制御権を持つクライアントのみ許可(閲覧専用クライアントは破棄)。
    if (this.state.getControlHolder() !== clientId) return

    void this.routeDispatch(message)
  }

  private async routeDispatch(message: RendererToMainMessage): Promise<void> {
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
    for (const socket of this.clients.keys()) {
      if (socket.readyState === socket.OPEN) socket.send(json)
    }
  }

  private sendTo(socket: WebSocket, message: WsServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
  }
}

/** 接続 URL の `key` が入口のキーと一致するか。長さの違いも含めて比較時間から漏らさないようハッシュで比べる。 */
function isAuthorized(keyDigest: Buffer | null, req: IncomingMessage | undefined): boolean {
  if (keyDigest === null) return true
  const key = new URL(req?.url ?? '/', 'http://localhost').searchParams.get('key')
  if (key === null) return false
  return timingSafeEqual(digest(key), keyDigest)
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}
