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
import { DiagnosticLog, createMemorySink } from './log/diagnosticLog'

function setup(settingsStore: SettingsStore = createMemorySettingsStore()) {
  const transport = new MockTransport()
  const logSink = createMemorySink()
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
    diagnosticLog: new DiagnosticLog(logSink),
  })

  return { app, transport, handlers, state, logSink }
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
  const LIFT = 'G90 G0 Z0\n'
  const RETURN = 'G0 X0 Y0\n'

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

    expect(transport.writes.filter((w) => w !== '?')).toEqual(['G0 X1\n', 'G0 X2\n', 'G0 X3\n', LIFT, RETURN])
  })

  it('原点へ戻るときは先に Z0(ペンを上げた位置)へ上げ、上げられなければ XY を動かさない', async () => {
    const { handlers, transport } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.gotoWorkZero()
    await flush()
    expect(transport.writes.filter((w) => w !== '?')).toEqual([LIFT, RETURN])

    transport.writes.length = 0
    transport.queueResponse('error:9\r\n')
    handlers.gotoWorkZero()
    await flush()
    expect(transport.writes.filter((w) => w !== '?')).toEqual([LIFT])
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

describe('診断ログ', () => {
  it('GRBL の error では、送った行と応答を含む直前の通信を書き出す', async () => {
    const { handlers, transport, logSink } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    await flush()
    transport.queueResponse('error:20\r\n')

    handlers.sendCommand('G5 X1')
    await flush()

    const text = logSink.text()
    expect(text).toContain('接続: /dev/mock-grbl @ 115200')
    expect(text).toMatch(/> G5 X1\n.*< error:20/s)
    expect(text).toContain('---- 状況 ----')
  })

  it('ポートを開いた直後の起動メッセージは想定内、実行中の再起動は警告になる', async () => {
    const { handlers, transport, logSink } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.emit("Grbl 1.1h ['$' for help]\r\n")
    expect(logSink.text()).not.toContain('予期せず再起動')

    transport.emit("Grbl 1.1h ['$' for help]\r\n")
    expect(logSink.text()).toContain('GRBL が予期せず再起動しました')
  })

  it('利用者の切断は記録だけ、ポートが勝手に閉じたらエラーとして状況を書き出す', async () => {
    const first = setup()
    await first.handlers.connect('/dev/mock-grbl', 115200)
    await first.handlers.disconnect()
    expect(first.logSink.text()).toContain('[INFO] 切断')
    expect(first.logSink.text()).not.toContain('予期せず閉じられました')

    const second = setup()
    await second.handlers.connect('/dev/mock-grbl', 115200)
    await second.transport.close() // ケーブル抜け相当(handlers.disconnect を経由しない)
    expect(second.logSink.text()).toMatch(/\[ERROR\] シリアルポートが予期せず閉じられました/)
  })

  it('異常を書き出したら AppState に記録し、コンソールで案内する(連続しても案内は 1 回)', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    await flush()
    transport.queueResponse('error:20\r\n')
    transport.queueResponse('error:22\r\n')

    handlers.sendCommand('G5 X1')
    handlers.sendCommand('G5 X2')
    await flush()

    const { diagnostics, console: c } = state.getState()
    expect(diagnostics.incidentCount).toBe(2)
    expect(diagnostics.lastIncident?.summary).toMatch(/^error:22 /)
    expect(c.lines.filter((l) => l.text.includes('診断ログに記録しました'))).toHaveLength(1)
  })

  it('getDiagnosticLog はログの末尾を返す', async () => {
    const { handlers } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    const content = handlers.getDiagnosticLog()
    expect(content.path).toBeNull() // テストはメモリの出力先
    expect(content.text).toContain('接続: /dev/mock-grbl @ 115200')
  })

  it('シリアルポートのエラーは中身(メッセージ・スタック)と直前の通信を残し、異常として知らせる', async () => {
    const { handlers, transport, state, logSink } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    await flush()

    transport.emitError(new Error('EIO: i/o error'))
    transport.emitError(new Error('EIO: i/o error')) // 続けて出た分は間引く
    await flush()

    expect(logSink.text()).toMatch(/\[ERROR\] シリアルポートでエラーが発生しました\(\/dev\/mock-grbl\)\n {4}Error: EIO: i\/o error/)
    expect(logSink.text().match(/シリアルポートでエラーが発生しました/g)).toHaveLength(1)
    expect(state.getState().diagnostics.incidentCount).toBe(1)
  })

  it('設定ファイルの読み込み中に起きた異常も画面へ知らせる(起動直後でも取りこぼさない)', async () => {
    const logSink = createMemorySink()
    const diagnosticLog = new DiagnosticLog(logSink)
    let state!: GrblState
    createApp({
      createGateway: (s) => {
        state = s
        return { start: vi.fn(), stop: vi.fn() }
      },
      createTransport: () => new MockTransport(),
      revealFile: vi.fn(),
      settingsStore: {
        load: () => {
          diagnosticLog.error('設定ファイルが不正なため既定値を使います', undefined, { context: false })
          return createMemorySettingsStore().load()
        },
        save: vi.fn(),
      },
      diagnosticLog,
    })
    await flush()

    expect(state.getState().diagnostics.lastIncident?.summary).toBe('設定ファイルが不正なため既定値を使います')
  })

  it('画面側から報告されたエラーを書く', () => {
    const { handlers, logSink } = setup()
    handlers.reportClientError('pendant vue @ /pendant', 'TypeError: x is undefined', 'at Foo.vue:1')
    expect(logSink.text()).toContain('画面側のエラー(pendant vue @ /pendant): TypeError: x is undefined')
  })
})

describe('GRBL の設定値($$)', () => {
  const SETTINGS_RESPONSE = '$0=10\r\n$130=470.000\r\n$100=160.000\r\nok\r\n'

  it('refreshGrblSettings は $$ を送り、ok で番号順の一覧を確定する(応答行はコンソールに出さない)', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse(SETTINGS_RESPONSE)

    handlers.refreshGrblSettings()
    expect(state.getState().grblSettings.loading).toBe(true)
    await flush()

    expect(transport.writes).toContain('$$\n')
    const settings = state.getState().grblSettings
    expect(settings.loading).toBe(false)
    expect(settings.fetchedAt).not.toBeNull()
    expect(settings.entries.map((e) => [e.id, e.value, e.source])).toEqual([
      [0, '10', 'report'],
      [100, '160.000', 'report'],
      [130, '470.000', 'report'],
    ])
    const consoleTexts = state.getState().console.lines.map((l) => l.text)
    expect(consoleTexts).not.toContain('$130=470.000')
    expect(consoleTexts).toContain('GRBL の設定値を 3 項目読み込みました')
  })

  it('コンソールで打った $$ は応答行もコンソールに出し、一覧にも反映する', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse(SETTINGS_RESPONSE)

    handlers.sendCommand('$$')
    await flush()

    expect(state.getState().grblSettings.entries).toHaveLength(3)
    expect(state.getState().console.lines.map((l) => l.text)).toContain('$130=470.000')
  })

  it('コンソールの $N=値 は ok が返ったら一覧に反映し、error なら反映しない', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse(SETTINGS_RESPONSE)
    handlers.refreshGrblSettings()
    await flush()

    handlers.sendCommand('$130=480')
    await flush()
    expect(state.getState().grblSettings.entries.find((e) => e.id === 130)).toMatchObject({ value: '480', source: 'console' })

    transport.queueResponse('error:8\r\n')
    handlers.sendCommand('$131=999')
    await flush()
    expect(state.getState().grblSettings.entries.find((e) => e.id === 131)).toBeUndefined()
  })

  it('$$ が error で終わったら前の一覧を残してコードを記録する', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse(SETTINGS_RESPONSE)
    handlers.refreshGrblSettings()
    await flush()

    transport.queueResponse('error:8\r\n')
    handlers.refreshGrblSettings()
    await flush()

    const settings = state.getState().grblSettings
    expect(settings.lastErrorCode).toBe(8)
    expect(settings.loading).toBe(false)
    expect(settings.entries).toHaveLength(3)
  })

  it('接続後、最初の起動メッセージを受けたら 1 回だけ自動で読み込む', async () => {
    const { handlers, transport } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    transport.emit("Grbl 1.1h ['$' for help]\r\n")
    await flush()
    transport.emit("Grbl 1.1h ['$' for help]\r\n")
    await flush()

    expect(transport.writes.filter((w) => w === '$$\n')).toHaveLength(1)
  })

  it('ジョブ実行中は読み込まない', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    state.setJobProgress({ running: true })

    handlers.refreshGrblSettings()
    await flush()

    expect(transport.writes).not.toContain('$$\n')
  })

  it('切断で一覧を空に戻す', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse(SETTINGS_RESPONSE)
    handlers.refreshGrblSettings()
    await flush()

    await handlers.disconnect()

    expect(state.getState().grblSettings).toEqual({ entries: [], loading: false, fetchedAt: null, lastErrorCode: null })
  })

  it('取得中のソフトリセットで loading を外す', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse('$0=10\r\n') // ok が来ないまま

    handlers.refreshGrblSettings()
    await flush()
    handlers.softReset()
    await flush()

    expect(state.getState().grblSettings.loading).toBe(false)
  })

  it('取得中に GRBL が起動し直したら(ok が来ない)、打ち切って取り直す', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse('') // ブートローダ中に送った $$ は失われ、何も返らない

    handlers.refreshGrblSettings()
    await flush()
    expect(state.getState().grblSettings.loading).toBe(true)

    transport.queueResponse(SETTINGS_RESPONSE)
    transport.emit("Grbl 1.1h ['$' for help]\r\n")
    await flush()

    expect(transport.writes.filter((w) => w === '$$\n')).toHaveLength(2)
    const settings = state.getState().grblSettings
    expect(settings.loading).toBe(false)
    expect(settings.entries).toHaveLength(3)
  })

  it('コンソールの $N=値 にコメントが付いていても、送った値(コメントを除いたもの)を反映する', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)

    handlers.sendCommand('$130=480;new travel')
    await flush()

    expect(transport.writes).toContain('$130=480\n')
    expect(state.getState().grblSettings.entries.find((e) => e.id === 130)).toMatchObject({ value: '480' })
  })

  it('ソフトリセットで打ち切った後に遅れて届いた設定行は一覧に混ぜない', async () => {
    const { handlers, transport, state } = setup()
    await handlers.connect('/dev/mock-grbl', 115200)
    transport.queueResponse('')

    handlers.refreshGrblSettings()
    await flush()
    // 0x18 がキューを追い越し、出しかけの $$ 応答が welcome より先に届く
    transport.emit('$0=10\r\n$1=25\r\n')
    handlers.softReset()
    transport.emit('$2=0\r\n')
    await flush()

    expect(state.getState().grblSettings.entries).toEqual([])
    expect(state.getState().console.lines.map((l) => l.text)).not.toContain('$2=0')

    // welcome の後に届いた設定行は、従来どおり一覧へ反映する
    transport.emit('$3=1\r\n')
    expect(state.getState().grblSettings.entries.map((e) => e.id)).toEqual([3])
  })
})
