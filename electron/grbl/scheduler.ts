/**
 * Character-Counting方式のコマンドキュー + リアルタイムコマンドの優先送信を担う。
 * シリアルポートへの書き込みは必ずこのモジュールを経由すること(Jog/コンソール/ジョブ実行の例外なし)。
 *
 * - 通常コマンド: GRBLのRXバッファ(既定127byte)を超えないようキューイングし、ok/error受信で
 *   先頭から解放する(FIFO、GRBLは受信順に処理するため)。
 * - リアルタイムコマンド(?, ~, !, 0x18): キューを一切経由せず即座に送信する。
 * - ステータスポーリングはACKベース(前回の'?'応答を受け取った後に次を送る)。応答が来ない場合に
 *   備えて間隔を補正したリトライを行い、固定setIntervalのfire-and-forgetにはしない。
 */
import type { Transport } from '../serial/transport'
import { sanitizeGcodeLine } from './sanitize'

export const REALTIME_STATUS_QUERY = '?'
export const REALTIME_CYCLE_START_RESUME = '~'
export const REALTIME_FEED_HOLD = '!'
export const REALTIME_SOFT_RESET = '\x18'

export interface SchedulerOptions {
  /** GRBL既定のRXバッファサイズ(byte)。テスト時は小さい値を注入できる */
  rxBufferSize?: number
  /** ステータスポーリングの基本間隔(ms) */
  pollIntervalMs?: number
  /** RXバッファに収まらず送信せずに破棄した行の通知(表示用) */
  onOversizeRejected?: (command: string) => void
}

/**
 * RXバッファに収まらない行へ返す擬似エラーコード。GRBL 自身が長すぎる行に返す
 * error:11(1行あたりの最大文字数超過)と同じ扱いにする。
 */
export const OVERSIZE_ERROR_CODE = 11

export type AckResult = { ok: true } | { ok: false; code: number }

interface QueuedCommand {
  command: string
  byteLength: number
  onComplete?: (result: AckResult) => void
  onSend?: () => void
}

export class GrblScheduler {
  private readonly transport: Transport
  private readonly rxBufferSize: number
  private pollIntervalMs: number
  private readonly onOversizeRejected?: (command: string) => void

  private queue: QueuedCommand[] = []
  private inFlight: QueuedCommand[] = []
  private bufferUsed = 0

  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private pollEnabled = false

  constructor(transport: Transport, options: SchedulerOptions = {}) {
    this.transport = transport
    this.rxBufferSize = options.rxBufferSize ?? 127
    this.pollIntervalMs = options.pollIntervalMs ?? 250
    this.onOversizeRejected = options.onOversizeRejected
  }

  /**
   * 通常コマンド(改行なしでよい)をキューに積む。
   * onCompleteは「このコマンド自身」のok/error受信時にのみ呼ばれる(FIFO順で対応付けるため、
   * コンソール送信とジョブ送信が同じキューを共有しても互いの進捗を誤って進めない)。
   * 送信前にコメントと非ASCIIを取り除く(sanitize.ts)。結果は ASCII のみのため、文字数=バイト数として
   * RXバッファを数えられる。コメントだけの行も空行として送り、GRBL の ok で対応付けを保つ。
   */
  enqueue(line: string, onComplete?: (result: AckResult) => void, onSend?: () => void): void {
    const command = `${sanitizeGcodeLine(line)}\n`
    this.queue.push({ command, byteLength: command.length, onComplete, onSend })
    this.pump()
  }

  /** 未送信分をキューから破棄する(jobRunnerのcancel用)。送信済みでok待ち中のものは残る */
  clearQueue(): number {
    const cleared = this.queue.length
    this.queue = []
    return cleared
  }

  get pendingCount(): number {
    return this.queue.length + this.inFlight.length
  }

  get bufferUsage(): number {
    return this.bufferUsed
  }

  /**
   * 'ok'または'error:N'を受信したら呼ぶ。先頭の未確定コマンドを解放し、次を送信する。
   * 対応する送信済みコマンドがあれば true を返す。false はソフトリセット後などに遅れて届いた
   * 応答で、どの送信にも対応付けられない(表示の扱いは呼び出し側が決める)。
   */
  onAck(result: AckResult): boolean {
    const done = this.inFlight.shift()
    if (done) {
      this.bufferUsed -= done.byteLength
      done.onComplete?.(result)
    }
    this.pump()
    return done !== undefined
  }

  private pump(): void {
    while (this.queue.length > 0) {
      const head = this.queue[0]
      if (head.byteLength > this.rxBufferSize) {
        // バッファが空になっても収まらない行は、待ち続けるとキュー全体が永久に止まる。
        // 送らずに error として完了させる。先行コマンドの ACK より先に完了させると FIFO の
        // 対応付けが崩れるため、送信済みの行がすべて ACK されるまで待ってから破棄する。
        if (this.inFlight.length > 0) break
        this.queue.shift()
        this.onOversizeRejected?.(head.command.trimEnd())
        head.onComplete?.({ ok: false, code: OVERSIZE_ERROR_CODE })
        continue
      }
      if (this.bufferUsed + head.byteLength > this.rxBufferSize) break
      const next = this.queue.shift()
      if (!next) break
      this.bufferUsed += next.byteLength
      this.inFlight.push(next)
      this.transport.write(next.command)
      next.onSend?.()
    }
  }

  /**
   * ユーザーが明示的に要求した状態報告('?')。キューを経由せず即時送信する。
   * ポーリングのタイマーには触れない(応答は notifyStatusReceived で通常どおり受け取られる)。
   */
  requestStatusReport(): void {
    this.transport.write(REALTIME_STATUS_QUERY)
  }

  cycleStartResume(): void {
    this.transport.write(REALTIME_CYCLE_START_RESUME)
  }

  feedHold(): void {
    this.transport.write(REALTIME_FEED_HOLD)
  }

  /** ソフトリセット送信。GRBL側のRXバッファも破棄されるため、こちら側のキュー状態もリセットする */
  softReset(): void {
    this.queue = []
    this.inFlight = []
    this.bufferUsed = 0
    this.transport.write(REALTIME_SOFT_RESET)
  }

  // --- ACKベースのステータスポーリング ---

  startPolling(): void {
    if (this.pollEnabled) return
    this.pollEnabled = true
    this.sendPollNow()
  }

  stopPolling(): void {
    this.pollEnabled = false
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
  }

  setPollInterval(ms: number): void {
    this.pollIntervalMs = ms
  }

  /** ステータス報告('<...>')を受信したら呼ぶ。受信を確認してから次回分をスケジュールする */
  notifyStatusReceived(): void {
    if (!this.pollEnabled) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => this.sendPollNow(), this.pollIntervalMs)
  }

  private sendPollNow(): void {
    if (!this.pollEnabled) return
    this.transport.write(REALTIME_STATUS_QUERY)
    // 応答が来ないまま取りこぼした場合に備え、間隔を2倍に補正してリトライする
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => this.sendPollNow(), this.pollIntervalMs * 2)
  }
}
