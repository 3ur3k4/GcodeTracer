/**
 * コンポジションルート。各モジュールを外部依存として注入し、実際の結線(wiring)のみを行う。
 * main.tsから分離することで、テスト時はcreateTransportにMockTransportを注入できるようにする(8.3節)。
 */
import { GrblState } from './grbl/state'
import { GrblParser } from './grbl/parser'
import { GrblScheduler, OVERSIZE_ERROR_CODE } from './grbl/scheduler'
import { formatErrorCode } from './grbl/errors'
import { JobRunner } from './job/jobRunner'
import { LoadedJob } from './job/loadedJob'
import { OscBridge } from './osc/oscBridge'
import type { Gateway, GatewayHandlers } from './ipc/dispatcher'
import type { Transport } from './serial/transport'
import type { SettingsStore } from './settings/settingsStore'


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
}

export interface App {
  dispose(): Promise<void>
}

export function createApp(deps: AppDeps): App {
  const state = new GrblState()
  // 保存済みの設定を、クライアントへ最初の状態を push する前に反映する。
  state.setJobSettings(deps.settingsStore.load().jobSettings)
  const oscBridge = new OscBridge(state)
  oscBridge.start()
  // ロード済みジョブは接続のライフサイクルから独立している(切断・再接続で失われない / 設計書 §14.7)。
  const loadedJob = new LoadedJob()

  let transport: Transport | null = null
  let parser: GrblParser | null = null
  let scheduler: GrblScheduler | null = null
  let jobRunner: JobRunner | null = null

  /** ワーク原点(X0 Y0 Z0)への早送り。手動の「原点へ戻る」とジョブ完走時の自動復帰で共有する。 */
  function enqueueGotoWorkZero(): void {
    if (!scheduler) return
    state.appendConsoleLine('tx', 'G90 G0 X0 Y0 Z0')
    scheduler.enqueue('G90 G0 X0 Y0 Z0')
  }

  /** ジョブ完走時の自動動作(設定で切り替え)。 */
  function onJobComplete(): void {
    if (!state.getState().jobSettings.returnToOriginOnComplete) return
    state.appendConsoleLine('info', 'ジョブ完了: 原点へ戻ります')
    enqueueGotoWorkZero()
  }

  function teardownConnection(): void {
    scheduler?.stopPolling()
    // 接続が失われた時点でジョブは継続不能。running を残すと以後 load-file が永久に拒否されるため、
    // ここで確実に停止状態へ落とす(ロード済みの lines 自体は保持したまま)。
    if (jobRunner?.isRunning()) jobRunner.cancel()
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
      const t = deps.createTransport()
      try {
        await t.open(path, baudRate)
      } catch (err) {
        state.appendConsoleLine('info', `接続に失敗しました: ${String(err)}`)
        return
      }

      const connParser = new GrblParser()
      const connScheduler = new GrblScheduler(t, {
        onOversizeRejected: (command) =>
          state.appendConsoleLine(
            'info',
            `error:${OVERSIZE_ERROR_CODE} ${formatErrorCode(OVERSIZE_ERROR_CODE)}(${command.length}文字の行を送信せず破棄: ${command.slice(0, 40)}…)`,
            true,
          ),
      })
      transport = t
      parser = connParser
      scheduler = connScheduler
      jobRunner = new JobRunner(connScheduler, state, onJobComplete)

      t.onData((chunk) => {
        // 切断後に遅れて届いたデータは捨てる(この接続のパーサが現役でなければ何もしない)。
        if (parser !== connParser) return
        for (const event of connParser.feed(chunk)) {
          state.applyGrblEvent(event)
          if (event.type === 'status') connScheduler.notifyStatusReceived()
          else if (event.type === 'ok') connScheduler.onAck({ ok: true })
          else if (event.type === 'error') connScheduler.onAck({ ok: false, code: event.code })
        }
      })
      t.onClose(() => {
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
      state.appendConsoleLine('tx', command)
      scheduler.enqueue(command)
    },

    jog(x, y, z, stepSize) {
      if (!scheduler) return
      const parts = ['G91', 'G0', 'G21']
      if (x !== 0) parts.push(`X${(x * stepSize).toFixed(3)}`)
      if (y !== 0) parts.push(`Y${(y * stepSize).toFixed(3)}`)
      if (z !== 0) parts.push(`Z${(z * stepSize).toFixed(3)}`)
      if (parts.length === 3) return
      const cmd = parts.join(' ')
      state.appendConsoleLine('tx', cmd)
      scheduler.enqueue(cmd)
      // G91(相対モード)を送信したままにするとWork ZeroなどのG0コマンドが誤動作するため即座に戻す
      scheduler.enqueue('G90')
    },

    zero(axis) {
      if (!scheduler) return
      const cmd = `G10 L20 P0 ${axis}0`
      state.appendConsoleLine('tx', cmd)
      scheduler.enqueue(cmd)
    },

    gotoWorkZero() {
      enqueueGotoWorkZero()
    },

    home() {
      if (!scheduler) return
      state.appendConsoleLine('tx', '$H')
      scheduler.enqueue('$H')
    },

    unlock() {
      if (!scheduler) return
      state.appendConsoleLine('tx', '$X')
      scheduler.enqueue('$X')
    },

    softReset() {
      if (!scheduler) return
      state.appendConsoleLine('tx', '\x18 (soft reset)')
      scheduler.softReset()
    },

    loadFile(fileName, lines) {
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
      jobRunner?.cancel()
      // pauseでFeed Hold(!を送信)している場合、GRBLがHold状態のままになるため
      // ソフトリセットでIdle状態に戻す。schedulerのinFlight/bufferUsedも同時にリセットされる。
      scheduler?.softReset()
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

    getJobLines() {
      return loadedJob.snapshot()
    },
  }

  const gateway = deps.createGateway(state, handlers)
  gateway.start()

  return {
    async dispose() {
      gateway.stop()
      oscBridge.stop()
      if (transport) await transport.close()
    },
  }
}
