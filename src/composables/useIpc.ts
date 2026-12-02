/**
 * window.api(preloadが公開する唯一の境界)の薄いラッパー。
 * コンポーネントはここを経由してのみMainへ操作をdispatchする(シリアル生データへの直接アクセスは行わない)。
 */
import type { AppState, DiagnosticLogContent, JobLines, PortInfo, RendererToMainMessage } from '@shared/ipcContract'

function dispatch(message: RendererToMainMessage): void {
  window.api.dispatch(message)
}

export function useIpc() {
  return {
    onState(callback: (state: AppState) => void): () => void {
      return window.api.onState(callback)
    },
    listPorts(): Promise<PortInfo[]> {
      return window.api.listPorts()
    },
    // ロード済みジョブの本文(設計書 §14.7)。状態pushには乗らないため要求して取得する。
    getJobLines(): Promise<JobLines> {
      return window.api.getJobLines()
    },
    // 診断ログの末尾。状態pushには乗らないため要求して取得する。
    getDiagnosticLog(): Promise<DiagnosticLogContent> {
      return window.api.getDiagnosticLog()
    },
    connect(path: string, baudRate: number): void {
      dispatch({ type: 'connect', path, baudRate })
    },
    disconnect(): void {
      dispatch({ type: 'disconnect' })
    },
    sendCommand(command: string): void {
      dispatch({ type: 'send-command', command })
    },
    jog(x: number, y: number, z: number, stepSize: number): void {
      dispatch({ type: 'jog', x, y, z, stepSize })
    },
    zero(axis: 'X' | 'Y' | 'Z'): void {
      dispatch({ type: 'zero', axis })
    },
    gotoWorkZero(): void {
      dispatch({ type: 'goto-work-zero' })
    },
    home(): void {
      dispatch({ type: 'home' })
    },
    unlock(): void {
      dispatch({ type: 'unlock' })
    },
    softReset(): void {
      dispatch({ type: 'soft-reset' })
    },
    // ジョブの登録。lines を持つのはサーバ側(設計書 §14.7)であり、開始は start() で別に行う。
    loadFile(fileName: string, lines: string[]): void {
      dispatch({ type: 'load-file', fileName, lines: Array.from(lines) })
    },
    clearFile(): void {
      dispatch({ type: 'clear-file' })
    },
    // 登録済みジョブの開始 / 指定行からの再開。lines は送らない。
    start(startLine = 0): void {
      dispatch({ type: 'start', startLine })
    },
    pause(): void {
      dispatch({ type: 'pause' })
    },
    resume(): void {
      dispatch({ type: 'resume' })
    },
    cancel(): void {
      dispatch({ type: 'cancel' })
    },
    // ジョブキュー。本文はキュー(サーバ側)だけが持つ。
    queueAdd(fileName: string, lines: string[]): void {
      dispatch({ type: 'queue-add', fileName, lines: Array.from(lines) })
    },
    queueRemove(id: string): void {
      dispatch({ type: 'queue-remove', id })
    },
    queueClear(): void {
      dispatch({ type: 'queue-clear' })
    },
    // 準備完了・確認待ちでは次のジョブを、停止中は止まったジョブをやり直す。
    queueConfirm(): void {
      dispatch({ type: 'queue-confirm' })
    },
    setPollInterval(ms: number): void {
      dispatch({ type: 'set-poll-interval', ms })
    },
    updateOscSettings(ip: string, port: number, enabled: boolean): void {
      dispatch({ type: 'update-osc-settings', ip, port, enabled })
    },
    updateJobSettings(returnToOriginOnComplete: boolean): void {
      dispatch({ type: 'update-job-settings', returnToOriginOnComplete })
    },
    /** GRBL の設定値を `$$` で読み直す(表示用。値の書き込みは行わない)。 */
    refreshGrblSettings(): void {
      dispatch({ type: 'refresh-grbl-settings' })
    },
    // 画面側の例外を Main の診断ログへ送る。長さは契約の上限に合わせて切り詰める(超えると検証で破棄される)。
    // level 'warn' は記録だけ(画面へ異常として知らせない)。
    reportClientError(source: string, message: string, stack?: string, level: 'error' | 'warn' = 'error'): void {
      dispatch({
        type: 'report-client-error',
        source: source.slice(0, 200),
        message: message.slice(0, 4000),
        stack: stack?.slice(0, 16000),
        level,
      })
    },
    revealFile(filePath: string): void {
      dispatch({ type: 'reveal-file', filePath })
    },
    acquireControl(): void {
      dispatch({ type: 'acquire-control' })
    },
    releaseControl(): void {
      dispatch({ type: 'release-control' })
    },
  }
}
