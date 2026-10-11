/**
 * ジョブの「登録(load-file)」と「開始(start)」の分割(設計書 §14.7)を、composition root 経由で検証する。
 * トランスポートは MockTransport、Gateway はハンドラを取り出すだけのスタブを注入する。
 */
import { describe, expect, it, vi } from 'vitest'
import { createApp } from './app'
import { MockTransport } from './serial/mockTransport'
import type { GatewayHandlers } from './ipc/dispatcher'
import type { GrblState } from './grbl/state'
import { createMemorySettingsStore, type SettingsStore } from './settings/settingsStore'

function setup(settingsStore: SettingsStore = createMemorySettingsStore()) {
  const transport = new MockTransport()
  let handlers!: GatewayHandlers
  let state!: GrblState

  const app = createApp({
    createGateway: (s, h) => {
      state = s
      handlers = h
      return { start: vi.fn(), stop: vi.fn() }
    },
    createTransport: () => transport,
    revealFile: vi.fn(),
    settingsStore,
  })

  return { app, transport, handlers, state }
}

async function flush(times = 30): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

/** ジョブが完走するまでマイクロタスクを回す。 */
async function flushUntilIdle(state: GrblState, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks && state.getState().job.running; i++) await Promise.resolve()
}

const LINES = ['G0 X1', 'G0 X2', 'G0 X3']

describe('load-file / start の分割', () => {
  it('load-file は AppState にファイル名と行数だけを載せ、本文は getJobLines で返す', () => {
    const { handlers, state } = setup()

    handlers.loadFile('sample.gcode', LINES)

    const job = state.getState().job
    expect(job.fileName).toBe('sample.gcode')
    expect(job.loadedLines).toBe(3)
    expect(job.running).toBe(false)
    // 本文は状態pushに載せない(全クライアントへ最大10Hzで broadcast されるため)。
    expect(JSON.stringify(state.getState())).not.toContain('G0 X1')
    expect(handlers.getJobLines()).toEqual({ fileName: 'sample.gcode', lines: LINES })
  })

  it('start は lines を伴わずに登録済みジョブを実行する', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('sample.gcode', LINES)
    handlers.start(0)
    await flushUntilIdle(state)

    expect(transport.writes.filter((w) => w !== '?')).toEqual(['G0 X1\n', 'G0 X2\n', 'G0 X3\n'])
  })

  it('start は startLine から再開する', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('sample.gcode', LINES)
    handlers.start(2)
    await flushUntilIdle(state)

    expect(transport.writes.filter((w) => w !== '?')).toEqual(['G0 X3\n'])
  })

  it('ファイル未登録での start は実行されず、理由をコンソールへ残す', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.start(0)
    await flush()

    expect(transport.writes.filter((w) => w !== '?')).toEqual([])
    expect(state.getState().console.lines.some((l) => l.text.includes('読み込まれていません'))).toBe(true)
  })

  it('完了後もロード済みジョブは保持され、再送なしで再実行できる', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('sample.gcode', LINES)
    handlers.start(0)
    await flushUntilIdle(state)
    expect(state.getState().job.fileName).toBe('sample.gcode')

    handlers.start(0)
    await flushUntilIdle(state)

    expect(transport.writes.filter((w) => w !== '?')).toEqual([
      'G0 X1\n', 'G0 X2\n', 'G0 X3\n',
      'G0 X1\n', 'G0 X2\n', 'G0 X3\n',
    ])
  })
})

describe('実行中の load-file 拒否', () => {
  it('実行中は登録を差し替えず、拒否をコンソールへ通知する', async () => {
    const { handlers, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('first.gcode', LINES)
    handlers.start(0)
    expect(state.getState().job.running).toBe(true)

    handlers.loadFile('second.gcode', ['G0 X9'])

    expect(state.getState().job.fileName).toBe('first.gcode')
    expect(handlers.getJobLines().lines).toEqual(LINES)
    expect(state.getState().console.lines.some((l) => l.text.includes('実行中はファイルを読み込めません'))).toBe(true)

    await flushUntilIdle(state)
  })

  it('実行中は clear-file も拒否する', async () => {
    const { handlers, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('first.gcode', LINES)
    handlers.start(0)
    handlers.clearFile()

    expect(state.getState().job.fileName).toBe('first.gcode')
    await flushUntilIdle(state)
  })

  it('停止(キャンセル)後は再度登録できる', async () => {
    const { handlers, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('first.gcode', LINES)
    handlers.start(0)
    handlers.cancel()
    expect(state.getState().job.running).toBe(false)

    handlers.loadFile('second.gcode', ['G0 X9'])

    expect(state.getState().job.fileName).toBe('second.gcode')
    expect(handlers.getJobLines()).toEqual({ fileName: 'second.gcode', lines: ['G0 X9'] })
  })

  it('切断でジョブは継続不能になるため、running を残さず以後の登録を妨げない', async () => {
    const { handlers, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('first.gcode', LINES)
    handlers.start(0)
    await handlers.disconnect()

    expect(state.getState().job.running).toBe(false)
    // ロード済みジョブ自体は接続のライフサイクルから独立している。
    expect(state.getState().job.fileName).toBe('first.gcode')

    handlers.loadFile('second.gcode', ['G0 X9'])
    expect(state.getState().job.fileName).toBe('second.gcode')
  })
})

describe('clear-file', () => {
  it('停止中の clear-file は登録を破棄する', () => {
    const { handlers, state } = setup()

    handlers.loadFile('sample.gcode', LINES)
    handlers.clearFile()

    expect(state.getState().job.fileName).toBeNull()
    expect(state.getState().job.loadedLines).toBe(0)
    expect(handlers.getJobLines()).toEqual({ fileName: null, lines: [] })
  })
})

describe('完了時に原点へ戻る', () => {
  const RETURN = 'G90 G0 X0 Y0 Z0\n'

  it('既定(無効)では完了後に原点復帰を送らない', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.loadFile('sample.gcode', LINES)
    handlers.start(0)
    await flushUntilIdle(state)
    await flush()

    expect(transport.writes).not.toContain(RETURN)
  })

  it('有効時はエラーなく完走したあとに原点復帰を送る', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.updateJobSettings(true)
    expect(state.getState().jobSettings.returnToOriginOnComplete).toBe(true)

    handlers.loadFile('sample.gcode', LINES)
    handlers.start(0)
    await flushUntilIdle(state)
    await flush()

    expect(transport.writes.filter((w) => w !== '?')).toEqual(['G0 X1\n', 'G0 X2\n', 'G0 X3\n', RETURN])
  })

  it('有効でもエラー停止では原点復帰しない', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.updateJobSettings(true)
    handlers.loadFile('sample.gcode', LINES)
    transport.queueResponse('error:2\r\n')
    handlers.start(0)
    await flushUntilIdle(state)
    await flush()

    expect(transport.writes).not.toContain(RETURN)
  })

  it('有効でもキャンセルでは原点復帰しない', async () => {
    const { handlers, transport } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.updateJobSettings(true)
    handlers.loadFile('sample.gcode', LINES)
    handlers.start(0)
    handlers.cancel()
    await flush()

    expect(transport.writes).not.toContain(RETURN)
  })

  it('設定の変更は保存され、次回起動時に読み戻される', () => {
    const store = createMemorySettingsStore()

    setup(store).handlers.updateJobSettings(true)
    expect(store.load().jobSettings.returnToOriginOnComplete).toBe(true)

    const { state } = setup(store)
    expect(state.getState().jobSettings.returnToOriginOnComplete).toBe(true)
  })
})
