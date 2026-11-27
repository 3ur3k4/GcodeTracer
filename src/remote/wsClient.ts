/**
 * リモート運用モードのクライアント側境界(設計書 §3・§4・§5)。
 *
 * Electron 版では preload.ts が `window.api` を公開するが、ブラウザ(Pi のサーバが配信した dist/)には
 * preload が無い。そこで同一シェイプ(GcodeTracerApi)の実装を WebSocket 上に用意し、`window.api` として
 * 注入する。これにより useIpc.ts から上のレンダラは一切変更せずに Electron / リモート双方で動く。
 *
 * サーバ側の WsGateway と対になるプロトコル:
 *  - 送信: { channel: 'dispatch', payload } / { channel: 'listPorts' | 'jobLines', requestId }
 *  - 受信: { channel: 'stateChanged', payload } / { channel: 'listPorts' | 'jobLines', requestId, payload }
 */
import {
  WS_CLOSE_UNAUTHORIZED,
  type AppState,
  type DiagnosticLogContent,
  type JobLines,
  type PortInfo,
  type WsClientMessage,
  type WsServerMessage,
} from '@shared/ipcContract'
import type { GcodeTracerApi } from '../../electron/preload'

const REQUEST_TIMEOUT_MS = 5000
const RECONNECT_DELAY_MS = 1000

/** requestId で相関させる request/response(Electron の invoke 相当)のチャンネル。 */
type RequestChannel = 'listPorts' | 'jobLines' | 'diagnosticLog'

interface PendingRequest {
  resolve: (payload: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export function createWsApi(url: string): GcodeTracerApi {
  const stateListeners = new Set<(state: AppState) => void>()
  const controlIdListeners = new Set<(clientId: string) => void>()
  const linkListeners = new Set<(connected: boolean) => void>()
  // requestId → 応答待ちの Promise。listPorts / jobLines が共有する。
  const pending = new Map<string, PendingRequest>()
  // 未接続中に出した読み取り専用の問い合わせ(listPorts / jobLines)を貯め、open 時に flush する。
  // 機械操作(dispatch)はここに入れない: 再接続後にまとめて届くと、押した時点とは状況が変わった後で
  // 機械が動く(切断中に連打したジョグが遅れて全部実行される等)。切断中の操作は破棄する。
  const outbox: string[] = []
  // 切断中に起きた画面側のエラー報告。機械操作ではないため遅れて届いても害がなく、むしろ切断中の不具合こそ
  // 追跡に要る。再接続時に送る。上限を超えたら古いものから捨て、捨てた件数を最後に添える。
  const MAX_PENDING_REPORTS = 20
  const pendingReports: string[] = []
  let droppedReports = 0
  // 直近の状態スナップショット。遅れて購読した listener にも即座に届けるためキャッシュする。
  let lastState: AppState | null = null
  // hello で受領した自分の clientId。再接続のたびに新しい値になる(旧接続の制御権は自動解放済み)。
  let myClientId: string | null = null
  // WS の接続状態。切断中は操作が届かないため UI に明示する(ControlChip)。
  let linkConnected = false
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let requestCounter = 0

  function setLinkConnected(connected: boolean): void {
    if (linkConnected === connected) return
    linkConnected = connected
    for (const listener of linkListeners) listener(connected)
  }

  function connect(): void {
    socket = new WebSocket(url)
    socket.onopen = () => {
      setLinkConnected(true)
      for (const frame of outbox.splice(0)) socket?.send(frame)
      for (const frame of pendingReports.splice(0)) socket?.send(frame)
      if (droppedReports > 0) {
        reportWarning('wsClient', `切断中に記録できなかった画面側のエラー報告が ${droppedReports} 件あります(上限 ${MAX_PENDING_REPORTS} 件を超過)`)
        droppedReports = 0
      }
    }
    socket.onmessage = (event) => onFrame(String(event.data))
    socket.onclose = (event) => {
      setLinkConnected(false)
      // アクセスキー不一致は何度繋いでも通らない。再接続を止める(正しいリンクで開き直す)。
      if (event.code === WS_CLOSE_UNAUTHORIZED) {
        console.error('アクセスキーが一致しないため、サーバに接続を拒否されました。共有リンクを開き直してください。')
        return
      }
      scheduleReconnect()
    }
    socket.onerror = () => socket?.close()
  }

  function scheduleReconnect(): void {
    if (reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, RECONNECT_DELAY_MS)
  }

  function onFrame(data: string): void {
    let message: WsServerMessage
    try {
      message = JSON.parse(data) as WsServerMessage
    } catch (err) {
      // サーバとの取り決めが崩れている(バージョン違い等)。画面は動き続けるが痕跡は残す。
      reportWarning('onFrame', `サーバからのフレームを解析できませんでした: ${String(err)} / 先頭: ${data.slice(0, 200)}`)
      return
    }
    if (message.channel === 'hello') {
      myClientId = message.clientId
      for (const listener of controlIdListeners) listener(message.clientId)
    } else if (message.channel === 'stateChanged') {
      lastState = message.payload
      for (const listener of stateListeners) listener(message.payload)
    } else if (message.channel === 'listPorts' || message.channel === 'jobLines' || message.channel === 'diagnosticLog') {
      const request = pending.get(message.requestId)
      if (request) {
        clearTimeout(request.timer)
        pending.delete(message.requestId)
        request.resolve(message.payload)
      }
    }
  }

  function send(message: WsClientMessage): void {
    const frame = JSON.stringify(message)
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(frame)
      return
    }
    if (message.channel === 'dispatch') {
      if (message.payload.type === 'report-client-error') {
        pendingReports.push(frame)
        if (pendingReports.length > MAX_PENDING_REPORTS) {
          pendingReports.shift()
          droppedReports += 1
        }
        return
      }
      console.warn(`サーバ未接続のため操作を破棄しました: ${message.payload.type}`)
      return
    }
    outbox.push(frame)
  }

  /** このクライアント自身が握りつぶしたエラーの痕跡をサーバの診断ログへ残す(記録のみ)。 */
  function reportWarning(source: string, message: string): void {
    send({
      channel: 'dispatch',
      payload: { type: 'report-client-error', source: `remote ${source}`, message: message.slice(0, 4000), level: 'warn' },
    })
  }

  /** requestId 付きの単発問い合わせ。応答が来るまで(またはタイムアウトまで)待つ。 */
  function request<T>(channel: RequestChannel, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const requestId = `${channel}-${++requestCounter}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(new Error(`サーバへの問い合わせ(${channel})がタイムアウトしました`))
      }, timeoutMs)
      pending.set(requestId, { resolve: resolve as (payload: unknown) => void, reject, timer })
      send({ channel, requestId })
    })
  }

  connect()

  return {
    mode: 'remote',
    onLink(callback) {
      linkListeners.add(callback)
      // 購読時点の状態を即座に届ける(接続前に購読されるのが通常)。
      callback(linkConnected)
      return () => linkListeners.delete(callback)
    },
    dispatch(message) {
      send({ channel: 'dispatch', payload: message })
    },
    onState(callback) {
      stateListeners.add(callback)
      // 既にスナップショットを受信済みなら、購読直後に一度届ける(Electron の初回 push 相当)。
      if (lastState) callback(lastState)
      return () => stateListeners.delete(callback)
    },
    listPorts() {
      return request<PortInfo[]>('listPorts')
    },
    // ロード済みジョブの本文(設計書 §14.7)。ファイルを読み込んでいないクライアントもこれで軌跡を描ける。
    getJobLines() {
      return request<JobLines>('jobLines')
    },
    // 診断ログの末尾(最大 2MB)。回線の遅い端末でも取り切れるよう、待ち時間を長めに取る。
    getDiagnosticLog() {
      return request<DiagnosticLogContent>('diagnosticLog', 30_000)
    },
    // フルスクリーン切替は Electron ウィンドウ機能。ブラウザでは非対応(no-op / 発火しない)。
    onFullscreen() {
      return () => {}
    },
    onControlId(callback) {
      controlIdListeners.add(callback)
      // 既に hello を受領済みなら即座に届ける。再接続時は新しい id で再度発火する。
      if (myClientId !== null) callback(myClientId)
      return () => controlIdListeners.delete(callback)
    },
    // ブラウザの File にローカル絶対パスは存在しない。実行はファイル内容(lines)を送る方式で成立する(設計書 §6)。
    getPathForFile() {
      return ''
    },
  }
}
