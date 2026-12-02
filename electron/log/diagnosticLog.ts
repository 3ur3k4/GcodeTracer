/**
 * 不具合の原因を後から追うための診断ログ(ファイル)を書き出すのみを担う。AppState は持たない(読むだけ)。
 *
 * 書き出すもの:
 * - 時系列: コンソールに出た全行(tx/rx/info/エラー)、接続・ジョブ・機械状態の遷移、例外(スタック付き)。
 * - 直前の通信: シリアルの送受信を直近 N 件だけリングバッファに持ち、エラー・アラーム・予期しない GRBL
 *   リセット・例外が起きた時点で、その時の機械状態と一緒にファイルへ書き出す(平常時の送受信は書かない)。
 *
 * 受信は parser.ts のイベントとして受け取る(ここで GRBL の生文字列を解釈しない)。
 * 書き込みは同期(appendFileSync)。クラッシュ直前の行を取りこぼさないため。量はエラー時のダンプ程度に収まる。
 */
import fs from 'node:fs'
import path from 'node:path'
import type { AppState } from '../../shared/ipcContract'
import type { GrblEvent } from '../grbl/parser'
import type { GrblState } from '../grbl/state'
import type { Transport } from '../serial/transport'

// ---------------------------------------------------------------------------
// 出力先
// ---------------------------------------------------------------------------

export interface LogSink {
  append(text: string): void
  /** 人に案内する保存先(ファイルなら絶対パス)。 */
  readonly location: string | null
  /** 末尾 maxBytes 分を返す(画面からのダウンロード用)。超えた分は古い側を行単位で切り捨てる。 */
  readTail(maxBytes: number): { text: string; truncated: boolean }
}

function tail(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return { text, truncated: false }
  const cut = buf.subarray(buf.length - maxBytes).toString('utf8')
  // 途中で切れた先頭の 1 行(と、マルチバイト文字の切れ端)は捨てる
  const nl = cut.indexOf('\n')
  return { text: nl >= 0 ? cut.slice(nl + 1) : cut, truncated: true }
}

export interface FileSinkOptions {
  /** 1 ファイルの上限(byte)。超えたら .1, .2 … へずらす。 */
  maxBytes?: number
  /** 残す世代数(現行ファイルを含む)。 */
  maxFiles?: number
}

/**
 * dir/gcode-tracer.log へ追記する。サイズ上限で世代をずらす(gcode-tracer.log.1 が 1 つ前)。
 * 書けない場合は onError で 1 度だけ通知し、以後は黙って捨てる(ログのためにアプリを止めない)。
 */
export function createFileSink(
  dir: string,
  options: FileSinkOptions = {},
  onError: (message: string) => void = () => {},
): LogSink {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024
  const maxFiles = Math.max(1, options.maxFiles ?? 5)
  const filePath = path.join(dir, 'gcode-tracer.log')
  let size: number | null = null
  let failed = false

  function rotate(): void {
    for (let i = maxFiles - 1; i >= 1; i--) {
      const from = i === 1 ? filePath : `${filePath}.${i - 1}`
      if (fs.existsSync(from)) fs.renameSync(from, `${filePath}.${i}`)
    }
    if (maxFiles === 1) fs.rmSync(filePath, { force: true })
    size = 0
  }

  return {
    location: filePath,
    readTail(maxBytes) {
      // ローテーション直後は異常の記録が 1 つ前の世代に入っている可能性があるため、.1 も連結する。
      const read = (p: string) => {
        try {
          return fs.readFileSync(p, 'utf8')
        } catch {
          return ''
        }
      }
      return tail(read(`${filePath}.1`) + read(filePath), maxBytes)
    },
    append(text) {
      if (failed) return
      try {
        if (size === null) {
          fs.mkdirSync(dir, { recursive: true })
          size = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0
        }
        const bytes = Buffer.byteLength(text)
        if (size > 0 && size + bytes > maxBytes) rotate()
        fs.appendFileSync(filePath, text, 'utf8')
        size += bytes
      } catch (err) {
        failed = true
        onError(`診断ログを書き込めません(${filePath}): ${String(err)}`)
      }
    },
  }
}

/** メモリに溜めるだけの出力先(テスト用)。 */
export function createMemorySink(): LogSink & { text(): string } {
  let buffer = ''
  return {
    location: null,
    readTail: (maxBytes) => tail(buffer, maxBytes),
    append(text) {
      buffer += text
    },
    text: () => buffer,
  }
}

// ---------------------------------------------------------------------------
// 診断ログ本体
// ---------------------------------------------------------------------------

type Level = 'INFO' | 'WARN' | 'ERROR'

interface TrafficEntry {
  t: number
  dir: 'tx' | 'rx'
  text: string
}

export interface DiagnosticLogOptions {
  /** 直前の通信として保持する件数。 */
  trafficCapacity?: number
  /** Renderer から報告されるエラーの受付上限(1 分あたり)。壊れたクライアントによる氾濫を防ぐ。 */
  clientErrorsPerMinute?: number
  now?: () => number
}

/** 表示用に制御文字を見える形へ置き換える(ログ 1 行が改行で割れないように)。 */
function visible(text: string): string {
  return text
    .replace(/\r?\n$/, '')
    .replace(/\x18/g, '<Ctrl-X>')
    .replace(/[\x00-\x1f\x7f]/g, (ch) => `<0x${ch.charCodeAt(0).toString(16).padStart(2, '0')}>`)
}

/** parser のイベントをログ用の 1 行に戻す(解釈はしない。parser が出した構造をそのまま文字列化する)。 */
function describeEvent(event: GrblEvent): string {
  switch (event.type) {
    case 'ok':
      return 'ok'
    case 'error':
      return `error:${event.code}`
    case 'alarm':
      return `ALARM:${event.code}`
    case 'status':
      return event.raw
    case 'feedback':
      return `[${event.message}]`
    case 'welcome':
    case 'setting':
    case 'unknown':
      return event.raw
  }
}

function formatTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  const offset = -d.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`
  if (typeof err === 'string') return err
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

function describeMachine(state: AppState): string {
  const { connection: c, grbl: g, job: j } = state
  const pos = (p: { x: number; y: number; z: number }) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`
  const lines = [
    `接続: ${c.connected ? `${c.port} @ ${c.baudRate}` : '未接続'}`,
    `機械状態: ${g.machineState}  MPos: ${pos(g.mpos)}  WPos: ${pos(g.wpos)}`,
  ]
  if (j.running || j.totalLines > 0) {
    lines.push(
      `ジョブ: ${j.fileName ?? '(不明)'}  完了 ${j.currentLine} / 送信 ${j.sentLine} / 全 ${j.totalLines} 行` +
        `${j.running ? (j.paused ? '(一時停止中)' : '(実行中)') : '(停止)'}`,
    )
  } else if (j.fileName) {
    lines.push(`ロード済み: ${j.fileName}(${j.loadedLines} 行)`)
  }
  return lines.join('\n')
}

export class DiagnosticLog {
  private readonly sink: LogSink
  private readonly capacity: number
  private readonly clientErrorsPerMinute: number
  private readonly now: () => number

  private traffic: TrafficEntry[] = []
  /** 最後にダンプした時点の、traffic 全体での通し番号。同じ通信を二重に書き出さないため。 */
  private trafficSeq = 0
  private dumpedSeq = 0
  private lastStatus: { t: number; raw: string; machineState: string } | null = null
  /** 次に届く welcome は想定内(ポートを開いた直後・ソフトリセット直後)。 */
  private expectWelcome = false

  private incidentListeners = new Set<(summary: string) => void>()
  private repeated = new Map<string, { loggedAt: number; suppressed: number }>()
  private latest: AppState | null = null
  private lastConsoleId = 0
  private clientErrorWindow: number[] = []
  private clientErrorsSuppressed = 0

  constructor(sink: LogSink, options: DiagnosticLogOptions = {}) {
    this.sink = sink
    this.capacity = options.trafficCapacity ?? 200
    this.clientErrorsPerMinute = options.clientErrorsPerMinute ?? 20
    this.now = options.now ?? Date.now
  }

  get location(): string | null {
    return this.sink.location
  }

  /**
   * 異常の詳細(状況・直前の通信)を書き出すたびに呼ばれる。summary は原因の 1 行要約。
   * 状態の購読(attach)の最中にも呼ばれうるため、受け手は state への書き込みを同期で行わないこと。
   */
  onIncident(listener: (summary: string) => void): () => void {
    this.incidentListeners.add(listener)
    return () => this.incidentListeners.delete(listener)
  }

  /** 画面からのダウンロード用に、ログの末尾を返す。 */
  readTail(maxBytes = 2 * 1024 * 1024): { path: string | null; text: string; truncated: boolean } {
    return { path: this.sink.location, ...this.sink.readTail(maxBytes) }
  }

  // --- 時系列 -------------------------------------------------------------

  info(message: string): void {
    this.write('INFO', message)
  }

  warn(message: string): void {
    this.write('WARN', message)
  }

  /**
   * 例外・異常。スタックを書き、画面へ異常として知らせる(onIncident)。
   * context: その時点の機械状態・直前の通信も書き出すか(既定 true)。設定ファイルの失敗など、
   * シリアルの通信と関係しない異常では false にする(無関係な通信でログを埋めない)。
   */
  error(message: string, err?: unknown, options: { context?: boolean } = {}): void {
    this.write('ERROR', err === undefined ? message : `${message}\n${describeError(err)}`)
    if (options.context ?? true) this.dumpContext(message)
    else this.notifyIncident(message)
  }

  /**
   * 同じ原因で繰り返し起きうるエラー(OSC の送信先不正・不正なアクセスの連続など)。key ごとに
   * windowMs に 1 回だけ記録・通知し、その間の発生は数えるだけにする。次に記録するときに省略した回数を添える。
   * level 'warn' は記録だけで、画面へ異常として知らせない。
   */
  repeatedError(
    key: string,
    message: string,
    err?: unknown,
    options: { level?: 'error' | 'warn'; windowMs?: number; context?: boolean } = {},
  ): void {
    const t = this.now()
    const windowMs = options.windowMs ?? 60_000
    const entry = this.repeated.get(key)
    if (entry && t - entry.loggedAt < windowMs) {
      entry.suppressed += 1
      return
    }
    const note = entry && entry.suppressed > 0 ? `(前回の記録以降、同じ種類のエラーを ${entry.suppressed} 回省略)` : ''
    this.repeated.set(key, { loggedAt: t, suppressed: 0 })
    const text = `${message}${note}`
    if ((options.level ?? 'error') === 'warn') {
      this.write('WARN', err === undefined ? text : `${text}\n${describeError(err)}`)
    } else {
      this.error(text, err, { context: options.context ?? false })
    }
  }

  /**
   * Renderer(ブラウザ/Electron の画面)で起きた例外。壊れたクライアントが同じ例外を高頻度で投げても
   * ログが埋まらないよう、1 分あたりの件数を制限する。
   */
  clientError(source: string, message: string, stack?: string, level: 'error' | 'warn' = 'error'): void {
    const t = this.now()
    this.clientErrorWindow = this.clientErrorWindow.filter((s) => t - s < 60_000)
    if (this.clientErrorWindow.length >= this.clientErrorsPerMinute) {
      this.clientErrorsSuppressed += 1
      return
    }
    this.clientErrorWindow.push(t)
    const suppressed = this.clientErrorsSuppressed
    this.clientErrorsSuppressed = 0
    const note = suppressed > 0 ? `\n(この前に上限超過で ${suppressed} 件を省略)` : ''
    const label = level === 'error' ? '画面側のエラー' : '画面側の警告'
    this.write(level === 'error' ? 'ERROR' : 'WARN', `${label}(${source}): ${message}${stack ? `\n${stack}` : ''}${note}`)
    // 画面側の例外も異常として知らせる。直前の通信も添える(操作の直後に画面が壊れた等の手掛かりになる)。
    if (level === 'error') this.dumpContext(`${label}: ${message}`)
  }

  // --- 直前の通信 -----------------------------------------------------------

  /** シリアルへ書いた生データ。ステータスポーリングの '?' は量が多く情報も無いので記録しない。 */
  recordTx(data: string): void {
    if (data === '?') return
    if (data === '\x18') this.expectWelcome = true
    this.pushTraffic('tx', visible(data))
  }

  /** parser が出したイベント。ステータス報告は機械状態が変わったときだけ残す。 */
  recordRx(event: GrblEvent): void {
    if (event.type === 'status') {
      const changed = this.lastStatus?.machineState !== event.machineState
      this.lastStatus = { t: this.now(), raw: event.raw, machineState: event.machineState }
      if (changed) this.pushTraffic('rx', event.raw)
      return
    }
    this.pushTraffic('rx', describeEvent(event))
    if (event.type === 'welcome') {
      if (this.expectWelcome) {
        this.expectWelcome = false
        this.info(`GRBL 起動メッセージ: ${event.raw}`)
      } else {
        // ソフトリセットを送っていないのに起動メッセージが来た = GRBL 自身が再起動した
        // (電源の瞬断・ノイズ・USB の再列挙・ウォッチドッグ等)。原因追跡で最も重要な手掛かりの 1 つ。
        this.write('WARN', `GRBL が予期せず再起動しました(ソフトリセット未送信で起動メッセージを受信): ${event.raw}`)
        this.dumpContext('GRBL が予期せず再起動しました')
      }
    }
  }

  /** ポートを開いた直後(Arduino は DTR でリセットされ起動メッセージを出す)に呼ぶ。 */
  expectStartupMessage(): void {
    this.expectWelcome = true
  }

  /** 書き込みを記録する Transport を返す(他の振る舞いはそのまま委譲する)。 */
  tapTransport(transport: Transport): Transport {
    return {
      list: () => transport.list(),
      open: (p, baud) => transport.open(p, baud),
      close: () => transport.close(),
      isOpen: () => transport.isOpen(),
      onData: (listener) => transport.onData(listener),
      onClose: (listener) => transport.onClose(listener),
      onError: (listener) => transport.onError(listener),
      write: (data) => {
        this.recordTx(data)
        transport.write(data)
      },
    }
  }

  // --- 状態の購読 -----------------------------------------------------------

  /**
   * state.ts の変化を購読し、コンソールの新しい行と、接続・ジョブ・機械状態の遷移を時系列に書く。
   * コンソールのエラー行(GRBL の error/ALARM・ジョブ行のエラー・送信拒否など)では直前の通信も書き出す。
   */
  attach(state: GrblState): () => void {
    this.latest = state.getState()
    this.lastConsoleId = this.latest.console.lines.at(-1)?.id ?? 0
    return state.onChange((next) => this.handleChange(next))
  }

  private handleChange(next: AppState): void {
    const prev = this.latest
    this.latest = next
    if (!prev) return

    if (prev.connection.connected !== next.connection.connected) {
      this.info(next.connection.connected ? `接続: ${next.connection.port} @ ${next.connection.baudRate}` : '切断')
    }
    if (prev.grbl.machineState !== next.grbl.machineState) {
      this.info(`機械状態: ${prev.grbl.machineState} → ${next.grbl.machineState}`)
    }
    const pj = prev.job
    const nj = next.job
    if (!pj.running && nj.running) {
      this.info(`ジョブ開始: ${nj.fileName ?? '(不明)'}  ${nj.currentLine + 1} 行目から / 全 ${nj.totalLines} 行`)
    } else if (pj.running && !nj.running) {
      // 停止の理由(完走・キャンセル・エラー)は直前のコンソール行に出ている。
      this.info(`ジョブ終了: 完了 ${pj.currentLine} / 全 ${pj.totalLines} 行の時点`)
    } else if (nj.running && pj.paused !== nj.paused) {
      this.info(nj.paused ? `ジョブ一時停止: 完了 ${nj.currentLine} 行` : 'ジョブ再開')
    }
    if (prev.job.fileName !== next.job.fileName) {
      this.info(next.job.fileName ? `ファイル読み込み: ${next.job.fileName}(${next.job.loadedLines} 行)` : 'ファイル破棄')
    }

    let firstError: string | null = null
    for (const line of next.console.lines) {
      if (line.id <= this.lastConsoleId) continue
      this.lastConsoleId = line.id
      const tag = line.isError ? 'エラー' : line.direction
      this.write(line.isError ? 'ERROR' : 'INFO', `[console ${tag}] ${visible(line.text)}`, line.timestamp)
      if (line.isError && firstError === null) firstError = line.text
    }
    if (firstError !== null) this.dumpContext(firstError)
  }

  // --- 内部 -----------------------------------------------------------------

  private pushTraffic(dir: TrafficEntry['dir'], text: string): void {
    this.traffic.push({ t: this.now(), dir, text })
    this.trafficSeq += 1
    if (this.traffic.length > this.capacity) this.traffic.shift()
  }

  /** その時点の機械状態と、前回のダンプ以降の通信を書き出す。 */
  private dumpContext(reason: string): void {
    const unseen = this.trafficSeq - this.dumpedSeq
    const fresh = Math.min(unseen, this.traffic.length)
    const entries = this.traffic.slice(this.traffic.length - fresh)
    this.dumpedSeq = this.trafficSeq

    const out: string[] = ['---- 状況 ----']
    if (this.latest) out.push(describeMachine(this.latest))
    if (this.lastStatus) out.push(`最後のステータス報告(${formatTime(this.lastStatus.t)}): ${this.lastStatus.raw}`)
    if (entries.length === 0) {
      out.push('直前の通信: (前回の出力以降なし)')
    } else {
      out.push(`直前の通信(古い順・${entries.length} 件。ポーリングの ? と状態の変わらないステータス報告は省略):`)
      if (unseen > fresh) out.push(`  (それより前の ${unseen - fresh} 件は保持上限 ${this.capacity} 件を超えたため残っていません)`)
      for (const e of entries) out.push(`  ${formatTime(e.t)} ${e.dir === 'tx' ? '>' : '<'} ${e.text}`)
    }
    out.push('--------------')
    this.sink.append(out.join('\n') + '\n')
    this.notifyIncident(reason)
  }

  private notifyIncident(reason: string): void {
    for (const listener of this.incidentListeners) listener(reason)
  }

  private write(level: Level, message: string, at: number = this.now()): void {
    const [first, ...rest] = message.split('\n')
    const body = rest.length > 0 ? `${first}\n${rest.map((l) => `    ${l}`).join('\n')}` : first
    this.sink.append(`${formatTime(at)} [${level}] ${body}\n`)
  }
}

/**
 * プロセス全体の未捕捉例外を診断ログへ書く。
 * - uncaughtExceptionMonitor は既定の挙動(異常終了・Electron のダイアログ)を変えずに観測だけする。
 *   unhandledRejection も Node の既定では uncaughtException に昇格するため、ここで捕まえられる。
 * - observeUnhandledRejection: Electron の Main は未処理の reject で落ちない(警告のみ)ので、別途聞く。
 *   素の Node で listener を足すと既定の異常終了が抑止されてしまうため、Node 版では false にする。
 */
export function installProcessErrorLogging(log: DiagnosticLog, options: { observeUnhandledRejection: boolean }): void {
  process.on('uncaughtExceptionMonitor', (err, origin) => {
    log.error(`未捕捉の例外(${origin})。プロセスは終了します`, err)
  })
  if (options.observeUnhandledRejection) {
    process.on('unhandledRejection', (reason) => {
      log.error('未処理の Promise reject', reason)
    })
  }
}

/**
 * ハンドラ群の各メソッドを包み、投げられた例外をスタック付きで診断ログへ書く。例外はそのまま投げ直す
 * (コンソールへの通知など、呼び出し側=Gateway の既存の扱いは変えない)。
 */
export function withErrorLogging<T extends object>(handlers: T, log: DiagnosticLog): T {
  const wrapped: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(handlers)) {
    if (typeof value !== 'function') {
      wrapped[name] = value
      continue
    }
    const fn = value as (...args: unknown[]) => unknown
    wrapped[name] = (...args: unknown[]) => {
      const fail = (err: unknown): never => {
        log.error(`操作 ${name} の処理中に例外が発生しました`, err)
        throw err
      }
      try {
        const result = fn.apply(handlers, args)
        return result instanceof Promise ? result.catch(fail) : result
      } catch (err) {
        return fail(err)
      }
    }
  }
  return wrapped as T
}
