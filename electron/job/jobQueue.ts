/**
 * ジョブキュー。複数の G-code を積み、1 本ごとに「確認待ち」で止めて、確認されたら次を始める。
 *
 * 1 本の実行そのものは jobRunner.ts(と、その本文を持つ loadedJob.ts)のままで、ここは
 * 「何本目か」と「今どの局面か」だけを持つ状態機械。シリアルにも OSC にも直接は触れず、
 * 機械を動かす処理・合図の送信は app.ts から注入された関数を呼ぶ。
 *
 * 局面(shared/ipcContract.ts の QueuePhase):
 *   ready / awaiting-confirm / stopped --confirm--> resetting --待ち--> running
 *   running --完走--> returning --原点復帰の ok の後に Idle--> awaiting-confirm(残りあり) / finished(残りなし)
 *   resetting / running / returning --エラー・ALARM・切断・停止--> stopped
 * stopped は人の対処を待つ。confirm で止まったジョブを先頭からやり直す。
 *
 * 不変条件:
 * - 状態は state.setQueue() 経由でだけ公開する。本文(lines)は AppState に載せない。
 * - 自分が始めたジョブの完了・停止にだけ反応する(手動で始めたジョブの onComplete では動かない)。
 */
import type { AppState, MachineState, QueueItem } from '../../shared/ipcContract'
import type { GrblState } from '../grbl/state'

/** 積める本数の上限。本文はメモリに持つため、際限なく積ませない。 */
export const MAX_QUEUE_ITEMS = 100

export interface JobQueueDeps {
  state: GrblState
  /** 次の 1 本を loadedJob に登録して開始する。始められなければ理由を返す(null = 開始した)。 */
  startJob(fileName: string, lines: readonly string[]): string | null
  /** 原点へ戻る行をキューに積む。その行の ok / error で onDone を呼ぶ。積めなければ false。 */
  returnToOrigin(onDone: (ok: boolean) => void): boolean
  /** 描画のリセットの合図を送る。送れなかったら false(ジョブは止めない)。 */
  signalReset(): boolean
  /** 合図を送ってから次のジョブを始めるまでの待ち(ms)。表示側の読み直しを待つため。 */
  resetDelayMs: number
}

interface Entry {
  item: QueueItem
  lines: readonly string[]
}

const ACTIVE_PHASES: ReadonlySet<AppState['queue']['phase']> = new Set(['resetting', 'running', 'returning'])

export class JobQueue {
  private readonly deps: JobQueueDeps
  private entries: Entry[] = []
  private phase: AppState['queue']['phase'] = 'idle'
  private current: Entry | null = null
  private nextId = 1
  private startTimer: ReturnType<typeof setTimeout> | null = null
  // 原点復帰の行に ok が返ったか。その後の状態報告で Idle を見たら 1 本が終わったとみなす
  // (ok は「プランナーに受け付けた」だけで、動き終えたことは意味しないため)。
  private originAcked = false

  constructor(deps: JobQueueDeps) {
    this.deps = deps
  }

  /** リセット待ち・実行中・原点復帰中。この間は手動の登録・開始を受け付けない(app.ts が判定に使う)。 */
  isActive(): boolean {
    return ACTIVE_PHASES.has(this.phase)
  }

  add(fileName: string, lines: readonly string[]): void {
    if (this.entries.length >= MAX_QUEUE_ITEMS) {
      this.info(`キューに積めるのは ${MAX_QUEUE_ITEMS} 本までです`)
      return
    }
    const item: QueueItem = { id: `q${this.nextId++}`, fileName, lineCount: lines.length, status: 'pending' }
    this.entries.push({ item, lines: [...lines] })
    if (this.phase === 'idle' || this.phase === 'finished') this.phase = 'ready'
    this.publish()
  }

  /** 未実行のものだけ外せる(実行中・実行済みは履歴として残す)。 */
  remove(id: string): void {
    const index = this.entries.findIndex((e) => e.item.id === id)
    if (index < 0) return
    if (this.entries[index].item.status !== 'pending') {
      this.info('実行中・実行済みのジョブはキューから外せません')
      return
    }
    this.entries.splice(index, 1)
    if (!this.hasPending()) {
      if (this.phase === 'ready') this.phase = this.entries.length === 0 ? 'idle' : 'finished'
      else if (this.phase === 'awaiting-confirm') this.phase = 'finished'
    }
    this.publish()
  }

  clear(): void {
    if (this.isActive()) {
      this.info('キューの実行中は消去できません(停止してから操作してください)')
      return
    }
    this.entries = []
    this.current = null
    this.phase = 'idle'
    this.publish()
  }

  /**
   * 確認。準備完了・確認待ちでは次の未実行のジョブを、停止中は止まったジョブを先頭からやり直す。
   * 機械が動かせる状態か(接続・アラーム・手動ジョブ)は呼び出し側(app.ts)が先に確かめる。
   */
  confirm(): void {
    if (this.phase === 'stopped' && this.current) {
      this.current.item.status = 'pending'
    } else if (this.phase !== 'ready' && this.phase !== 'awaiting-confirm') {
      return
    }
    const next = this.entries.find((e) => e.item.status === 'pending')
    if (!next) return

    this.current = next
    next.item.status = 'running'
    this.originAcked = false
    this.phase = 'resetting'
    this.publish()

    if (!this.deps.signalReset()) {
      this.info('リセットの合図を送れませんでした(OSC が無効か準備中です)。ジョブはそのまま始めます')
    }
    this.startTimer = setTimeout(() => this.startCurrent(), this.deps.resetDelayMs)
  }

  /** jobRunner の onComplete から呼ぶ。自分が始めたジョブでなければ何もしない。 */
  onJobComplete(): void {
    if (this.phase !== 'running' || !this.current) return
    this.phase = 'returning'
    this.originAcked = false
    this.publish()
    const queued = this.deps.returnToOrigin((ok) => {
      if (this.phase !== 'returning') return
      if (!ok) {
        this.stop('原点へ戻る途中でエラーが起きました')
        return
      }
      this.originAcked = true
    })
    if (!queued) this.stop('原点へ戻る指令を送れませんでした')
  }

  /** jobRunner の onHalt(error 応答での停止)から呼ぶ。 */
  onJobHalt(): void {
    if (this.phase !== 'running') return
    this.stop('ジョブがエラーで止まりました')
  }

  /** 状態報告を受けるたびに app.ts から呼ぶ。 */
  onStatus(machineState: MachineState): void {
    if (!this.isActive()) return
    if (machineState === 'Alarm') {
      this.stop('アラームが発生しました')
      return
    }
    if (this.phase === 'returning' && this.originAcked && machineState === 'Idle') this.finishCurrent()
  }

  /** 手動の停止・シリアル切断など、外からの中断。実行中でなければ何もしない。 */
  abort(reason: string): void {
    if (!this.isActive()) return
    this.stop(reason)
  }

  dispose(): void {
    this.clearTimer()
  }

  private startCurrent(): void {
    this.startTimer = null
    if (this.phase !== 'resetting' || !this.current) return
    const error = this.deps.startJob(this.current.item.fileName, this.current.lines)
    if (error) {
      this.stop(`ジョブを開始できませんでした: ${error}`)
      return
    }
    this.phase = 'running'
    this.publish()
  }

  private finishCurrent(): void {
    if (this.current) this.current.item.status = 'done'
    this.phase = this.hasPending() ? 'awaiting-confirm' : 'finished'
    this.info(
      this.phase === 'finished'
        ? 'キューのジョブをすべて終えました'
        : 'ジョブを終えました。次のジョブの確認を待っています',
    )
    this.publish()
  }

  private stop(reason: string): void {
    this.clearTimer()
    if (this.current) this.current.item.status = 'failed'
    this.phase = 'stopped'
    this.originAcked = false
    this.info(`キューを止めました: ${reason}`)
    this.publish()
  }

  private hasPending(): boolean {
    return this.entries.some((e) => e.item.status === 'pending')
  }

  private clearTimer(): void {
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = null
  }

  private info(text: string): void {
    this.deps.state.appendConsoleLine('info', text)
  }

  private publish(): void {
    this.deps.state.setQueue({ phase: this.phase, items: this.entries.map((e) => ({ ...e.item })) })
  }
}
