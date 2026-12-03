/**
 * ジョブキュー。複数の G-code を積み、1 本ごとに「確認待ち」で止めて、確認されたら次を始める。
 *
 * 1 本の実行そのものは jobRunner.ts(と、その本文を持つ loadedJob.ts)のままで、ここは
 * 「何本目か」と「今どの局面か」だけを持つ状態機械。シリアルにも OSC にも直接は触れず、
 * 機械を動かす処理・合図の送信は app.ts から注入された関数を呼ぶ。
 *
 * 局面(shared/ipcContract.ts の QueuePhase):
 *   ready / awaiting-confirm / stopped --confirm--> resetting --待ち--> running
 *   running --完走--> returning --原点に着いて Idle--> awaiting-confirm(残りあり) / finished(残りなし)
 *   resetting / running / returning --エラー・ALARM・切断・停止・GRBL の再起動--> stopped
 * stopped は人の対処を待つ。confirm で、ジョブの途中で止まったならそのジョブを先頭からやり直し、
 * 原点復帰の途中で止まったなら(ジョブ自体は完走しているので)原点復帰だけをやり直す。
 *
 * 不変条件:
 * - 状態は state.setQueue() 経由でだけ公開する。本文(lines)は AppState に載せない。
 * - 自分が始めたジョブの完了・停止にだけ反応する(手動で始めたジョブの onComplete では動かない)。
 * - 再起動の後に、自分から機械を動かさない。動いている最中に終わっていたら stopped として復元し、人の確認を待つ。
 */
import type { AppState, MachineState, QueueItem } from '../../shared/ipcContract'
import type { GrblState } from '../grbl/state'
import { createMemoryQueueStore, type PersistedQueue, type QueueStore } from './queueStore'

/** 未完了のまま積める本数の上限。本文はメモリに持つため、際限なく積ませない(完了したものは本文を手放すので数えない)。 */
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
  /** 再起動後もキューを残すための保存先。省略時は保存しない(メモリのみ)。 */
  store?: QueueStore
}

interface Entry {
  item: QueueItem
  lines: readonly string[]
}

/** 原点に着いたとみなす WPos の誤差(mm)。GRBL の報告は小数 3 桁なので、その 1 桁分。 */
const ORIGIN_TOLERANCE = 0.001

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
  // 原点復帰の ok の後に、Idle 以外の状態報告を見たか。ok から動き出すまでの間にも GRBL は Idle を
  // 返しうるため、「動いた後の Idle」か「すでに原点にいる Idle」だけを戻り終えた合図にする。
  private movedSinceOriginAck = false
  // 原点復帰の途中で止まった(ジョブ自体は完走している)。confirm では原点復帰だけをやり直す。
  private returnInterrupted = false
  private readonly store: QueueStore

  constructor(deps: JobQueueDeps) {
    this.deps = deps
    this.store = deps.store ?? createMemoryQueueStore()
    const saved = this.store.load()
    if (saved) this.restore(saved)
    this.publish()
  }

  /**
   * 前回の終了時のキューを戻す。リセット待ち・実行中・原点復帰中に終わっていた(電源断・強制終了)ときは、
   * 機械がどこにいるか・GRBL が何を受け付けていたかが分からないので、そのまま続けずに stopped にする。
   * 確認されたら、既存の stopped と同じく、ジョブの途中ならそのジョブを先頭から、原点復帰の途中なら原点復帰だけをやり直す。
   */
  private restore(saved: PersistedQueue): void {
    this.entries = saved.entries.map((e) => ({ item: { ...e.item }, lines: e.lines }))
    this.nextId = saved.nextId
    this.phase = saved.phase
    this.returnInterrupted = saved.returnInterrupted
    this.current =
      this.entries.find((e) => e.item.id === saved.currentId) ??
      this.entries.find((e) => e.item.status === 'running' || e.item.status === 'failed') ??
      null

    if (ACTIVE_PHASES.has(saved.phase)) {
      this.returnInterrupted = saved.phase === 'returning'
      for (const e of this.entries) if (e.item.status === 'running') e.item.status = 'failed'
      this.phase = 'stopped'
    }

    const pending = this.entries.filter((e) => e.item.status === 'pending').length
    if (this.phase === 'stopped') {
      const what = this.returnInterrupted ? '原点へ戻る途中' : 'ジョブの途中'
      const name = this.current ? `${this.current.item.fileName} の` : ''
      this.info(
        `前回のキューを復元しました。${name}${what}で止まっています。` +
          `機械を確かめてから確認すると、${this.returnInterrupted ? '原点復帰' : 'そのジョブを先頭'}からやり直します`,
      )
    } else if (this.entries.length > 0) {
      this.info(`前回のキューを復元しました(未実行 ${pending} 本)`)
    }
  }

  /** リセット待ち・実行中・原点復帰中。この間は手動の登録・開始を受け付けない(app.ts が判定に使う)。 */
  isActive(): boolean {
    return ACTIVE_PHASES.has(this.phase)
  }

  add(fileName: string, lines: readonly string[]): void {
    if (this.entries.filter((e) => e.item.status !== 'done').length >= MAX_QUEUE_ITEMS) {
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
    this.returnInterrupted = false
    this.phase = 'idle'
    this.publish()
  }

  /**
   * 確認。準備完了・確認待ちでは次の未実行のジョブを、停止中は止まったジョブを先頭からやり直す。
   * 機械が動かせる状態か(接続・アラーム・手動ジョブ)は呼び出し側(app.ts)が先に確かめる。
   */
  confirm(): void {
    if (this.phase === 'stopped' && this.returnInterrupted) {
      this.beginReturn()
      return
    }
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
    // 全行を終えた時点でジョブは完了。この後の原点復帰で止まっても、描き直しはしない。
    this.current.item.status = 'done'
    this.current.lines = []
    this.beginReturn()
  }

  private beginReturn(): void {
    this.phase = 'returning'
    this.returnInterrupted = false
    this.originAcked = false
    this.movedSinceOriginAck = false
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

  /** 状態報告を受けるたびに app.ts から呼ぶ。wpos はその報告を反映した後のワーク座標。 */
  onStatus(machineState: MachineState, wpos: { x: number; y: number; z: number }): void {
    if (!this.isActive()) return
    if (machineState === 'Alarm') {
      this.stop('アラームが発生しました')
      return
    }
    if (this.phase !== 'returning' || !this.originAcked) return
    if (machineState !== 'Idle') {
      this.movedSinceOriginAck = true
      return
    }
    const atOrigin = [wpos.x, wpos.y, wpos.z].every((v) => Math.abs(v) <= ORIGIN_TOLERANCE)
    if (this.movedSinceOriginAck || atOrigin) this.finishCurrent()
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
    // 原点復帰中に止まったジョブは完走済み(done のまま)。やり直すのは原点復帰だけ。
    this.returnInterrupted = this.phase === 'returning'
    if (this.current && !this.returnInterrupted) this.current.item.status = 'failed'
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
    // 局面と中身が変わるのはここを通るときだけなので、保存もここで行う(行ごと・状態報告ごとには書かない)。
    this.store.save({
      version: 1,
      nextId: this.nextId,
      phase: this.phase,
      currentId: this.current?.item.id ?? null,
      returnInterrupted: this.returnInterrupted,
      entries: this.entries.map((e) => ({ item: { ...e.item }, lines: [...e.lines] })),
    })
  }
}
