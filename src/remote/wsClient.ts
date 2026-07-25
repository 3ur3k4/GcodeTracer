/**
 * リモート運用モードのクライアント側境界(設計書 §3・§4・§5)。
 *
 * Electron 版では preload.ts が `window.api` を公開するが、ブラウザ(Pi のサーバが配信した dist/)には
 * preload が無い。そこで同一シェイプ(GcodeTracerApi)の実装を WebSocket 上に用意し、`window.api` として
 * 注入する。これにより useIpc.ts から上のレンダラは一切変更せずに Electron / リモート双方で動く。
 *
 * サーバ側の WsGateway と対になるプロトコル:
 *  - 送信: { channel: 'dispatch', payload } / { channel: 'listPorts', requestId }
 *  - 受信: { channel: 'stateChanged', payload } / { channel: 'listPorts', requestId, payload }
 */
import type {
  AppState,
  PortInfo,
  WsClientMessage,
  WsServerMessage,
} from '@shared/ipcContract'
import type { GcodeTracerApi } from '../../electron/preload'

const LIST_PORTS_TIMEOUT_MS = 5000
const RECONNECT_DELAY_MS = 1000

export function createWsApi(url: string): GcodeTracerApi {
  const stateListeners = new Set<(state: AppState) => void>()
  const controlIdListeners = new Set<(clientId: string) => void>()
  const linkListeners = new Set<(connected: boolean) => void>()
  const pendingListPorts = new Map<string, { resolve: (ports: PortInfo[]) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  // 未接続中に送ろうとしたフレームを貯め、open 時に flush する。
  const outbox: string[] = []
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
    }
    socket.onmessage = (event) => onFrame(String(event.data))
    socket.onclose = () => {
      setLinkConnected(false)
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
    } catch {
      return
    }
    if (message.channel === 'hello') {
      myClientId = message.clientId
      for (const listener of controlIdListeners) listener(message.clientId)
    } else if (message.channel === 'stateChanged') {
      lastState = message.payload
      for (const listener of stateListeners) listener(message.payload)
    } else if (message.channel === 'listPorts') {
      const pending = pendingListPorts.get(message.requestId)
      if (pending) {
        clearTimeout(pending.timer)
        pendingListPorts.delete(message.requestId)
        pending.resolve(message.payload)
      }
    }
  }

  function send(message: WsClientMessage): void {
    const frame = JSON.stringify(message)
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(frame)
    else outbox.push(frame)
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
      const requestId = `lp-${++requestCounter}`
      return new Promise<PortInfo[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingListPorts.delete(requestId)
          reject(new Error('ポート一覧の取得がタイムアウトしました'))
        }, LIST_PORTS_TIMEOUT_MS)
        pendingListPorts.set(requestId, { resolve, reject, timer })
        send({ channel: 'listPorts', requestId })
      })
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
