/**
 * Gコードファイルの内容を保持するRenderer専用の表示用コピー。
 *
 * 実行対象(ロード済みジョブ)の単一保持者は Main / サーバ側(electron/job/loadedJob.ts)であり、
 * ここが持つのはその「表示のためのコピー」に過ぎない(設計書 §14.7)。本文(lines)は状態pushに
 * 乗らないため、サーバのロード済みジョブが変わったら request/response(getJobLines)で取り直す。
 * これにより、ファイルを読み込んでいないクライアント(別ブラウザ・ペンダント)でも軌跡を描ける。
 *
 * toolPath/segmentLines をここで保持することで、VisualizerPanel と GcodeTextPanel が
 * 同一の計算結果を共有し、gcodeToPath の二重呼び出しを防ぐ。
 */
import { defineStore } from 'pinia'
import { reportClientWarning } from '@/composables/useErrorReporting'
import { computed, ref, watch } from 'vue'
import { gcodeToPath } from '@/lib/gcodeToPath'
import type { ToolPath } from '@/lib/gcodeToPath'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'

/** G-code の本文を行に分ける(空行は捨てる)。表示用コピーとジョブキューへの追加で同じ分け方を使う。 */
export function splitGcodeLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim().length > 0)
}

export const useGcodeFileStore = defineStore('gcodeFile', () => {
  const fileName = ref('')
  const filePath = ref('')
  const lines = ref<string[]>([])
  const resumeFromLine = ref(0)

  // プレビューモード状態 (Renderer専用・IPCに乗せない)
  const previewActive = ref(false)
  const previewLine = ref(0)

  // ツールパス (VisualizerPanel と GcodeTextPanel で共有)
  const toolPath = computed<ToolPath>(() => gcodeToPath(lines.value))

  // セグメントが存在するソース行番号の昇順リスト(重複排除済み)
  const segmentLines = computed<number[]>(() => {
    const set = new Set(toolPath.value.segments.map((s) => s.sourceLine))
    return Array.from(set).sort((a, b) => a - b)
  })

  function load(name: string, text: string, path = ''): void {
    fileName.value = name
    filePath.value = path
    lines.value = splitGcodeLines(text)
    resumeFromLine.value = 0
    previewActive.value = false
    previewLine.value = 0
  }

  function clear(): void {
    fileName.value = ''
    filePath.value = ''
    lines.value = []
    resumeFromLine.value = 0
    previewActive.value = false
    previewLine.value = 0
  }

  function saveResumePoint(line: number): void {
    resumeFromLine.value = line
  }

  function clearResumePoint(): void {
    resumeFromLine.value = 0
  }

  function togglePreview(): void {
    if (previewActive.value) {
      previewActive.value = false
    } else {
      previewLine.value = lines.value.length
      previewActive.value = true
    }
  }

  function setPreviewLine(line: number): void {
    previewLine.value = Math.max(0, Math.min(line, lines.value.length))
    previewActive.value = true
  }

  function stepNext(): void {
    const sl = segmentLines.value
    const next = sl.find((l) => l >= previewLine.value)
    previewLine.value = next !== undefined ? next + 1 : lines.value.length
  }

  // --- サーバのロード済みジョブとの同期(設計書 §14.7)-------------------------------------
  // 自分が読み込んだファイルは load() が先にローカルへ反映する(即時性のため)。ここが働くのは
  // 「別クライアントが読み込んだ/破棄した」「後から接続した(既にロード済みだった)」場合。
  //
  // サーバが load-file を拒否した場合(他クライアントが直前にジョブを開始した等)はサーバ側の
  // ロード済みジョブが変わらないため、ローカルの表示だけが一時的に食い違いうる。実行(start)は
  // 常にサーバの登録済み lines を使うため、誤ったファイルが機械へ送られることはない。
  const app = useAppStore()
  const ipc = useIpc()
  let syncing = false
  let syncPending = false

  async function syncFromServer(): Promise<void> {
    if (syncing) {
      syncPending = true
      return
    }
    syncing = true
    try {
      const job = await ipc.getJobLines()
      fileName.value = job.fileName ?? ''
      // 他クライアントが読み込んだファイルのローカル絶対パスは存在しない(Finderで開くは無効になる)。
      filePath.value = ''
      lines.value = job.lines
      resumeFromLine.value = 0
      previewActive.value = false
      previewLine.value = 0
    } catch (err) {
      // 取得に失敗しても状態pushは続くため、次にロード済みジョブが変化した時点で再試行される。
      // 異常ではないが、軌跡が出ない等の不具合を追えるよう記録だけ残す。
      reportClientWarning('gcodeFileStore.syncFromServer', err)
    } finally {
      syncing = false
      if (syncPending) {
        syncPending = false
        void syncFromServer()
      }
    }
  }

  watch(
    () => [app.job.fileName ?? '', app.job.loadedLines] as const,
    ([serverFileName, serverLineCount]) => {
      if (serverFileName === fileName.value && serverLineCount === lines.value.length) return
      void syncFromServer()
    },
    { immediate: true },
  )

  function stepPrev(): void {
    const sl = segmentLines.value
    let prev: number | undefined
    for (let i = sl.length - 1; i >= 0; i--) {
      if (sl[i] < previewLine.value) {
        prev = sl[i]
        break
      }
    }
    previewLine.value = prev !== undefined ? prev : 0
  }

  return {
    fileName,
    filePath,
    lines,
    resumeFromLine,
    previewActive,
    previewLine,
    toolPath,
    segmentLines,
    load,
    clear,
    saveResumePoint,
    clearResumePoint,
    togglePreview,
    setPreviewLine,
    stepNext,
    stepPrev,
  }
})
