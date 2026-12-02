import { describe, expect, it, vi } from 'vitest'
import type { WebSocket, WebSocketServer } from 'ws'
import { GrblState } from '../grbl/state'
import { WsGateway } from './wsGateway'
import type { GatewayHandlers } from './dispatcher'
import { WS_CLOSE_UNAUTHORIZED, type WsClientMessage, type WsServerMessage } from '../../shared/ipcContract'

/**
 * 実ネットワークを使わず WsGateway を検証するための最小フェイク。
 * `ws` の WebSocket/WebSocketServer のうち、WsGateway が触るメソッドのみを模倣する。
 */
const OPEN = 1

class FakeSocket {
  readyState = OPEN
  readonly OPEN = OPEN
  readonly sent: string[] = []
  private readonly listeners = new Map<string, ((arg: unknown) => void)[]>()

  on(event: string, cb: (arg: unknown) => void): this {
    const list = this.listeners.get(event) ?? []
    list.push(cb)
    this.listeners.set(event, list)
    return this
  }

  send(data: string): void {
    this.sent.push(data)
  }

  closeCode: number | undefined

  close(code?: number): void {
    this.closeCode = code
    this.readyState = 0
    this.emit('close', undefined)
  }

  pings = 0
  terminated = false

  ping(): void {
    this.pings++
  }

  /** half-open の再現: 実際の ws と違い close イベントは発火させない(届かない回線断を模す)。 */
  terminate(): void {
    this.terminated = true
    this.readyState = 3
  }

  emit(event: string, arg: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) cb(arg)
  }

  clientSend(message: WsClientMessage): void {
    this.emit('message', JSON.stringify(message))
  }

  sentMessages(): WsServerMessage[] {
    return this.sent.map((s) => JSON.parse(s) as WsServerMessage)
  }

  /** hello で受領した自分の clientId。 */
  clientId(): string {
    const hello = this.sentMessages().find((m) => m.channel === 'hello')
    if (!hello || hello.channel !== 'hello') throw new Error('hello を受信していません')
    return hello.clientId
  }

  latestState() {
    const states = this.sentMessages().filter((m) => m.channel === 'stateChanged')
    return states.at(-1)
  }
}

class FakeServer {
  private connectionCb: ((socket: FakeSocket, req: { url: string }) => void) | null = null

  on(event: string, cb: (socket: FakeSocket, req: { url: string }) => void): this {
    if (event === 'connection') this.connectionCb = cb
    return this
  }

  off(): this {
    return this
  }

  connect(socket: FakeSocket, url = '/'): void {
    this.connectionCb?.(socket, { url })
  }
}

function makeHandlers(overrides: Partial<GatewayHandlers> = {}): GatewayHandlers {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    sendCommand: vi.fn(),
    reportClientError: vi.fn(),
    getDiagnosticLog: () => ({ path: null, text: '', truncated: false }),
    jog: vi.fn(),
    zero: vi.fn(),
    gotoWorkZero: vi.fn(),
    home: vi.fn(),
    unlock: vi.fn(),
    softReset: vi.fn(),
    loadFile: vi.fn(),
    clearFile: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    queueAdd: vi.fn(),
    queueRemove: vi.fn(),
    queueClear: vi.fn(),
    queueConfirm: vi.fn(),
    setPollInterval: vi.fn(),
    updateOscSettings: vi.fn(),
    updateJobSettings: vi.fn(),
    refreshGrblSettings: vi.fn(),
    revealFile: vi.fn(),
    listPorts: vi.fn(async () => []),
    getJobLines: vi.fn(() => ({ fileName: null, lines: [] })),
    ...overrides,
  }
}

function setup(handlers: GatewayHandlers, pushIntervalMs = 0) {
  const state = new GrblState()
  const server = new FakeServer()
  const gateway = new WsGateway([{ server: server as unknown as WebSocketServer }], state, handlers, { pushIntervalMs })
  gateway.start()
  const connect = (socket: FakeSocket) => server.connect(socket as unknown as WebSocket & FakeSocket)
  return { state, server, gateway, connect }
}

describe('WsGateway 基本', () => {
  it('接続直後に hello(clientId)と状態スナップショットを送る', () => {
    const { connect } = setup(makeHandlers())
    const socket = new FakeSocket()
    connect(socket)

    const msgs = socket.sentMessages()
    expect(msgs[0].channel).toBe('hello')
    expect(msgs[1].channel).toBe('stateChanged')
    expect(msgs[1]).toMatchObject({ payload: { connection: { connected: false } } })
    expect(socket.clientId()).toMatch(/^c-\d+$/)
  })

  it('listPorts は制御権に関わらず requestId 付きで応答する', async () => {
    const handlers = makeHandlers({ listPorts: vi.fn(async () => [{ path: '/dev/ttyUSB0' }]) })
    const { connect } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.clientSend({ channel: 'listPorts', requestId: 'req-1' })
    await Promise.resolve()
    await Promise.resolve()

    const reply = socket.sentMessages().find((m) => m.channel === 'listPorts')
    expect(reply).toEqual({ channel: 'listPorts', requestId: 'req-1', payload: [{ path: '/dev/ttyUSB0' }] })
  })

  it('jobLines は制御権に関わらず requestId 付きで応答する(閲覧専用クライアントも軌跡を描ける)', () => {
    const handlers = makeHandlers({
      getJobLines: vi.fn(() => ({ fileName: 'a.gcode', lines: ['G0 X1', 'G0 X2'] })),
    })
    const { connect } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.clientSend({ channel: 'jobLines', requestId: 'req-9' })

    const reply = socket.sentMessages().find((m) => m.channel === 'jobLines')
    expect(reply).toEqual({
      channel: 'jobLines',
      requestId: 'req-9',
      payload: { fileName: 'a.gcode', lines: ['G0 X1', 'G0 X2'] },
    })
  })

  it('diagnosticLog は制御権に関わらず応答する(閲覧専用の端末からもログを取得できる)', () => {
    const handlers = makeHandlers({
      getDiagnosticLog: vi.fn(() => ({ path: '/var/log/gt.log', text: 'line\n', truncated: false })),
    })
    const { connect } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.clientSend({ channel: 'diagnosticLog', requestId: 'req-3' })

    expect(socket.sentMessages().find((m) => m.channel === 'diagnosticLog')).toEqual({
      channel: 'diagnosticLog',
      requestId: 'req-3',
      payload: { path: '/var/log/gt.log', text: 'line\n', truncated: false },
    })
  })

  it('画面側のエラー報告は制御権を持たない端末からも受け付ける', async () => {
    const handlers = makeHandlers()
    const { connect } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    // level を省いた(古い画面の)報告も error として受け付ける
    socket.emit(
      'message',
      JSON.stringify({ channel: 'dispatch', payload: { type: 'report-client-error', source: 'pendant', message: 'boom' } }),
    )
    await Promise.resolve()
    expect(handlers.reportClientError).toHaveBeenCalledWith('pendant', 'boom', undefined, 'error')
  })

  it('不正な dispatch ペイロードはスキーマ検証で拒否する', () => {
    const handlers = makeHandlers()
    const { connect, state } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.emit('message', JSON.stringify({ channel: 'dispatch', payload: { type: 'jog', x: 1, y: 0, z: 0, stepSize: -1 } }))
    expect(handlers.jog).not.toHaveBeenCalled()
    expect(state.getState().console.lines.some((l) => l.text.includes('不正なWSメッセージ'))).toBe(true)
  })

  it('状態変化を全接続クライアントへ broadcast する', () => {
    const { connect, state } = setup(makeHandlers(), 0)
    const a = new FakeSocket()
    const b = new FakeSocket()
    connect(a)
    connect(b)

    state.setConnection({ connected: true, port: '/dev/ttyUSB0', baudRate: 115200 })

    expect(a.latestState()).toMatchObject({ payload: { connection: { connected: true } } })
    expect(b.latestState()).toMatchObject({ payload: { connection: { connected: true } } })
  })
})

describe('WsGateway 制御権ポリシー', () => {
  it('制御権を持たないクライアントの機械操作は破棄される(閲覧専用)', () => {
    const handlers = makeHandlers()
    const { connect } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.clientSend({ channel: 'dispatch', payload: { type: 'jog', x: 1, y: 0, z: 0, stepSize: 5 } })
    expect(handlers.jog).not.toHaveBeenCalled()
  })

  it('acquire-control で制御権を取得すると操作が通り、holderId が push される', () => {
    const handlers = makeHandlers()
    const { connect } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    expect(socket.latestState()).toMatchObject({ payload: { control: { holderId: socket.clientId() } } })

    socket.clientSend({ channel: 'dispatch', payload: { type: 'jog', x: 1, y: 0, z: 0, stepSize: 5 } })
    expect(handlers.jog).toHaveBeenCalledWith(1, 0, 0, 5)
  })

  it('先着優先: 保持中は別クライアントが acquire しても奪えない', () => {
    const handlers = makeHandlers()
    const { connect } = setup(handlers)
    const a = new FakeSocket()
    const b = new FakeSocket()
    connect(a)
    connect(b)

    a.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    const holderAfterA = a.clientId()
    b.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })

    // 依然として a が保持者。b の操作は通らない。
    expect(b.latestState()).toMatchObject({ payload: { control: { holderId: holderAfterA } } })
    b.clientSend({ channel: 'dispatch', payload: { type: 'home' } })
    expect(handlers.home).not.toHaveBeenCalled()
  })

  it('release-control で解放すると別クライアントが取得できる', () => {
    const handlers = makeHandlers()
    const { connect, state } = setup(handlers)
    const a = new FakeSocket()
    const b = new FakeSocket()
    connect(a)
    connect(b)

    a.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    a.clientSend({ channel: 'dispatch', payload: { type: 'release-control' } })
    expect(state.getControlHolder()).toBeNull()

    b.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    expect(state.getControlHolder()).toBe(b.clientId())
  })

  it('制御クライアントの切断で制御権が自動解放される(ジョブは継続=state は無変更)', () => {
    const handlers = makeHandlers()
    const { connect, state } = setup(handlers)
    const socket = new FakeSocket()
    connect(socket)

    socket.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    expect(state.getControlHolder()).toBe(socket.clientId())

    socket.close()
    expect(state.getControlHolder()).toBeNull()
  })
})

describe('WsGateway ハートビート', () => {
  function setupWithHeartbeat(handlers: GatewayHandlers, heartbeatIntervalMs: number) {
    const state = new GrblState()
    const server = new FakeServer()
    const gateway = new WsGateway([{ server: server as unknown as WebSocketServer }], state, handlers, {
      pushIntervalMs: 0,
      heartbeatIntervalMs,
    })
    gateway.start()
    const connect = (socket: FakeSocket) => server.connect(socket as unknown as WebSocket & FakeSocket)
    return { state, gateway, connect }
  }

  it('pong が返らない制御クライアントは切断扱いになり、close が届かなくても制御権が解放される', () => {
    vi.useFakeTimers()
    try {
      const { connect, state, gateway } = setupWithHeartbeat(makeHandlers(), 1000)
      const socket = new FakeSocket()
      connect(socket)
      socket.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })

      vi.advanceTimersByTime(1000)
      expect(socket.pings).toBe(1)
      expect(state.getControlHolder()).toBe(socket.clientId())

      // pong 無しのまま次の周期 → 切断扱い。
      vi.advanceTimersByTime(1000)
      expect(socket.terminated).toBe(true)
      expect(state.getControlHolder()).toBeNull()

      // 解放後は別クライアント(再接続した本人を含む)が取得できる。
      const next = new FakeSocket()
      connect(next)
      next.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
      expect(state.getControlHolder()).toBe(next.clientId())
      gateway.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pong(または任意のフレーム)を返すクライアントは維持される', () => {
    vi.useFakeTimers()
    try {
      const { connect, state, gateway } = setupWithHeartbeat(makeHandlers(), 1000)
      const ponger = new FakeSocket()
      const talker = new FakeSocket()
      connect(ponger)
      connect(talker)
      ponger.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })

      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(1000)
        ponger.emit('pong', undefined)
        talker.clientSend({ channel: 'jobLines', requestId: `r-${i}` })
      }

      expect(ponger.terminated).toBe(false)
      expect(talker.terminated).toBe(false)
      expect(state.getControlHolder()).toBe(ponger.clientId())
      gateway.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('WsGateway アクセスキー', () => {
  const KEY = 'correct-horse-battery-staple'

  function setupWithKey(handlers: GatewayHandlers, onUnauthorized?: (addr: string | undefined) => void) {
    const state = new GrblState()
    const server = new FakeServer()
    const gateway = new WsGateway(
      [{ server: server as unknown as WebSocketServer, accessKey: KEY }],
      state,
      handlers,
      { pushIntervalMs: 0, onUnauthorized },
    )
    gateway.start()
    return { state, server, gateway }
  }

  it.each([
    ['キー無し', '/'],
    ['キー違い', '/?key=wrong-key-wrong-key'],
    ['前方一致だけ', `/?key=${KEY.slice(0, -1)}`],
  ])('%s の接続は hello も状態も送らずに 4401 で閉じ、操作も届かない', (_label, url) => {
    const handlers = makeHandlers()
    const { server, state, gateway } = setupWithKey(handlers)
    const socket = new FakeSocket()
    server.connect(socket, url)

    expect(socket.closeCode).toBe(WS_CLOSE_UNAUTHORIZED)
    expect(socket.sent).toEqual([])
    socket.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    expect(state.getControlHolder()).toBeNull()
    gateway.stop()
  })

  it('拒否した接続は onUnauthorized で知らせる(拒否された画面には理由が届かないため)', () => {
    const onUnauthorized = vi.fn()
    const { server, gateway } = setupWithKey(makeHandlers(), onUnauthorized)
    server.connect(new FakeSocket(), '/?key=wrong')
    server.connect(new FakeSocket(), `/?key=${encodeURIComponent(KEY)}`)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    gateway.stop()
  })

  it('キーが一致する接続は通常どおり受理され、制御権を取得できる', () => {
    const handlers = makeHandlers()
    const { server, state, gateway } = setupWithKey(handlers)
    const socket = new FakeSocket()
    server.connect(socket, `/?key=${encodeURIComponent(KEY)}`)

    expect(socket.closeCode).toBeUndefined()
    socket.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    expect(state.getControlHolder()).toBe(socket.clientId())
    gateway.stop()
  })
})

describe('WsGateway 入口の分離(tailnet 内専用 + 公開)', () => {
  const KEY = 'correct-horse-battery-staple'

  function setupTwoEntrances(handlers: GatewayHandlers) {
    const state = new GrblState()
    const privateServer = new FakeServer()
    const publicServer = new FakeServer()
    const gateway = new WsGateway(
      [
        { server: privateServer as unknown as WebSocketServer },
        { server: publicServer as unknown as WebSocketServer, accessKey: KEY },
      ],
      state,
      handlers,
      { pushIntervalMs: 0 },
    )
    gateway.start()
    return { state, privateServer, publicServer, gateway }
  }

  it('内部用入口はキー無しで受理し、公開用入口はキー無しを拒否する', () => {
    const { privateServer, publicServer, gateway } = setupTwoEntrances(makeHandlers())
    const inside = new FakeSocket()
    const outsider = new FakeSocket()
    privateServer.connect(inside, '/')
    publicServer.connect(outsider, '/')

    expect(inside.closeCode).toBeUndefined()
    expect(inside.clientId()).toMatch(/^c-\d+$/)
    expect(outsider.closeCode).toBe(WS_CLOSE_UNAUTHORIZED)
    gateway.stop()
  })

  it('入口が違っても制御権は 1 つ: 内部の保持中は公開側から奪えず、状態は両方へ push される', () => {
    const handlers = makeHandlers()
    const { privateServer, publicServer, state, gateway } = setupTwoEntrances(handlers)
    const inside = new FakeSocket()
    const outsider = new FakeSocket()
    privateServer.connect(inside, '/')
    publicServer.connect(outsider, `/?key=${KEY}`)

    inside.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    outsider.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    expect(state.getControlHolder()).toBe(inside.clientId())
    expect(inside.clientId()).not.toBe(outsider.clientId())
    expect(outsider.latestState()).toMatchObject({ payload: { control: { holderId: inside.clientId() } } })

    outsider.clientSend({ channel: 'dispatch', payload: { type: 'home' } })
    expect(handlers.home).not.toHaveBeenCalled()

    inside.clientSend({ channel: 'dispatch', payload: { type: 'release-control' } })
    outsider.clientSend({ channel: 'dispatch', payload: { type: 'acquire-control' } })
    outsider.clientSend({ channel: 'dispatch', payload: { type: 'home' } })
    expect(handlers.home).toHaveBeenCalledTimes(1)
    gateway.stop()
  })
})
