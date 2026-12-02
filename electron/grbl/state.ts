/**
 * appState(AppState)を集約・保持する唯一の場所(Single Source of Truth)。
 * - grbl/parser.tsが発行する構造化イベントを取り込み、機械状態・座標を更新する。
 * - WCO(ワーク座標オフセット)はGRBLの全ステータス報告に毎回含まれるとは限らないため、
 *   直近の値をここでキャッシュしWPosを導出する(parser.tsはステートレスに保つため、この記憶はstate.tsの責務)。
 * - 内部状態への直接アクセス(例: state['state'])は禁止。getState()が返すのは常にスナップショットのコピー。
 */
import { EventEmitter } from 'node:events'
import type { AppState, ConsoleLine, GrblSettingEntry } from '../../shared/ipcContract'
import { initialAppState } from '../../shared/ipcContract'
import type { GrblEvent, Position } from './parser'
import type { AckResult } from './scheduler'
import { formatAlarmCode, formatErrorCode } from './errors'

const MAX_CONSOLE_LINES = 500

function subtract(a: Position, b: Position): Position {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
}

export class GrblState {
  private state: AppState
  private lastWco: Position | null = null
  private nextConsoleId = 1
  // ユーザーが明示的に '?' を送ったとき、次の状態報告を 1 回だけコンソールへ出す。
  // GRBL の応答はポーリング分と区別できないため、「次に届いたもの」をその応答とみなす。
  private echoNextStatus = false
  // `$$` の取得中に受け取った設定行。ok で確定して grblSettings.entries を置き換える(途中の値を見せない)。
  // echo: 応答行をコンソールにも出すか(利用者がコンソールで `$$` を打ったときだけ true)。
  private settingsFetch: { echo: boolean; buffer: Map<number, string> } | null = null
  /**
   * 取得を打ち切った後、次の welcome までに届く設定行は捨てる。ソフトリセット(0x18)はキューを追い越すため、
   * GRBL が出しかけていた `$$` の応答が遅れて届く。途中までの値を読み込んだ値として一覧に混ぜない。
   */
  private discardLateSettingLines = false
  private emitter = new EventEmitter()

  constructor(initial: AppState = structuredClone(initialAppState)) {
    this.state = initial
  }

  getState(): AppState {
    return structuredClone(this.state)
  }

  onChange(listener: (state: AppState) => void): () => void {
    this.emitter.on('change', listener)
    return () => this.emitter.off('change', listener)
  }

  setConnection(patch: Partial<AppState['connection']>): void {
    this.state.connection = { ...this.state.connection, ...patch }
    this.notify()
  }

  setJobProgress(patch: Partial<AppState['job']>): void {
    this.state.job = { ...this.state.job, ...patch }
    this.notify()
  }

  setOscSettings(patch: Partial<AppState['osc']>): void {
    this.state.osc = { ...this.state.osc, ...patch }
    this.notify()
  }

  setJobSettings(patch: Partial<AppState['jobSettings']>): void {
    this.state.jobSettings = { ...this.state.jobSettings, ...patch }
    this.notify()
  }

  /** ジョブキューの状態(electron/job/jobQueue.ts が単一の書き手)。 */
  setQueue(queue: AppState['queue']): void {
    this.state.queue = structuredClone(queue)
    this.notify()
  }

  /** 制御権を保持するクライアント(設計書 §8)。null で解放。単一保持者はここ。 */
  setControlHolder(holderId: string | null): void {
    if (this.state.control.holderId === holderId) return
    this.state.control = { holderId }
    this.notify()
  }

  /** 診断ログの保存先(起動時に 1 度だけ設定する)。 */
  setDiagnosticsLocation(logPath: string | null): void {
    this.state.diagnostics = { ...this.state.diagnostics, logPath }
    this.notify()
  }

  /** 診断ログへ異常の詳細を書き出したことを記録する(画面への案内用)。 */
  recordIncident(summary: string, at: number = Date.now()): void {
    this.state.diagnostics = {
      ...this.state.diagnostics,
      incidentCount: this.state.diagnostics.incidentCount + 1,
      lastIncident: { at, summary },
    }
    this.notify()
  }

  getControlHolder(): string | null {
    return this.state.control.holderId
  }

  /** 追加した行の id を返す(tx 行の ack を後から確定させるため)。 */
  appendConsoleLine(
    direction: ConsoleLine['direction'],
    text: string,
    isError = false,
    ack?: ConsoleLine['ack'],
  ): number {
    // エラーかどうかの判定はここ(parser のイベント種別)でしか行わない。表示側での再判定を避けるため、
    // 全体フラグ(hasError)だけでなく行にも持たせる(設計書 §14.3)。
    const id = this.nextConsoleId++
    const line: ConsoleLine = { id, direction, text, timestamp: Date.now(), isError }
    if (ack) line.ack = ack
    this.state.console.lines.push(line)
    if (this.state.console.lines.length > MAX_CONSOLE_LINES) this.state.console.lines.shift()
    if (isError) this.state.console.hasError = true
    this.notify()
    return id
  }

  /**
   * 送信行(tx, ack: 'pending')の結果を確定する。error のときは説明付きの行を続けて追記する。
   * 対応付けは scheduler の完了コールバックが行うため、ここでは受け取った結果を反映するだけ。
   */
  resolveConsoleAck(id: number, result: AckResult): void {
    const line = this.state.console.lines.find((l) => l.id === id)
    if (line) line.ack = result.ok ? 'ok' : 'error'
    if (result.ok) {
      this.notify()
      return
    }
    this.appendAckError('', result.code)
  }

  /**
   * 応答が二度と来なくなった送信(ソフトリセット・切断でキューが破棄された)の pending 表示を外す。
   * GRBL 側で実行されたかは確定できないため、ok/error のどちらにも倒さない。
   */
  abandonPendingAcks(): void {
    let changed = false
    for (const line of this.state.console.lines) {
      if (line.ack === 'pending') {
        delete line.ack
        changed = true
      }
    }
    if (changed) this.notify()
  }

  /** error:N を説明付きで追記する。prefix はジョブ行の位置など送信元の情報(例: '行12: G1 X10')。 */
  appendAckError(prefix: string, code: number): void {
    const body = `error:${code} ${formatErrorCode(code)}`
    this.appendConsoleLine('rx', prefix ? `${prefix} → ${body}` : body, true)
  }

  /** 次に届く状態報告を 1 回だけコンソールへ出す(ユーザーの '?' 用)。 */
  requestStatusEcho(): void {
    this.echoNextStatus = true
  }

  /** 切断時に呼ぶ。応答の来なかった '?' のエコー待ちを次の接続へ持ち越さない。 */
  cancelStatusEcho(): void {
    this.echoNextStatus = false
  }

  // ---- GRBL の設定値(`$$`) ----

  /** `$$` を送る直前に呼ぶ。応答の設定行は ok まで溜めておく。 */
  beginGrblSettingsFetch(echo: boolean): void {
    this.settingsFetch = { echo, buffer: new Map() }
    this.discardLateSettingLines = false
    this.state.grblSettings = { ...this.state.grblSettings, loading: true }
    this.notify()
  }

  /** `$$` の ok / error を受けて取得を締める。成功なら溜めた値で一覧を置き換え、確定した項目数を返す。 */
  finishGrblSettingsFetch(result: AckResult, at: number = Date.now()): number {
    const fetch = this.settingsFetch
    this.settingsFetch = null
    if (!result.ok) {
      this.state.grblSettings = { ...this.state.grblSettings, loading: false, lastErrorCode: result.code }
      this.notify()
      return 0
    }
    const entries = [...(fetch?.buffer ?? new Map<number, string>())]
      .sort(([a], [b]) => a - b)
      .map(([id, value]) => ({ id, value, source: 'report' as const, updatedAt: at }))
    this.state.grblSettings = { entries, loading: false, fetchedAt: at, lastErrorCode: null }
    this.notify()
    return entries.length
  }

  /**
   * 応答が二度と来なくなった取得(ソフトリセットでキューが破棄された)を打ち切る。
   * 受け取りかけの値は捨て、前回の一覧を残す。
   */
  abortGrblSettingsFetch(): void {
    if (!this.settingsFetch && !this.state.grblSettings.loading) return
    this.settingsFetch = null
    this.discardLateSettingLines = true
    this.state.grblSettings = { ...this.state.grblSettings, loading: false }
    this.notify()
  }

  /** コンソールで送った `$N=値` に ok が返ったときに、その値を一覧へ反映する(GRBL からの読み直しではない)。 */
  applyGrblSettingWrite(id: number, value: string, at: number = Date.now()): void {
    this.upsertGrblSetting({ id, value, source: 'console', updatedAt: at })
    this.notify()
  }

  /** 切断時に呼ぶ。別の基板に繋ぎ替えうるため、前の機体の値を残さない。 */
  clearGrblSettings(): void {
    this.settingsFetch = null
    this.discardLateSettingLines = false
    this.state.grblSettings = structuredClone(initialAppState.grblSettings)
    this.notify()
  }

  private upsertGrblSetting(entry: GrblSettingEntry): void {
    const entries = this.state.grblSettings.entries.filter((e) => e.id !== entry.id)
    entries.push(entry)
    entries.sort((a, b) => a.id - b.id)
    this.state.grblSettings = { ...this.state.grblSettings, entries }
  }

  applyGrblEvent(event: GrblEvent): void {
    switch (event.type) {
      case 'status': {
        if (this.state.grbl.machineState === 'Alarm' && event.machineState !== 'Alarm') {
          this.state.console.hasError = false
        }
        this.state.grbl.machineState = event.machineState
        if (event.wco) this.lastWco = event.wco
        if (event.mpos) {
          this.state.grbl.mpos = event.mpos
          if (event.wpos) {
            this.state.grbl.wpos = event.wpos
          } else if (this.lastWco) {
            this.state.grbl.wpos = subtract(event.mpos, this.lastWco)
          }
        } else if (event.wpos) {
          this.state.grbl.wpos = event.wpos
        }
        if (this.echoNextStatus) {
          this.echoNextStatus = false
          this.appendConsoleLine('rx', event.raw)
          return // appendConsoleLineが既にnotify済み
        }
        break
      }
      // ok/error はどの送信への応答かを知る送信元(app.ts の完了コールバック / jobRunner)が
      // resolveConsoleAck / appendAckError で表示する。ここで生イベントから追記すると
      // 送信元の情報が失われ、ジョブ行の ok でコンソールが埋まる。
      case 'ok':
      case 'error':
        return
      case 'alarm':
        this.state.grbl.machineState = 'Alarm'
        this.appendConsoleLine('rx', `ALARM:${event.code} ${formatAlarmCode(event.code)}`, true)
        return
      case 'feedback':
        this.appendConsoleLine('rx', `[${event.message}]`)
        return
      case 'welcome':
        this.discardLateSettingLines = false
        this.appendConsoleLine('info', event.raw)
        return
      case 'setting':
        if (this.settingsFetch) {
          this.settingsFetch.buffer.set(event.id, event.value)
          // 一覧は ok で確定するので、ここでは通知しない(エコーする場合は appendConsoleLine が通知する)。
          if (this.settingsFetch.echo) this.appendConsoleLine('rx', event.raw)
          return
        }
        // 打ち切った取得の応答が遅れて届いたもの。診断ログには rx として残る。
        if (this.discardLateSettingLines) return
        // 取得中でないのに届いた設定行(由来不明)。値は一覧へ反映し、従来どおりコンソールにも出す。
        this.upsertGrblSetting({ id: event.id, value: event.value, source: 'report', updatedAt: Date.now() })
        this.appendConsoleLine('rx', event.raw)
        return
      case 'unknown':
        this.appendConsoleLine('rx', event.raw)
        return
    }
    this.notify()
  }

  private notify(): void {
    this.emitter.emit('change', this.getState())
  }
}
