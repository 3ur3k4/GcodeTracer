<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useGcodeFileStore } from '@/stores/gcodeFileStore'
import { useIpc } from '@/composables/useIpc'
import { useControl } from '@/composables/useControl'
import { FileCode2, FolderOpen, Home, Lock, LockOpen, Pause, Play, Settings, SlidersHorizontal, Square, TriangleAlert, X } from '@lucide/vue'
import AppTooltip from '@/components/AppTooltip.vue'
import ControlChip from '@/components/ControlChip.vue'
import { useDiagnostics } from '@/composables/useDiagnostics'

defineProps<{ gcodeTextPanelOpen: boolean; grblSettingsPanelOpen: boolean; settingsOpen: boolean }>()
defineEmits<{ 'toggle-settings': []; 'toggle-gcode-panel': []; 'toggle-grbl-settings-panel': [] }>()

const isFullscreen = ref(false)
let disposeFullscreen: (() => void) | null = null
onMounted(() => {
  disposeFullscreen = window.api.onFullscreen((v) => { isFullscreen.value = v })
})
onUnmounted(() => {
  disposeFullscreen?.()
})

const store = useAppStore()
const gcodeFile = useGcodeFileStore()
const ipc = useIpc()
const control = useControl()
// リモート(ブラウザ)運用かどうか。Electron では false。
const isRemote = computed(() => control.isRemote.value)
// リモートで制御権を持たない閲覧専用クライアント・サーバ未接続時は機械操作を無効化する
// (サーバ側・wsClient 側でも破棄されるが UI で明示)。Electron では常に true。
const canOperate = control.canOperate
const fileInput = ref<HTMLInputElement | null>(null)
// 未確認の異常記録があれば設定ボタンに印を付ける(設定の「診断ログ」を開くと消える)。
const diagnostics = useDiagnostics()

// 実行可否はサーバのロード済みジョブ(job.loadedLines)で判定する。ローカルの表示用コピーではなく
// 「サーバに登録されているか」が実行の前提だから(設計書 §14.7)。
const runActive = computed(() =>
  store.connection.connected &&
  (store.job.paused || (!store.job.running && store.job.loadedLines > 0)),
)
const hasResumePoint = computed(() => gcodeFile.resumeFromLine > 0)

// ジョブが停止したとき(完走でなく途中停止)に再開ポイントを保存する
// paused=true のまま running が false になるケースに備えて paused チェックも加える
watch(
  () => store.job.running,
  (running, wasRunning) => {
    if (!running && wasRunning && !store.job.paused) {
      const stopped = store.job.currentLine
      const total = store.job.totalLines
      if (stopped > 0 && stopped < total) {
        gcodeFile.saveResumePoint(stopped)
      } else {
        gcodeFile.clearResumePoint()
      }
    }
  },
)
const pauseActive = computed(() => store.grbl.machineState === 'Run')
// ジョブキューのリセット待ち・原点復帰の間(機械は Idle のことがある)も止められるようにする(cancel がキューも止める)
const queueActive = computed(() => ['resetting', 'running', 'returning'].includes(store.queue.phase))
const stopActive = computed(
  () => store.grbl.machineState === 'Run' || store.grbl.machineState === 'Hold' || queueActive.value,
)
const isLocked = computed(() => store.grbl.machineState === 'Alarm')

const progressPercent = computed(() => {
  if (store.job.totalLines === 0) return 0
  return store.job.currentLine / store.job.totalLines
})

function openFile(): void {
  // 実行中(一時停止中を含む)の読み込みはサーバが拒否する(再開先が変わってしまうため / 設計書 §14.7)。
  // 自動キャンセルはリモートでは他クライアントのジョブを無断で消すことになるため、明示的に確認する。
  if (store.job.running) {
    if (!window.confirm('ジョブを停止して新しいファイルを読み込みますか？')) return
    ipc.cancel()
  }
  fileInput.value?.click()
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    gcodeFile.load(file.name, String(reader.result ?? ''), window.api.getPathForFile(file))
    // 実行対象としてサーバへ登録する。以後どのクライアントからでも start で開始・再開できる。
    ipc.loadFile(file.name, gcodeFile.lines)
  }
  reader.readAsText(file)
  input.value = ''
}

function discardFile(): void {
  ipc.clearFile()
  gcodeFile.clear()
}

function runOrResume(): void {
  if (!store.connection.connected) return
  if (store.job.paused) {
    ipc.resume()
  } else if (!store.job.running && store.job.loadedLines > 0) {
    // lines は送らない。サーバが保持している登録済みジョブを、指定行から開始する。
    ipc.start(gcodeFile.resumeFromLine)
  }
}

function pause(): void {
  if (!pauseActive.value) return
  ipc.pause()
}

function stop(): void {
  if (!stopActive.value) return
  ipc.cancel()
}
</script>

<template>
  <header class="toolbar">
    <span class="appName" :class="{ fullscreen: isFullscreen, remote: isRemote }">Gcode Tracer</span>
    <div class="separator" />
    <AppTooltip text="GCodeファイルを開く">
      <button class="btn large strong iconButton" aria-label="ファイルを開く" :disabled="!canOperate" @click="openFile">
        <FolderOpen :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>
    <input ref="fileInput" class="hiddenInput" type="file" accept=".gcode,.nc,.ngc,.txt" @change="onFileChange" />
    <AppTooltip text="ファイルを破棄">
      <button
        class="btn large strong iconButton"
        aria-label="ファイルを破棄"
        :disabled="store.job.loadedLines === 0 || store.job.running || !canOperate"
        @click="discardFile"
      >
        <X :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>
    <AppTooltip text="Gコードテキスト">
      <button
        class="btn large strong iconButton"
        :class="{ selected: gcodeTextPanelOpen }"
        :disabled="gcodeFile.lines.length === 0"
        aria-label="Gコードテキストパネル"
        @click="$emit('toggle-gcode-panel')"
      >
        <FileCode2 :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>

    <div class="separator" />

    <AppTooltip text="実行 / 再開">
      <button class="btn large primary iconButton" aria-label="実行" :disabled="!runActive || !canOperate" @click="runOrResume">
        <Play :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>
    <AppTooltip text="一時停止" sub="! (Feed Hold)">
      <button class="btn large strong iconButton" aria-label="一時停止" :disabled="!pauseActive || !canOperate" @click="pause">
        <Pause :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>
    <AppTooltip text="停止 (キャンセル)">
      <button class="btn large strong iconButton" aria-label="停止" :disabled="!stopActive || !canOperate" @click="stop">
        <Square :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>

    <div class="separator" />

    <AppTooltip text="ホーミング" sub="$H">
      <button class="btn large strong iconButton" :disabled="!store.connection.connected || !canOperate" aria-label="ホーミング ($H)" @click="ipc.home()">
        <Home :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>
    <AppTooltip :text="isLocked ? 'アンロック (Alarm状態を解除)' : 'ロック解除済み'" :sub="isLocked ? '$X' : undefined">
      <button
        class="btn large strong iconButton"
        :class="{ warning: isLocked }"
        :disabled="!store.connection.connected || !canOperate"
        :aria-label="isLocked ? 'アンロック ($X)' : 'ロック解除済み'"
        @click="isLocked ? ipc.unlock() : undefined"
      >
        <Lock v-if="isLocked" :size="17" :stroke-width="1.75" />
        <LockOpen v-else :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>

    <div class="separator" />

    <AppTooltip text="ソフトリセット" sub="Ctrl-X">
      <button class="btn large danger iconButton" aria-label="ソフトリセット (Ctrl-X)" :disabled="!canOperate" @click="ipc.softReset()">
        <TriangleAlert :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>

    <div class="separator" />

    <AppTooltip text="GRBL 設定値" sub="$$">
      <button
        class="btn large strong iconButton"
        :class="{ selected: grblSettingsPanelOpen }"
        aria-label="GRBL 設定値パネル"
        @click="$emit('toggle-grbl-settings-panel')"
      >
        <SlidersHorizontal :size="17" :stroke-width="1.75" />
      </button>
    </AppTooltip>

    <div class="spacer" />

    <ControlChip />

    <span v-if="hasResumePoint && !store.job.running" class="resumeLabel">
      {{ gcodeFile.resumeFromLine }}行目から再開
      <button class="btn ghost resetButton" aria-label="再開位置を解除" @click="gcodeFile.clearResumePoint()">✕</button>
    </span>

    <div v-if="store.job.running" class="progress">
      <div class="progressTrack">
        <div class="progressFill" :style="{ width: `${progressPercent * 100}%` }" />
      </div>
      <span class="progressLabel">{{ Math.round(progressPercent * 100) }}% ({{ store.job.currentLine }} / {{ store.job.totalLines }})</span>
    </div>

    <AppTooltip :text="diagnostics.hasUnseen.value ? '設定(診断ログに未確認の異常があります)' : '設定'">
      <button
        class="btn large ghost strong iconButton settingsButton"
        :class="{ selected: settingsOpen }"
        :aria-label="diagnostics.hasUnseen.value ? '設定(診断ログに未確認の異常があります)' : '設定'"
        @click="$emit('toggle-settings')"
      >
        <Settings :size="17" :stroke-width="1.75" />
        <span v-if="diagnostics.hasUnseen.value" class="unseenDot" />
      </button>
    </AppTooltip>
  </header>
</template>

<style scoped>
.toolbar {
  /* ボタンの上下の余白・ボタン同士や区切り線との間隔・右端の余白をすべてこの値にそろえる */
  --toolbar-margin: 5px;
  /* 高さは 46px(macOS のウィンドウボタン位置 trafficLightPosition と合わせてある)のまま変えない。
     ボタン + 上下の余白 + 下の境界線(1px) = 46px になるようボタンの大きさを決める。 */
  --toolbar-button: 35px;
  height: calc(var(--toolbar-button) + var(--toolbar-margin) * 2 + 1px);
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--toolbar-margin);
  padding: 0 var(--toolbar-margin) 0 0;
  background-color: var(--surface);
  border-bottom: 1px solid var(--border);
  -webkit-app-region: drag;
}
.toolbar :deep(button),
.toolbar :deep(input) {
  -webkit-app-region: no-drag;
}
.appName {
  padding-left: 90px;
  padding-right: 14px;
  font-size: 16px;
  font-weight: 400;
  color: var(--tp);
  white-space: nowrap;
  letter-spacing: 0.01em;
  font-family: var(--font-mono);
  font-style: italic;
}
/* ブラウザ(リモート)にはトラフィックライトが無いため、フルスクリーン時と同じく
   左パネル上で中央揃えにする */
.appName.fullscreen,
.appName.remote {
  padding: 0;
  /* 直後の区切り線が左パネルの右端(230px)と重なる幅: 230 - 区切り線(1px) - 間隔 */
  width: calc(230px - 1px - var(--toolbar-margin));
  text-align: center;
}
.hiddenInput {
  display: none;
}
.iconButton {
  width: var(--toolbar-button);
  height: var(--toolbar-button);
  display: flex;
  align-items: center;
  justify-content: center;
}
.unseenDot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background-color: var(--danger);
  box-shadow: 0 0 0 2px var(--surface);
}
.separator {
  width: 1px;
  /* ボタンと同じ長さにして、上下端をボタンの上下端にそろえる */
  height: var(--toolbar-button);
  background-color: var(--border);
  flex: none;
}
.spacer {
  flex: 1;
}
.resumeLabel {
  display: flex;
  align-items: center;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--warning);
}
.resetButton {
  font-size: 10px;
  padding: 0 4px;
}
.progress {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.progressTrack {
  width: 110px;
  height: 2px;
  background-color: var(--border);
}
.progressFill {
  height: 100%;
  background-color: var(--accent);
}
.progressLabel {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ts);
  white-space: nowrap;
}
.settingsButton {
  position: relative;
}
</style>
