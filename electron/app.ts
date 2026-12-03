/**
 * コンポジションルート。各モジュールを外部依存として注入し、実際の結線(wiring)のみを行う。
 * main.tsから分離することで、テスト時はcreateTransportにMockTransportを注入できるようにする(8.3節)。
 */
import { GrblState } from './grbl/state'
import { GrblParser, parseSettingAssignment } from './grbl/parser'
import { sanitizeGcodeLine } from './grbl/sanitize'
import { GrblScheduler, type AckResult } from './grbl/scheduler'
import { JobRunner } from './job/jobRunner'
import { LoadedJob } from './job/loadedJob'
import { JobQueue } from './job/jobQueue'
import { OscBridge } from './osc/oscBridge'
import type { Gateway, GatewayHandlers } from './ipc/dispatcher'
import type { Transport } from './serial/transport'
import type { SettingsStore } from './settings/settingsStore'
import type { QueueStore } from './job/queueStore'
import { withErrorLogging, type DiagnosticLog } from './log/diagnosticLog'


export interface AppDeps {
  // Gateway の生成方法を注入する(案A)。Electron 版は IpcGateway、リモート版は WsGateway を渡す。
  // これにより app.ts は特定トランスポート(BrowserWindow / WebSocket)を知らないままでいられる。
  createGateway: (state: GrblState, handlers: GatewayHandlers) => Gateway
  createTransport: () => Transport
  // Electron 固有の処理は注入する。app.ts 自体は electron に依存しない(ヘッドレス server.ts でも流用可能にするため)。
  // Electron 版は shell.showItemInFolder を、リモート版は no-op を渡す(設計書 §6)。
  revealFile: (filePath: string) => void
  // 永続設定の保存先。保存先パスはエントリポイント(main.ts / server.ts)が決める。
  settingsStore: SettingsStore
  // ジョブキューの保存先(再起動後もキューを残す)。省略時は保存しない。保存先パスはエントリポイントが決める。
  queueStore?: QueueStore
  // 診断ログ(不具合の原因追跡用)。保存先はエントリポイントが決める。テストはメモリの出力先を渡す。
  diagnosticLog: DiagnosticLog
  /** ジョブキューがリセットの合図を送ってから次のジョブを始めるまでの待ち(ms)。省略時は QUEUE_RESET_DELAY_MS。 */
  queueResetDelayMs?: number
}

/**
 * リセットの合図から次のジョブの開始までの既定の待ち。受け手(映像側)がページを読み直す場合でも、
 * 読み直しが終わる前に座標が届いて最初の点が欠けないようにする。
 */
export const QUEUE_RESET_DELAY_MS = 2000

export interface App {
  dispose(): Promise<void>
}

export function createApp(deps: AppDeps): App {
  const state = new GrblState()
  const log = deps.diagnosticLog
  log.info('起動')
  const detachLog = log.attach(state)
  state.setDiagnosticsLocation(log.location)
  if (log.location) state.appendConsoleLine('info', `診断ログの保存先: ${log.location}`)

  // 異常の詳細を診断ログへ書き出したら、画面へ知らせる(設定/メニューの「診断ログ」で確認できる)。
  // onIncident は state の購読の最中にも呼ばれるため、state への書き込みはマイクロタスクへ逃がす
  // (同期で書くと購読処理が再入して、コンソール行の処理順が崩れる)。
  // アラームに続けてエラーが出るなど連続しやすいので、コンソールへの案内は間引く。件数・最新の要約は毎回更新する。
  const INCIDENT_NOTICE_INTERVAL_MS = 10_000
  let lastIncidentNoticeAt = -Infinity
  const detachIncident = log.onIncident((summary) => {
    queueMicrotask(() => {
      const now = Date.now()
      state.recordIncident(summary, now)
      if (now - lastIncidentNoticeAt < INCIDENT_NOTICE_INTERVAL_MS) return
      lastIncidentNoticeAt = now
      state.appendConsoleLine('info', '異常の詳細を診断ログに記録しました。設定(ペンダントはメニュー)の「診断ログ」から確認できます')
    })
  })
  // 保存済みの設定を、クライアントへ最初の状態を push する前に反映する。読み込みの失敗も画面へ知らせられるよう、
  // 異常の通知を登録した後で読む。
  state.setJobSettings(deps.settingsStore.load().jobSettings)
  // OSC は座標が変わるたびに送るため、送信先不正などのエラーが連続しうる。1 分に 1 回だけ記録・通知する。
  const oscBridge = new OscBridge(state, (err) => log.repeatedError('osc', 'OSC の送信でエラーが発生しました', err))
  oscBridge.start()
  // ロード済みジョブは接続のライフサイクルから独立している(切断・再接続で失われない / 設計書 §14.7)。
  const loadedJob = new LoadedJob()

  let transport: Transport | null = null
  let parser: GrblParser | null = null
  let scheduler: GrblScheduler | null = null
  let jobRunner: JobRunner | null = null

  /**
   * 送信行をコンソールへ記録してキューに積む。ok/error は scheduler の FIFO が「この行自身」の
   * 完了として返すので、それを tx 行の ack に反映する(表示側で ok を推測させない)。
   */
  function enqueueLogged(command: string, onDone?: (result: AckResult) => void): void {
    if (!scheduler) return
    const id = state.appendConsoleLine('tx', command, false, 'pending')
    scheduler.enqueue(command, (result) => {
      state.resolveConsoleAck(id, result)
      onDone?.(result)
    })
  }

  /**
   * GRBL の設定値を `$$` で読む(表示用)。応答の `$N=値` 行は state が溜め、ok で一覧を確定する。
   * echo: 応答行をコンソールにも出すか。利用者がコンソールで `$$` を打ったときだけ出し、
   * ボタンや接続直後の取得では 30 行余りでコンソールを埋めないよう、件数の案内 1 行に留める。
   */
  function fetchGrblSettings(echo: boolean): void {
    if (!scheduler) return
    if (state.getState().grblSettings.loading) {
      state.appendConsoleLine('info', 'GRBL の設定値を読み込み中です')
      return
    }
    state.beginGrblSettingsFetch(echo)
    enqueueLogged('$$', (result) => {
      const count = state.finishGrblSettingsFetch(result)
      if (result.ok && !echo) state.appendConsoleLine('info', `GRBL の設定値を ${count} 項目読み込みました`)
    })
  }

  /** コンソールに出さない補助行(例: ジョグ後の G90)。成功は黙って流し、失敗だけは理由を残す。 */
  function enqueueSilent(command: string): void {
    if (!scheduler) return
    scheduler.enqueue(command, (result: AckResult) => {
      if (!result.ok) state.appendAckError(command, result.code)
    })
  }

  /**
   * ジョブ実行中(一時停止中を含む)は手動の通常行を拒否する。ジョブは全行をまとめてキューに積むため、
   * 割り込ませるとファイル末尾まで待たされるうえ、G91 等でジョブの座標系を壊しうる。
   * また一時停止の clearQueue() で黙って破棄されてしまう。
   */
  function rejectIfJobRunning(what: string): boolean {
    // キューのリセット待ち・原点復帰の間も、ジョブの合間として同じく拒否する(次のジョブの座標系を壊さないため)。
    if (!state.getState().job.running && !jobQueue.isActive()) return false
    const who = state.getState().job.running ? 'ジョブ実行中' : 'キューの実行中'
    state.appendConsoleLine('info', `${who}は${what}できません(停止してから操作してください)`)
    return true
  }

  /**
   * ソフトリセット。送信済み・未送信の行は破棄され完了コールバックが呼ばれなくなるため、
   * それらの tx 行の pending 表示も外す。
   */
  function resetScheduler(): void {
    if (!scheduler) return
    scheduler.softReset()
    state.abandonPendingAcks()
    state.abortGrblSettingsFetch()
  }

  /**
   * ワーク原点(X0 Y0 Z0)への早送り。手動の「原点へ戻る」・ジョブ完走時の自動復帰・キューの原点復帰で共有する。
   * この機械では Z0 がペンを上げた位置。XY と同時に動かすと、ペンが下りたまま斜めに引きずられるので、
   * 先に Z0 へ上げ、その ok を待ってから XY を動かす。Z0 へ上げられなかったら XY は動かさない。
   * onDone: XY の移動の ok / error(上げられなかったときは false)。
   */
  function enqueueGotoWorkZero(onDone?: (ok: boolean) => void): void {
    enqueueLogged('G90 G0 Z0', (lift) => {
      if (!lift.ok) {
        onDone?.(false)
        return
      }
      enqueueLogged('G0 X0 Y0', (move) => onDone?.(move.ok))
    })
  }

  /**
   * ジョブキュー。1 本の実行は jobRunner / loadedJob のままで、キューは何本目かと局面だけを持つ。
   * キューのジョブは設定に関わらず完走後に原点へ戻り、戻り終えてから確認待ちになる。
   */
  const jobQueue = new JobQueue({
    state,
    startJob(fileName, lines) {
      if (!scheduler || !jobRunner) return 'シリアルが接続されていません'
      if (state.getState().job.running) return '別のジョブが実行中です'
      // 手で読み込んであったファイルを黙って差し替えない(後で「開始」を押したときに取り違えないため)。
      const previous = state.getState().job.fileName
      if (!loadedJob.isEmpty() && previous && previous !== fileName) {
        state.appendConsoleLine('info', `読み込み済みの ${previous} をキューの ${fileName} に差し替えました`)
      }
      loadedJob.load(fileName, lines)
      publishLoadedJob()
      jobRunner.start(loadedJob.getLines(), 0)
      return null
    },
    returnToOrigin(onDone) {
      if (!scheduler) return false
      state.appendConsoleLine('info', 'ジョブ完了: 原点へ戻ります')
      enqueueGotoWorkZero(onDone)
      return true
    },
    signalReset: () => oscBridge.sendReset(),
    resetDelayMs: deps.queueResetDelayMs ?? QUEUE_RESET_DELAY_MS,
    store: deps.queueStore,
  })

  /** キューの実行中(リセット待ち・原点復帰を含む)は手動の登録・開始を拒否する。 */
  function rejectIfQueueActive(what: string): boolean {
    if (!jobQueue.isActive()) return false
    state.appendConsoleLine('info', `キューの実行中は${what}できません(停止してから操作してください)`)
    return true
  }

  /** ジョブ完走時の自動動作(設定で切り替え)。キューのジョブはキューが原点復帰まで受け持つ。 */
  function onJobComplete(): void {
    if (jobQueue.isActive()) {
      jobQueue.onJobComplete()
      return
    }
    if (!state.getState().jobSettings.returnToOriginOnComplete) return
    state.appendConsoleLine('info', 'ジョブ完了: 原点へ戻ります')
    enqueueGotoWorkZero()
  }

  function teardownConnection(): void {
    scheduler?.stopPolling()
    state.cancelStatusEcho()
    state.abandonPendingAcks()
    state.clearGrblSettings()
    // 接続が失われた時点でジョブは継続不能。running を残すと以後 load-file が永久に拒否されるため、
    // ここで確実に停止状態へ落とす(ロード済みの lines 自体は保持したまま)。
    if (jobRunner?.isRunning()) jobRunner.cancel()
    jobQueue.abort('シリアル接続が切れました')
    transport = null
    parser = null
    scheduler = null
    jobRunner = null
  }

  /** ロード済みジョブの識別情報(本文は載せない)を全クライアントへ共有する。 */
  function publishLoadedJob(): void {
    state.setJobProgress({
      fileName: loadedJob.getFileName(),
      loadedLines: loadedJob.getLineCount(),
      currentLine: 0,
      sentLine: 0,
      totalLines: 0,
    })
  }

  const handlers: GatewayHandlers = {
    async listPorts() {
      return deps.createTransport().list()
    },

    async connect(path, baudRate) {
      if (transport) return
      // 書き込みは診断ログの「直前の通信」にも記録する(シリアルへ書くのは引き続き scheduler だけ)。
      const t = log.tapTransport(deps.createTransport())
      // Arduino はポートを開くとリセットされ起動メッセージを出す。これは想定内の再起動として扱う。
      log.expectStartupMessage()
      try {
        await t.open(path, baudRate)
      } catch (err) {
        log.error(`接続に失敗しました(${path} @ ${baudRate})`, err)
        state.appendConsoleLine('info', `接続に失敗しました: ${String(err)}`)
        return
      }

      const connParser = new GrblParser()
      // RXバッファに収まらない行は scheduler が error:11 で完了させる。表示はその行の送信元
      // (enqueueLogged の tx 行 / jobRunner の行番号付きエラー)が行うため、ここでは重ねて通知しない。
      const connScheduler = new GrblScheduler(t)
      transport = t
      parser = connParser
      scheduler = connScheduler
      jobRunner = new JobRunner(connScheduler, state, onJobComplete, () => jobQueue.onJobHalt())
      // 設定値の自動取得は接続ごとに 1 回だけ。ポートを開いた直後は Arduino が再起動中で送った行が
      // 失われうるため、GRBL の起動メッセージ(welcome)を待ってから送る。
      let settingsRequested = false

      t.onData((chunk) => {
        // 切断後に遅れて届いたデータは捨てる(この接続のパーサが現役でなければ何もしない)。
        if (parser !== connParser) return
        for (const event of connParser.feed(chunk)) {
          log.recordRx(event)
          state.applyGrblEvent(event)
          if (event.type === 'welcome') {
            // 利用者のソフトリセット・停止は先にキューを止めているので、ここで動いているキューが受けるのは
            // 予期しない再起動(リセットボタン・電源・USB の DTR)。送信済みの行の ok は来ず、原点復帰の
            // 完了も判定できなくなるため、キューを止めて人の対処を待つ。
            jobQueue.abort('GRBL が再起動しました')
            // 取得中に GRBL が起動し直した(ソフトリセットなしの再起動・ブートローダ中に送った $$ が失われた)
            // ときは、その $$ の ok はもう来ない。読み込み中のまま固まらないよう打ち切って取り直す。
            const fetchLost = state.getState().grblSettings.loading
            if (fetchLost) state.abortGrblSettingsFetch()
            if ((fetchLost || !settingsRequested) && !state.getState().job.running) {
              settingsRequested = true
              fetchGrblSettings(false)
            }
          }
          if (event.type === 'status') {
            connScheduler.notifyStatusReceived()
            jobQueue.onStatus(event.machineState, state.getState().grbl.wpos)
          } else if (event.type === 'alarm') jobQueue.abort('アラームが発生しました')
          if (event.type === 'ok') connScheduler.onAck({ ok: true })
          else if (event.type === 'error') {
            // 対応する送信が無い error(ソフトリセット直後に遅れて届いた等)も、黙って捨てずに表示する。
            // 対応の無い ok は情報が無いので表示しない。
            if (!connScheduler.onAck({ ok: false, code: event.code })) state.appendAckError('', event.code)
          }
        }
      })
      // ポートのエラー(EIO・書き込み失敗など)。切断に至る前触れであることが多いので直前の通信も残す。
      // 同じ原因で続けて出ることがあるため、数秒に 1 回へ間引く。
      t.onError((err) => {
        if (transport !== t) return
        log.repeatedError(`serial:${path}`, `シリアルポートでエラーが発生しました(${path})`, err, {
          windowMs: 5_000,
          context: true,
        })
      })
      t.onClose(() => {
        // disconnect() は先に teardownConnection するため、ここで transport が現役なら利用者の操作ではない
        // (USB の抜け・ケーブル不良・ボードの電源断など)。
        if (transport === t) log.error(`シリアルポートが予期せず閉じられました(${path})`)
        teardownConnection()
        state.setConnection({ connected: false, port: null })
      })

      state.setConnection({ connected: true, port: path, baudRate })
      scheduler.startPolling()
    },

    async disconnect() {
      if (!transport) return
      const t = transport
      teardownConnection()
      await t.close()
      state.setConnection({ connected: false, port: null })
    },

    sendCommand(command) {
      if (!scheduler) return
      const trimmed = command.trim()
      // 1 文字だけのリアルタイムコマンドは通常行として送らない。"?\n" のように送ると GRBL は '?' を
      // 抜き取って状態報告を返し、残った改行に ok を返す(応答がポーリング分と区別できず表示されない)。
      // また通常キューに入れるとジョブ実行中はファイル末尾まで送られない。
      switch (trimmed) {
        case '?':
          state.appendConsoleLine('tx', '?')
          state.requestStatusEcho()
          scheduler.requestStatusReport()
          return
        case '!':
          state.appendConsoleLine('tx', '! (feed hold)')
          scheduler.feedHold()
          return
        case '~':
          state.appendConsoleLine('tx', '~ (cycle start / resume)')
          scheduler.cycleStartResume()
          return
      }
      if (rejectIfJobRunning('コマンドを送信')) return
      if (trimmed === '$$') {
        fetchGrblSettings(true)
        return
      }
      // 設定の書き込み(`$N=値`)は、ok が返ったらその値を設定値の一覧に反映する。
      // 判定は実際に送る行(コメント・非ASCIIを除いた後)で行う。`$130=480;メモ` は `$130=480` として送られる。
      const assignment = parseSettingAssignment(sanitizeGcodeLine(trimmed))
      enqueueLogged(trimmed, (result) => {
        if (result.ok && assignment) state.applyGrblSettingWrite(assignment.id, assignment.value)
      })
    },

    refreshGrblSettings() {
      if (!scheduler) return
      if (rejectIfJobRunning('GRBL の設定値を読み込み')) return
      fetchGrblSettings(false)
    },

    jog(x, y, z, stepSize) {
      if (!scheduler) return
      if (rejectIfJobRunning('ジョグ')) return
      const parts = ['G91', 'G0', 'G21']
      if (x !== 0) parts.push(`X${(x * stepSize).toFixed(3)}`)
      if (y !== 0) parts.push(`Y${(y * stepSize).toFixed(3)}`)
      if (z !== 0) parts.push(`Z${(z * stepSize).toFixed(3)}`)
      if (parts.length === 3) return
      enqueueLogged(parts.join(' '))
      // G91(相対モード)を送信したままにするとWork ZeroなどのG0コマンドが誤動作するため即座に戻す
      enqueueSilent('G90')
    },

    zero(axis) {
      if (!scheduler) return
      if (rejectIfJobRunning('ワーク原点を設定')) return
      enqueueLogged(`G10 L20 P0 ${axis}0`)
    },

    gotoWorkZero() {
      if (!scheduler) return
      if (rejectIfJobRunning('原点へ移動')) return
      enqueueGotoWorkZero()
    },

    home() {
      if (!scheduler) return
      if (rejectIfJobRunning('ホーミング')) return
      enqueueLogged('$H')
    },

    unlock() {
      if (!scheduler) return
      if (rejectIfJobRunning('アラーム解除')) return
      enqueueLogged('$X')
    },

    reportClientError(source, message, stack, level) {
      log.clientError(source, message, stack, level)
    },

    softReset() {
      if (!scheduler) return
      state.appendConsoleLine('tx', 'Ctrl-X (soft reset)')
      jobQueue.abort('ソフトリセットしました')
      resetScheduler()
    },

    loadFile(fileName, lines) {
      if (rejectIfQueueActive('ファイルを読み込')) return
      // 実行中(一時停止中を含む)の差し替えは再開先を変えてしまうため拒否する(設計書 §14.7)。
      // 黙って無視せず、拒否したことを全クライアントへ通知する。
      if (state.getState().job.running) {
        state.appendConsoleLine('info', 'ジョブ実行中はファイルを読み込めません(停止してから読み込んでください)')
        return
      }
      loadedJob.load(fileName, lines)
      publishLoadedJob()
    },

    clearFile() {
      if (rejectIfQueueActive('ファイルを破棄')) return
      if (state.getState().job.running) {
        state.appendConsoleLine('info', 'ジョブ実行中はファイルを破棄できません(停止してから操作してください)')
        return
      }
      loadedJob.clear()
      publishLoadedJob()
    },

    start(startLine) {
      if (!scheduler || !jobRunner) return
      if (state.getState().job.running) return
      if (rejectIfQueueActive('手動で開始')) return
      if (loadedJob.isEmpty()) {
        state.appendConsoleLine('info', '実行するファイルが読み込まれていません')
        return
      }
      // 完了・停止後もロード済み lines は保持するため、同一ファイルの再実行では再送が要らない。
      jobRunner.start(loadedJob.getLines(), Math.min(startLine, loadedJob.getLineCount()))
    },

    pause() {
      jobRunner?.pause()
      scheduler?.feedHold()
    },

    resume() {
      jobRunner?.resume()
      scheduler?.cycleStartResume()
    },

    cancel() {
      jobQueue.abort('停止しました')
      jobRunner?.cancel()
      // pauseでFeed Hold(!を送信)している場合、GRBLがHold状態のままになるため
      // ソフトリセットでIdle状態に戻す。schedulerのinFlight/bufferUsedも同時にリセットされる。
      resetScheduler()
    },

    queueAdd(fileName, lines) {
      jobQueue.add(fileName, lines)
    },

    queueRemove(id) {
      jobQueue.remove(id)
    },

    queueClear() {
      jobQueue.clear()
    },

    queueConfirm() {
      const current = state.getState()
      if (!scheduler || !jobRunner) {
        state.appendConsoleLine('info', 'シリアルが接続されていません')
        return
      }
      if (current.job.running) {
        state.appendConsoleLine('info', 'ジョブの実行中はキューを進められません')
        return
      }
      if (current.grbl.machineState === 'Alarm') {
        state.appendConsoleLine('info', 'アラーム中はキューを進められません(解除してから操作してください)')
        return
      }
      jobQueue.confirm()
    },

    setPollInterval(ms) {
      scheduler?.setPollInterval(ms)
    },

    updateOscSettings(ip, port, enabled) {
      state.setOscSettings({ ip, port, enabled })
    },

    updateJobSettings(returnToOriginOnComplete) {
      state.setJobSettings({ returnToOriginOnComplete })
      deps.settingsStore.save({ jobSettings: state.getState().jobSettings })
    },

    revealFile(filePath) {
      deps.revealFile(filePath)
    },

    getDiagnosticLog() {
      return log.readTail()
    },

    getJobLines() {
      return loadedJob.snapshot()
    },
  }

  const gateway = deps.createGateway(state, withErrorLogging(handlers, log))
  gateway.start()

  return {
    async dispose() {
      gateway.stop()
      jobQueue.dispose()
      oscBridge.stop()
      if (transport) {
        const t = transport
        teardownConnection() // 終了に伴う切断は「予期しない切断」として記録しない
        await t.close()
      }
      log.info('終了')
      detachIncident()
      detachLog()
    },
  }
}
