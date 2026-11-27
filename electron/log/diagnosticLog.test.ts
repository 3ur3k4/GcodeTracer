import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DiagnosticLog, createFileSink, createMemorySink, withErrorLogging } from './diagnosticLog'
import { GrblState } from '../grbl/state'

function setup(options: ConstructorParameters<typeof DiagnosticLog>[1] = {}) {
  const sink = createMemorySink()
  const log = new DiagnosticLog(sink, options)
  const state = new GrblState()
  log.attach(state)
  return { sink, log, state }
}

describe('DiagnosticLog: 直前の通信', () => {
  it('平常時の送受信は書かず、エラー行が出た時点で状況と直前の通信を書き出す', () => {
    const { sink, log, state } = setup()
    log.recordTx('G0 X1\n')
    log.recordRx({ type: 'ok' })
    expect(sink.text()).not.toContain('G0 X1')

    log.recordTx('G5 X1\n')
    log.recordRx({ type: 'error', code: 20 })
    state.appendAckError('', 20)

    const text = sink.text()
    expect(text).toMatch(/\[ERROR\] \[console エラー\] error:20 /)
    expect(text).toContain('---- 状況 ----')
    expect(text).toContain('機械状態: Unknown')
    expect(text).toMatch(/> G0 X1\n.*< ok\n.*> G5 X1\n.*< error:20/s)
  })

  it('ポーリングの ? と、状態の変わらないステータス報告は記録しない', () => {
    const { sink, log } = setup()
    const status = (raw: string, machineState: 'Idle' | 'Run') => ({ type: 'status' as const, machineState, raw })
    log.recordTx('?')
    log.recordRx(status('<Idle|MPos:0,0,0>', 'Idle'))
    log.recordRx(status('<Idle|MPos:1,0,0>', 'Idle'))
    log.recordRx(status('<Run|MPos:2,0,0>', 'Run'))
    log.error('テスト')

    const text = sink.text()
    expect(text).not.toMatch(/> \?/)
    expect(text).toContain('< <Idle|MPos:0,0,0>')
    expect(text).not.toContain('< <Idle|MPos:1,0,0>')
    expect(text).toContain('< <Run|MPos:2,0,0>')
    expect(text).toContain('最後のステータス報告')
  })

  it('同じ通信を二重に書き出さず、保持上限を超えた分は消えたことを明記する', () => {
    const { sink, log } = setup({ trafficCapacity: 3 })
    for (let i = 0; i < 5; i++) log.recordTx(`G0 X${i}\n`)
    log.error('1回目')
    log.error('2回目')

    const text = sink.text()
    expect(text.match(/> G0 X4/g)).toHaveLength(1)
    expect(text).not.toContain('> G0 X1')
    expect(text).toContain('それより前の 2 件は保持上限 3 件を超えたため残っていません')
    expect(text).toContain('(前回の出力以降なし)')
  })

  it('制御文字は見える形で書く(ログの行が割れない)', () => {
    const { sink, log } = setup()
    log.recordTx('\x18')
    log.error('x')
    expect(sink.text()).toContain('> <Ctrl-X>')
  })
})

describe('DiagnosticLog: GRBL の再起動', () => {
  it('ソフトリセットを送っていないのに起動メッセージが来たら警告して状況を書き出す', () => {
    const { sink, log } = setup()
    log.recordTx('G1 X10\n')
    log.recordRx({ type: 'welcome', raw: "Grbl 1.1h ['$' for help]" })

    const text = sink.text()
    expect(text).toMatch(/\[WARN\] GRBL が予期せず再起動しました/)
    expect(text).toContain('> G1 X10')
  })

  it('ソフトリセット直後・接続直後の起動メッセージは想定内として扱う', () => {
    const { sink, log } = setup()
    log.expectStartupMessage()
    log.recordRx({ type: 'welcome', raw: 'Grbl 1.1h' })
    log.recordTx('\x18')
    log.recordRx({ type: 'welcome', raw: 'Grbl 1.1h' })

    expect(sink.text()).not.toContain('WARN')
    expect(sink.text()).not.toContain('---- 状況 ----')
  })
})

describe('DiagnosticLog: 時系列', () => {
  it('接続・機械状態・ジョブの遷移を書く', () => {
    const { sink, state } = setup()
    state.setConnection({ connected: true, port: '/dev/ttyACM0', baudRate: 115200 })
    state.applyGrblEvent({ type: 'alarm', code: 1 })
    state.setJobProgress({ fileName: 'a.gcode', loadedLines: 10 })
    state.setJobProgress({ running: true, currentLine: 0, totalLines: 10 })
    state.setJobProgress({ currentLine: 4 })
    state.setJobProgress({ running: false })

    const text = sink.text()
    expect(text).toContain('接続: /dev/ttyACM0 @ 115200')
    expect(text).toContain('機械状態: Unknown → Alarm')
    expect(text).toContain('ファイル読み込み: a.gcode(10 行)')
    expect(text).toContain('ジョブ開始: a.gcode  1 行目から / 全 10 行')
    expect(text).toContain('ジョブ終了: 完了 4 / 全 10 行の時点')
    expect(text).toMatch(/\[console エラー\] ALARM:1/)
  })

  it('例外はスタック付きで書く', () => {
    const { sink, log } = setup()
    log.error('失敗', new Error('boom'))
    expect(sink.text()).toMatch(/\[ERROR\] 失敗\n {4}Error: boom\n\s+at /)
  })

  it('画面側のエラーは 1 分あたりの上限を超えたら省略し、省略した件数を次の記録に残す', () => {
    let now = 0
    const { sink, log } = setup({ clientErrorsPerMinute: 2, now: () => now })
    log.clientError('main', 'e1')
    log.clientError('main', 'e2')
    log.clientError('main', 'e3')
    log.clientError('main', 'e4')
    now = 61_000
    log.clientError('main', 'e5')

    const text = sink.text()
    expect(text).toContain('e1')
    expect(text).toContain('e2')
    expect(text).not.toContain('e3')
    expect(text).toContain('e5')
    expect(text).toContain('この前に上限超過で 2 件を省略')
  })
})

describe('DiagnosticLog: 異常の通知と末尾の取得', () => {
  it('詳細を書き出すたびに、原因の要約を添えて通知する', () => {
    const { log, state } = setup()
    const incidents: string[] = []
    log.onIncident((s) => incidents.push(s))

    state.appendAckError('行3: G1 X1', 20)
    log.recordRx({ type: 'welcome', raw: 'Grbl 1.1h' })
    log.error('ポートが閉じました', new Error('x'))
    log.info('ただの記録')

    expect(incidents).toHaveLength(3)
    expect(incidents[0]).toMatch(/^行3: G1 X1 → error:20 /)
    expect(incidents[1]).toBe('GRBL が予期せず再起動しました')
    expect(incidents[2]).toBe('ポートが閉じました')
  })

  it('readTail は上限を超えた古い側を行単位で切り捨てる', () => {
    const { log } = setup()
    for (let i = 0; i < 50; i++) log.info(`記録 ${i}`)
    const all = log.readTail(1_000_000)
    expect(all.truncated).toBe(false)

    const part = log.readTail(200)
    expect(part.truncated).toBe(true)
    expect(Buffer.byteLength(part.text)).toBeLessThanOrEqual(200)
    expect(part.text).toMatch(/^\d{4}-/) // 途中で切れた行から始まらない
    expect(part.text).toContain('記録 49')
  })
})

describe('DiagnosticLog: 本体側のエラー', () => {
  it('context: false の error は直前の通信を書かずに異常として知らせる', () => {
    const { sink, log } = setup()
    const incidents: string[] = []
    log.onIncident((s) => incidents.push(s))
    log.recordTx('G0 X1\n')

    log.error('設定の保存に失敗しました', undefined, { context: false })

    expect(sink.text()).toContain('[ERROR] 設定の保存に失敗しました')
    expect(sink.text()).not.toContain('---- 状況 ----')
    expect(incidents).toEqual(['設定の保存に失敗しました'])
  })

  it('repeatedError は窓の間 1 回だけ記録・通知し、次の記録で省略した回数を添える', () => {
    let now = 0
    const { sink, log } = setup({ now: () => now })
    const incidents: string[] = []
    log.onIncident((s) => incidents.push(s))

    for (let i = 0; i < 5; i++) log.repeatedError('osc', 'OSC の送信でエラー', new Error('EINVAL'))
    now = 60_000
    log.repeatedError('osc', 'OSC の送信でエラー', new Error('EINVAL'))

    expect(sink.text().match(/OSC の送信でエラー/g)).toHaveLength(2)
    expect(sink.text()).toContain('同じ種類のエラーを 4 回省略')
    expect(incidents).toHaveLength(2)
  })

  it('repeatedError の warn は記録だけで、異常として知らせない', () => {
    const { sink, log } = setup()
    const incidents: string[] = []
    log.onIncident((s) => incidents.push(s))
    log.repeatedError('ws', '拒否しました', undefined, { level: 'warn' })
    expect(sink.text()).toContain('[WARN] 拒否しました')
    expect(incidents).toEqual([])
  })

  it('画面側の error は異常として知らせ、warn は記録だけにする', () => {
    const { sink, log } = setup()
    const incidents: string[] = []
    log.onIncident((s) => incidents.push(s))

    log.clientError('main vue', 'TypeError: x')
    log.clientError('gcodeFileStore', 'timeout', undefined, 'warn')

    expect(incidents).toEqual(['画面側のエラー: TypeError: x'])
    expect(sink.text()).toContain('[WARN] 画面側の警告(gcodeFileStore): timeout')
  })
})

describe('withErrorLogging', () => {
  it('同期・非同期どちらの例外もスタック付きで記録し、そのまま投げ直す', async () => {
    const { sink, log } = setup()
    const handlers = withErrorLogging(
      {
        sync(): void {
          throw new Error('sync-fail')
        },
        async later(): Promise<void> {
          throw new Error('async-fail')
        },
        fine: (n: number) => n + 1,
      },
      log,
    )

    expect(() => handlers.sync()).toThrow('sync-fail')
    await expect(handlers.later()).rejects.toThrow('async-fail')
    expect(handlers.fine(1)).toBe(2)
    expect(sink.text()).toContain('操作 sync の処理中に例外が発生しました')
    expect(sink.text()).toContain('Error: async-fail')
  })
})

describe('createFileSink', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })

  it('ディレクトリを作って追記し、上限を超えたら世代をずらす', () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-log-')), 'nested')
    dirs.push(path.dirname(dir))
    const sink = createFileSink(dir, { maxBytes: 10, maxFiles: 3 })
    sink.append('aaaaaaaa\n') // 9 byte
    sink.append('bbbbbbbb\n') // 超えるので .1 へずらしてから書く
    sink.append('cccccccc\n')
    sink.append('dddddddd\n') // 最古(a)は世代数の上限で消える

    const file = path.join(dir, 'gcode-tracer.log')
    expect(sink.location).toBe(file)
    expect(fs.readFileSync(file, 'utf8')).toBe('dddddddd\n')
    expect(fs.readFileSync(`${file}.1`, 'utf8')).toBe('cccccccc\n')
    expect(fs.readFileSync(`${file}.2`, 'utf8')).toBe('bbbbbbbb\n')
    expect(fs.existsSync(`${file}.3`)).toBe(false)
  })

  it('readTail は 1 つ前の世代も連結して返す(ローテーション直後の異常を取りこぼさない)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-log-'))
    dirs.push(dir)
    const sink = createFileSink(dir, { maxBytes: 10, maxFiles: 3 })
    sink.append('old-line\n')
    sink.append('new-line\n')

    expect(sink.readTail(1000)).toEqual({ text: 'old-line\nnew-line\n', truncated: false })
  })

  it('書けない場所でも例外を投げず、1 度だけ通知する', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-log-'))
    dirs.push(base)
    const blocker = path.join(base, 'file')
    fs.writeFileSync(blocker, '')
    const errors: string[] = []
    const sink = createFileSink(path.join(blocker, 'logs'), {}, (m) => errors.push(m))

    expect(() => sink.append('x\n')).not.toThrow()
    sink.append('y\n')
    expect(errors).toHaveLength(1)
  })
})
