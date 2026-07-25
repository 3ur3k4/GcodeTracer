import { describe, expect, it, vi } from 'vitest'
import type { WebSocket, WebSocketServer } from 'ws'
import { GrblState } from '../grbl/state'
import { WsGateway } from './wsGateway'
import type { GatewayHandlers } from './dispatcher'
import type { WsClientMessage, WsServerMessage } from '../../shared/ipcContract'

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

  close(): void {
    this.readyState = 0
    this.emit('close', undefined)
  }

  emit(event: string, arg: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) cb(arg)
  }

  /** テスト補助: サーバへメッセージを送ったことにする。 */
  clientSend(message: WsClientMessage): void {
    this.emit('message', JSON.stringify(message))
  }

  sentMessages(): WsServerMessage[] {
    return this.sent.map((s) => JSON.parse(s) as WsServerMessage)
  }
}

class FakeServer {
  private connectionCb: ((socket: FakeSocket) => void) | null = null

  on(event: string, cb: (socket: FakeSocket) => void): this {
    if (event === 'connection') this.connectionCb = cb
    return this
  }

  off(): this {
    return this
  }

  connect(socket: FakeSocket): void {
    this.connectionCb?.(socket)
  }
}

function makeHandlers(overrides: Partial<GatewayHandlers> = {}): GatewayHandlers {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    sendCommand: vi.fn(),
    jog: vi.fn(),
    zero: vi.fn(),
    gotoWorkZero: vi.fn(),
    home: vi.fn(),
    unlock: vi.fn(),
    softReset: vi.fn(),
    runFile: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    setPollInterval: vi.fn(),
    updateOscSettings: vi.fn(),
    revealFile: vi.fn(),
    listPorts: vi.fn(async () => []),
    ...overrides,
  }
}

function setup(handlers: GatewayHandlers, pushIntervalMs = 0) {
  const state = new GrblState()
  const server = new FakeServer()
  const gateway = new WsGateway(
    server as unknown as WebSocketServer,
    state,
    handlers,
    pushIntervalMs,
  )
  gateway.start()
  return { state, server, gateway }
}

describe('WsGateway', () => {
  it('接続直後に現在の状態スナップショットを送る', () => {
    const { server } = setup(makeHandlers())
    const socket = new FakeSocket()
    server.connect(socket)

    const msgs = socket.sentMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0].channel).toBe('stateChanged')
    expect(msgs[0]).toMatchObject({ payload: { connection: { connected: false } } })
  })

  it('dispatch を検証済みで対応ハンドラへルーティングする', () => {
    const handlers = makeHandlers()
    const { server } = setup(handlers)
    const socket = new FakeSocket()
    server.connect(socket as unknown as WebSocket & FakeSocket)

    socket.clientSend({ channel: 'dispatch', payload: { type: 'jog', x: 1, y: 0, z: 0, stepSize: 5 } })
    expect(handlers.jog).toHaveBeenCalledWith(1, 0, 0, 5)
  })

  it('不正な dispatch ペイロードは拒否しハンドラを呼ばない', () => {
    const handlers = makeHandlers()
    const { server, state } = setup(handlers)
    const socket = new FakeSocket()
    server.connect(socket as unknown as WebSocket & FakeSocket)

    // stepSize が負(スキーマ違反)
    socket.emit('message', JSON.stringify({ channel: 'dispatch', payload: { type: 'jog', x: 1, y: 0, z: 0, stepSize: -1 } }))
    expect(handlers.jog).not.toHaveBeenCalled()
    expect(state.getState().console.lines.some((l) => l.text.includes('不正なWSメッセージ'))).toBe(true)
  })

  it('listPorts に requestId 付きで応答する', async () => {
    const handlers = makeHandlers({ listPorts: vi.fn(async () => [{ path: '/dev/ttyUSB0' }]) })
    const { server } = setup(handlers)
    const socket = new FakeSocket()
    server.connect(socket as unknown as WebSocket & FakeSocket)

    socket.clientSend({ channel: 'listPorts', requestId: 'req-1' })
    await Promise.resolve()
    await Promise.resolve()

    const reply = socket.sentMessages().find((m) => m.channel === 'listPorts')
    expect(reply).toEqual({ channel: 'listPorts', requestId: 'req-1', payload: [{ path: '/dev/ttyUSB0' }] })
  })

  it('状態変化を全接続クライアントへ broadcast する', () => {
    const { server, state } = setup(makeHandlers(), 0)
    const a = new FakeSocket()
    const b = new FakeSocket()
    server.connect(a as unknown as WebSocket & FakeSocket)
    server.connect(b as unknown as WebSocket & FakeSocket)

    state.setConnection({ connected: true, port: '/dev/ttyUSB0', baudRate: 115200 })

    // 初回スナップショット + 変化 broadcast の2通
    const aStates = a.sentMessages().filter((m) => m.channel === 'stateChanged')
    const bStates = b.sentMessages().filter((m) => m.channel === 'stateChanged')
    expect(aStates.length).toBeGreaterThanOrEqual(2)
    expect(bStates.length).toBeGreaterThanOrEqual(2)
    expect(aStates.at(-1)).toMatchObject({ payload: { connection: { connected: true } } })
  })
})
