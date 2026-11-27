/**
 * 診断ログの案内(保存先・最後の異常)と、「どこまで確認したか」の表示設定を扱う。
 *
 * - 異常の記録そのもの(件数・最後の異常)は Main の AppState.diagnostics が唯一の情報源。ここは読むだけ。
 * - 「確認済みの時刻」はこの端末だけの表示設定(CLAUDE.md の Display settings の条件をすべて満たす:
 *   Main の挙動に影響せず、AppState にも載らず、Renderer 内だけで使う)。localStorage を触るのはこのファイルだけ。
 */
import { computed, ref } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from './useIpc'

const SEEN_KEY = 'display.diagnosticsSeenAt'

function loadSeenAt(): number {
  try {
    const n = Number(localStorage.getItem(SEEN_KEY))
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

// 全コンポーネントで共有する(ツールバーの印と設定画面の確認操作を連動させるため)。
const seenAt = ref(loadSeenAt())
const downloading = ref(false)
const downloadError = ref<string | null>(null)

function timestampForFileName(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

export function useDiagnostics() {
  const store = useAppStore()
  const ipc = useIpc()

  const isRemote = computed(() => window.api.mode === 'remote')
  const logPath = computed(() => store.diagnostics.logPath)
  const lastIncident = computed(() => store.diagnostics.lastIncident)
  const incidentCount = computed(() => store.diagnostics.incidentCount)
  /** まだ確認していない異常の記録があるか(ツールバー/メニューの印に使う)。 */
  const hasUnseen = computed(() => (lastIncident.value?.at ?? 0) > seenAt.value)

  /** 最後の異常まで確認済みにする(設定画面・メニューを開いたときに呼ぶ)。 */
  function acknowledge(): void {
    const at = lastIncident.value?.at
    if (at === undefined || at <= seenAt.value) return
    seenAt.value = at
    try {
      localStorage.setItem(SEEN_KEY, String(at))
    } catch {
      // 保存できない環境では、この画面を開いている間だけ確認済みになる
    }
  }

  /** Electron: Finder でログファイルの場所を開く。 */
  function reveal(): void {
    if (logPath.value) ipc.revealFile(logPath.value)
  }

  /** ログの末尾(最大 2MB)を Main から取得し、この端末へファイルとして保存する。 */
  async function download(): Promise<void> {
    if (downloading.value) return
    downloading.value = true
    downloadError.value = null
    try {
      const content = await ipc.getDiagnosticLog()
      const header = content.truncated ? '(サイズ上限のため古い部分を省略しています)\n' : ''
      const blob = new Blob([header + content.text], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `gcode-tracer-${timestampForFileName(new Date())}.log`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      downloadError.value = err instanceof Error ? err.message : String(err)
    } finally {
      downloading.value = false
    }
  }

  return {
    isRemote,
    logPath,
    lastIncident,
    incidentCount,
    hasUnseen,
    acknowledge,
    reveal,
    download,
    downloading,
    downloadError,
  }
}
