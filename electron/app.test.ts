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

describe('コンソール送信', () => {
  const MANY = Array.from({ length: 60 }, (_, i) => `G1 X${i}`)

  async function connected() {
    const ctx = setup()
    await ctx.handlers.connect('/dev/mock-grbl', 115200)
    await flush() // 接続直後のポーリング応答を処理しておく
    return ctx
  }

  it('? はキューを経由せず即時送信し、次の状態報告を 1 行だけ表示する(ポーリング応答は出さない)', async () => {
    const { handlers, transport, state } = await connected()
    const before = state.getState().console.lines.length

    handlers.sendCommand('?')
    await flush()

    expect(transport.writes.at(-1)).toBe('?')
    expect(transport.writes).not.toContain('?\n')
    const added = state.getState().console.lines.slice(before)
    expect(added.map((l) => [l.direction, l.text])).toEqual([
      ['tx', '?'],
      ['rx', '<Idle|MPos:0.000,0.000,0.000|FS:0,0>'],
    ])

    // 以後の状態報告(ポーリング分)はコンソールに出ない
    transport.emit('<Idle|MPos:1.000,0.000,0.000|FS:0,0>\r\n')
    expect(state.getState().console.lines.length).toBe(before + 2)
  })

  it('! はジョブ実行中でもジョブ行より先に送られる', async () => {
    const { handlers, transport } = await connected()
    handlers.loadFile('many.gcode', MANY)
    handlers.start(0)

    handlers.sendCommand('!')

    const bang = transport.writes.indexOf('!')
    expect(bang).toBeGreaterThan(-1)
    expect(transport.writes.indexOf(`${MANY.at(-1)}\n`)).toBe(-1) // 末尾行はまだ送られていない
    handlers.cancel()
  })

  it('連続送信でも ok/error は送信行それぞれに対応付けられる', async () => {
    const { handlers, transport, state } = await connected()
    transport.queueResponse('ok\r\n')
    transport.queueResponse('error:20\r\n')

    handlers.sendCommand('G0 X1')
    handlers.sendCommand('G5 X1')
    await flush()

    const lines = state.getState().console.lines
    expect(lines.find((l) => l.text === 'G0 X1')?.ack).toBe('ok')
    expect(lines.find((l) => l.text === 'G5 X1')?.ack).toBe('error')
    const errorLine = lines.find((l) => l.isError)
    expect(errorLine).toMatchObject({ direction: 'rx' })
    expect(errorLine?.text).toMatch(/^error:20 /)
    // エラー行は失敗した送信行の直後に出る(診断ログの案内はさらにその後)
    expect(lines.indexOf(errorLine!)).toBe(lines.findIndex((l) => l.text === 'G5 X1') + 1)
    expect(lines.some((l) => l.text === 'ok')).toBe(false)
  })

  it('ジョブ行の ok は表示せず、error は行番号付きで表示する', async () => {
    const { handlers, transport, state } = await connected()
    transport.queueResponse('ok\r\n')
    transport.queueResponse('error:2\r\n')

    handlers.loadFile('sample.gcode', LINES)
    handlers.start(0)
    await flushUntilIdle(state)

    const lines = state.getState().console.lines
    expect(lines.some((l) => l.text === 'ok')).toBe(false)
    const err = lines.find((l) => l.isError)
    expect(err?.text).toMatch(/^行2: G0 X2 → error:2 /)
  })

  it('ジョブ実行中の通常行・ジョグは拒否して通知する', async () => {
    const { handlers, transport, state } = await connected()
    handlers.loadFile('many.gcode', MANY)
    handlers.start(0)

    handlers.sendCommand('G91')
    handlers.jog(1, 0, 0, 1)

    expect(transport.writes).not.toContain('G91\n')
    expect(transport.writes.some((w) => w.startsWith('G91 G0'))).toBe(false)
    const infos = state.getState().console.lines.filter((l) => l.direction === 'info').map((l) => l.text)
    expect(infos.some((t) => t.includes('コマンドを送信できません'))).toBe(true)
    expect(infos.some((t) => t.includes('ジョグできません'))).toBe(true)
    handlers.cancel()
  })

  it('ジョグ後の G90 は表示せず、ジョグ行の ack だけを確定させる', async () => {
    const { handlers, state } = await connected()
    handlers.jog(1, 0, 0, 1)
    await flush()

    const lines = state.getState().console.lines.filter((l) => l.direction !== 'info')
    expect(lines.map((l) => [l.text, l.ack])).toEqual([['G91 G0 G21 X1.000', 'ok']])
  })

  it('対応する送信の無い ok は無視し、error は表示する', async () => {
    const { transport, state } = await connected()
    const before = state.getState().console.lines.length

    transport.emit('ok\r\n')
    expect(state.getState().console.lines.length).toBe(before)

    transport.emit('error:9\r\n')
    expect(state.getState().console.lines.at(-1)).toMatchObject({ isError: true })
  })

  it('ソフトリセットで応答が来なくなった送信の pending 表示を外す', async () => {
    const { handlers, transport, state } = await connected()
    transport.write = () => {} // 応答を返さない(ok 待ちのまま)
    handlers.sendCommand('G4 P10')
    expect(state.getState().console.lines.find((l) => l.text === 'G4 P10')?.ack).toBe('pending')

    handlers.softReset()
    expect(state.getState().console.lines.find((l) => l.text === 'G4 P10')?.ack).toBeUndefined()
  })
})
