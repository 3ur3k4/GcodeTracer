/**
 * 画面側(Vue コンポーネント・イベントハンドラ・Promise)で起きた未捕捉の例外を Main の診断ログへ送る。
 * ブラウザ(リモート)では開発者ツールを開かない限り例外が見えないため、原因追跡の手掛かりを Main に残す。
 * 送信は useIpc 経由のみ(window.api を直接呼ばない)。
 */
import type { App } from 'vue'
import { useIpc } from './useIpc'

function describe(value: unknown): { message: string; stack?: string } {
  if (value instanceof Error) return { message: `${value.name}: ${value.message}`, stack: value.stack }
  if (typeof value === 'string') return { message: value }
  try {
    return { message: JSON.stringify(value) }
  } catch {
    return { message: String(value) }
  }
}

/**
 * 画面側で握りつぶしてよいが痕跡は残したいエラー(取得の失敗を次回に再試行する等)を記録する。
 * 異常としては知らせない(記録のみ)。
 */
export function reportClientWarning(source: string, value: unknown): void {
  try {
    const { message, stack } = describe(value)
    useIpc().reportClientError(`${source} @ ${window.location.pathname}`, message, stack, 'warn')
  } catch {
    // 報告できなくても画面の動作には影響させない
  }
}

export function installErrorReporting(app: App, view: string): void {
  const ipc = useIpc()
  let reporting = false

  const report = (kind: string, value: unknown, extra?: string): void => {
    // 報告処理そのものが例外を投げても、再び報告しようとして無限に連鎖させない。
    if (reporting) return
    reporting = true
    try {
      const { message, stack } = describe(value)
      const source = `${view} ${kind}${extra ? ` / ${extra}` : ''} @ ${window.location.pathname}`
      ipc.reportClientError(source, message, stack)
    } catch {
      // 報告できない(接続断など)。画面の動作には影響させない。
    } finally {
      reporting = false
    }
  }

  app.config.errorHandler = (err, _instance, info) => {
    console.error(err)
    report('vue', err, info)
  }
  window.addEventListener('error', (event) => report('window.error', event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => report('unhandledrejection', event.reason))
}
