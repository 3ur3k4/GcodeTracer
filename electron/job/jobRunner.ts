/**
 * Gコードファイルの行送り・一時停止/再開/キャンセル・進捗追跡を担う。
 * 送信は必ずgrbl/scheduler.ts経由(enqueue)で行い、シリアルポートへ直接書き込まない。
 *
 * 進捗(currentLine)は「ok/errorが返り完了した行数」であり、「送信した行数」ではない
 * (送信済みでも応答待ちの行はまだ完了とみなさない)。
 */
import type { GrblScheduler, AckResult } from '../grbl/scheduler'
import type { GrblState } from '../grbl/state'

export class JobRunner {
  private readonly scheduler: GrblScheduler
  private readonly state: GrblState
  // エラーなく最終行まで完了したときだけ呼ばれる(cancel・エラー停止では呼ばない)。
  private readonly onComplete: () => void
  // error 応答で止まったときだけ呼ばれる(cancel では呼ばない)。完了と異常停止を外から区別するため。
  private readonly onHalt: () => void

  // ロード済みジョブ(job/loadedJob.ts)から借りた参照。ここでは読み取りのみ行う。
  private lines: readonly string[] = []
  private sentCount = 0
  private transmittedCount = 0
  private completedCount = 0
  private running = false
  private paused = false

  constructor(
    scheduler: GrblScheduler,
    state: GrblState,
    onComplete: () => void = () => {},
    onHalt: () => void = () => {},
  ) {
    this.scheduler = scheduler
    this.state = state
    this.onComplete = onComplete
    this.onHalt = onHalt
  }

  isRunning(): boolean {
    return this.running
  }

  start(lines: readonly string[], startLine = 0): void {
    this.lines = lines
    this.sentCount = startLine
    this.transmittedCount = startLine
    this.completedCount = startLine
    this.running = true
    this.paused = false
    this.state.setJobProgress({ running: true, paused: false, currentLine: startLine, sentLine: startLine, totalLines: lines.length })
    this.pump()
  }

  pause(): void {
    if (!this.running || this.paused) return
    this.paused = true
    // scheduler内でまだ送信されていない行をキューから引き戻す(送信済み・ok待ち中の行は継続させる)
    const cleared = this.scheduler.clearQueue()
    this.sentCount -= cleared
    this.state.setJobProgress({ paused: true })
  }

  resume(): void {
    if (!this.running || !this.paused) return
    this.paused = false
    this.state.setJobProgress({ paused: false })
    this.pump()
  }

  cancel(): void {
    if (!this.running) return
    this.scheduler.clearQueue()
    this.running = false
    this.paused = false
    this.lines = []
    this.sentCount = 0
    this.transmittedCount = 0
    this.completedCount = 0
    this.state.setJobProgress({ running: false, paused: false, currentLine: 0, sentLine: 0, totalLines: 0 })
  }

  private pump(): void {
    if (!this.running || this.paused) return
    while (this.sentCount < this.lines.length) {
      const line = this.lines[this.sentCount]
      this.sentCount += 1
      const transmitIndex = this.sentCount
      this.scheduler.enqueue(
        line,
        (result) => this.onLineComplete(result),
        () => {
          this.transmittedCount = transmitIndex
          this.state.setJobProgress({ sentLine: this.transmittedCount })
        },
      )
    }
  }

  private onLineComplete(result: AckResult): void {
    if (!this.running) return
    this.completedCount += 1
    this.state.setJobProgress({ currentLine: this.completedCount })

    if (!result.ok) {
      // ジョブ行の ok はコンソールに出さないが、error はどの行で起きたかを付けて出す。
      // FIFO で完了するため、completedCount(1始まり)がこの応答に対応する行番号になる。
      const lineNo = this.completedCount
      this.state.appendAckError(`行${lineNo}: ${this.lines[lineNo - 1]?.trim() ?? ''}`, result.code)
      // エラー発生時はジョブを停止する。scheduler内で未送信のまま残っている行(同期的にenqueue済みだが
      // バッファ待ちのもの)も、ここで明示的に破棄しないと送信され続けてしまうため必ずclearQueueする。
      this.scheduler.clearQueue()
      this.running = false
      this.state.setJobProgress({ running: false, paused: false, sentLine: this.transmittedCount })
      this.onHalt()
      return
    }

    if (this.completedCount >= this.lines.length) {
      this.running = false
      this.state.setJobProgress({ running: false, paused: false })
      this.onComplete()
      return
    }
  }
}
