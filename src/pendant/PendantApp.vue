<script setup lang="ts">
/**
 * ペンダントのルートコンポーネント(ペンダントUI仕様 §2.1)。
 * 上=読むもの / 中=軌跡・現在行 / 下=親指で触るもの、の 3 帯構成。
 *
 * ここが持つのは帯の組み立てと、確認シート・未接続オーバーレイ・制御権の自動解放。
 * 操作可否の判定は usePendantGate に、描画は toolPathRenderer に委ねる。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'
import { splitGcodeLines, useGcodeFileStore } from '@/stores/gcodeFileStore'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { JOG_STEPS, usePendantSettings } from '@/pendant/composables/usePendantSettings'
import PendantHeader from '@/pendant/components/PendantHeader.vue'
import PendantAlerts from '@/pendant/components/PendantAlerts.vue'
import PendantVisualizer from '@/pendant/components/PendantVisualizer.vue'
import PendantLineContext from '@/pendant/components/PendantLineContext.vue'
import PendantJobControls from '@/pendant/components/PendantJobControls.vue'
import PendantQueueBar from '@/pendant/components/PendantQueueBar.vue'
import PendantJog from '@/pendant/components/PendantJog.vue'
import PendantSheet from '@/pendant/components/PendantSheet.vue'
import DiagnosticsPanel from '@/components/DiagnosticsPanel.vue'
import GrblSettingsTable from '@/components/GrblSettingsTable.vue'
import { useDiagnostics } from '@/composables/useDiagnostics'
import { FolderOpen, ListOrdered, Spline, WifiOff, X } from '@lucide/vue'

type SheetKind = 'menu' | 'start' | 'setOrigin' | 'gotoOrigin' | 'step' | 'queue' | 'queueConfirm' | 'grblSettings'

const store = useAppStore()
const ipc = useIpc()
const gcodeFile = useGcodeFileStore()
const gate = usePendantGate()
const { centerTab, jogStep } = usePendantSettings()

const sheet = ref<SheetKind | null>(null)
const diagnostics = useDiagnostics()
// メニューを開いた時点で未確認の異常があれば、診断ログの欄を開いた状態で見せる。
// 表示すると確認済みになり hasUnseen は false に戻るため、開閉は開いた時点の値で固定する。
const diagnosticsExpanded = ref(false)
watch(
  () => sheet.value === 'menu',
  (isMenu) => {
    if (isMenu) diagnosticsExpanded.value = diagnostics.hasUnseen.value
  },
)
const showMpos = ref(false)

let disposeInit: (() => void) | null = null

/**
 * 画面が隠れたら制御権を解放する(設計書 §14.4)。画面オフ・アプリ切替・ポケット行きで
 * 誤タッチの窓が閉じる。復帰時の自動取得はしない(再取得は明示的な 1 タップ)。
 * ジョブは止まらない — 制御権の解放は実行中ジョブに影響しない。
 */
function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden' && gate.iAmController.value) gate.release()
}

onMounted(() => {
  disposeInit = store.init()
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onUnmounted(() => {
  disposeInit?.()
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

const wposText = computed(() => ({
  x: store.grbl.wpos.x.toFixed(3),
  y: store.grbl.wpos.y.toFixed(3),
  z: store.grbl.wpos.z.toFixed(3),
}))

const fileInput = ref<HTMLInputElement | null>(null)

function openFilePicker(): void {
  if (!gate.canLoadFile.value) return
  // ファイル選択はユーザー操作の中で同期的に開く必要がある(モバイルブラウザの制約)
  fileInput.value?.click()
  closeSheet()
}

function onFileChange(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    // 選択中に他端末がジョブを開始・制御権を奪った場合はサーバ側で破棄される。表示は状態pushで戻る。
    gcodeFile.load(file.name, String(reader.result ?? ''))
    ipc.loadFile(file.name, gcodeFile.lines)
  }
  reader.readAsText(file)
}

// ---- ジョブキュー ----
const queueInput = ref<HTMLInputElement | null>(null)

function openQueuePicker(): void {
  if (!gate.canQueueEdit.value) return
  // ファイル選択はユーザー操作の中で同期的に開く(モバイルブラウザの制約)。シートは開いたままにして、追加の結果を一覧で見せる
  queueInput.value?.click()
}

function onQueueFilesChange(event: Event): void {
  const input = event.target as HTMLInputElement
  // 選んだ順に積む。読み込みは非同期なので、終わった順ではなく選択順を保つため 1 つずつ順に読む
  const files = Array.from(input.files ?? [])
  input.value = ''
  void (async () => {
    for (const file of files) {
      // 1 つ読めなくても(iOS のファイル提供元の権限切れなど)残りは積む。失敗は診断ログへ送る。
      try {
        const text = await file.text()
        ipc.queueAdd(file.name, splitGcodeLines(text))
      } catch (err) {
        ipc.reportClientError(
          'pendant:queue-add',
          `キューに積むファイルを読めませんでした(${file.name}): ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }
  })()
}

/**
 * 停止中に確認でやり直すのが原点復帰だけか。原点復帰の途中で止まったジョブは完了扱い(failed にならない)なので、
 * 停止中に failed の項目が無ければ原点復帰の途中で止まったとわかる(jobQueue.ts の stop)。
 */
const queueRetryReturnOnly = computed(
  () => store.queue.phase === 'stopped' && !store.queue.items.some((i) => i.status === 'failed'),
)

/** 確認シートに出す対象。停止中は止まったジョブ、それ以外は次の未実行のジョブ。 */
const queueTarget = computed(() => {
  const items = store.queue.items
  if (store.queue.phase === 'stopped') return items.find((i) => i.status === 'failed') ?? null
  return items.find((i) => i.status === 'pending') ?? null
})

const queueConfirmTitle = computed(() => {
  if (queueRetryReturnOnly.value) return '原点へ戻ります'
  return store.queue.phase === 'stopped' ? '止まったジョブをやり直します' : '次のジョブを開始します'
})

const QUEUE_STATUS_TEXT = { pending: '未実行', running: '実行中', done: '完了', failed: '停止' } as const

function confirmQueue(): void {
  ipc.queueConfirm()
  closeSheet()
}

function clearQueue(): void {
  ipc.queueClear()
  closeSheet()
}

function closeSheet(): void {
  sheet.value = null
}

function startJob(): void {
  // 再開ポイントはデスクトップのレンダラが保持しており、ペンダントからは参照できない。
  // 当面は先頭からの実行のみとする(ペンダントUI仕様 §5.2)。
  ipc.start(0)
  closeSheet()
}

function setOrigin(axes: Array<'X' | 'Y' | 'Z'>): void {
  for (const axis of axes) ipc.zero(axis)
  closeSheet()
}

function gotoOrigin(): void {
  ipc.gotoWorkZero()
  closeSheet()
}

function runFromMenu(action: () => void): void {
  action()
  closeSheet()
}
</script>

<template>
  <div class="pendant">
    <PendantHeader
      :show-mpos="showMpos"
      @toggle-pos="showMpos = !showMpos"
      @open-menu="sheet = 'menu'"
    />
    <PendantAlerts />

    <!--
      シリアル未接続は帯で知らせるに留め、中央領域は奪わない。表示系(軌跡・現在行・座標)は
      機械が繋がっていなくても成立するため、ロード済みファイルを隠さない(§3.3)。
    -->
    <div v-if="gate.linkConnected.value && !gate.serialConnected.value" class="statusBanner">
      シリアル未接続 — 据置き端末から接続してください
    </div>

    <section class="center">
      <!-- 登録がない状態でも「表示するものがない画面」を作らない(§2.3) -->
      <div v-if="!gate.jobLoaded.value" class="notice">
        <p class="bigCoords">
          <span v-for="(value, axis) in wposText" :key="axis" class="bigAxis">
            <span class="bigAxisName">{{ axis.toUpperCase() }}</span>{{ value }}
          </span>
        </p>
        <p class="noticeText">ファイル未登録</p>
        <button class="btn large strong loadButton" :disabled="!gate.canLoadFile.value" @click="openFilePicker">
          <FolderOpen :size="18" :stroke-width="1.75" />
          ファイルを読み込む
        </button>
      </div>
      <template v-else>
        <!--
          2 択のセグメント。選択状態が常時見えて、押せば即座に結果(下の表示)が変わるため、
          ラベル常時表示(§14.3)の例外としてアイコンのみとする。中央帯の面積を優先する。
        -->
        <div class="tabs">
          <button
            class="btn large ghost tab"
            :class="{ selected: centerTab === 'path' }"
            aria-label="軌跡"
            :aria-pressed="centerTab === 'path'"
            @click="centerTab = 'path'"
          >
            <Spline :size="18" :stroke-width="1.75" />
          </button>
          <button
            class="btn large ghost tab"
            :class="{ selected: centerTab === 'lines' }"
            aria-label="現在行"
            :aria-pressed="centerTab === 'lines'"
            @click="centerTab = 'lines'"
          >
            <ListOrdered :size="18" :stroke-width="1.75" />
          </button>
        </div>
        <PendantVisualizer v-if="centerTab === 'path'" />
        <PendantLineContext v-else />
      </template>
    </section>

    <PendantQueueBar @request-confirm="sheet = 'queueConfirm'" @open-list="sheet = 'queue'" />
    <PendantJobControls @request-start="sheet = 'start'" />
    <PendantJog
      @request-set-origin="sheet = 'setOrigin'"
      @request-goto-origin="sheet = 'gotoOrigin'"
      @request-step="sheet = 'step'"
    />

    <!-- 未接続は画面を占める警告として出す。小さなインジケータは小画面で見落とされる(§14.6) -->
    <div v-if="!gate.linkConnected.value" class="offline">
      <WifiOff :size="40" :stroke-width="1.5" />
      <p class="offlineTitle">サーバ未接続</p>
      <p class="offlineText">操作は届きません(再接続中…)</p>
    </div>

    <!--
      accept で拡張子を絞ると、iOS は .gcode/.nc などの未知の拡張子を選択不可(灰色)にしてしまう。
      テキストとして読めないファイルは行として解釈されないだけなので、絞らない。
    -->
    <input ref="fileInput" class="hiddenInput" type="file" @change="onFileChange" />
    <input ref="queueInput" class="hiddenInput" type="file" multiple @change="onQueueFilesChange" />

    <PendantSheet :open="sheet === 'menu'" title="その他の操作" @close="closeSheet">
      <div class="sheetColumn">
        <button class="btn large strong sheetButton" :disabled="!gate.canLoadFile.value" @click="openFilePicker">
          ファイルを読み込む
        </button>
        <button class="btn large strong sheetButton" @click="sheet = 'queue'">
          ジョブキュー
        </button>
        <button class="btn large strong sheetButton" :disabled="!gate.canHome.value" @click="runFromMenu(() => ipc.home())">
          ホーミング ($H)
        </button>
        <button class="btn large strong sheetButton" :disabled="!gate.canUnlock.value" @click="runFromMenu(() => ipc.unlock())">
          アンロック ($X)
        </button>
        <button
          class="btn large danger sheetButton"
          :disabled="!gate.canSoftReset.value"
          @click="runFromMenu(() => ipc.softReset())"
        >
          ソフトリセット (Ctrl-X)
        </button>
        <button class="btn large strong sheetButton" @click="sheet = 'grblSettings'">GRBL 設定値 ($$)</button>
        <details class="diagnosticsBlock" :open="diagnosticsExpanded">
          <summary class="diagnosticsSummary">
            診断ログ
            <span v-if="diagnosticsExpanded" class="diagnosticsBadge">新しい異常</span>
          </summary>
          <DiagnosticsPanel />
        </details>
        <!-- スマホでもフル UI を見たい場合の逃げ道(自動リダイレクトを抑止する / §1.1) -->
        <a class="sheetLink" href="/?desktop=1">PC 用 UI を開く</a>
      </div>
    </PendantSheet>

    <PendantSheet :open="sheet === 'grblSettings'" title="GRBL 設定値" @close="closeSheet">
      <div class="grblSettingsSheet">
        <GrblSettingsTable :can-refresh="gate.canReadSettings.value" />
      </div>
    </PendantSheet>

    <PendantSheet :open="sheet === 'start'" title="このファイルを実行します" @close="closeSheet">
      <p class="sheetInfo">
        <span class="sheetFile">{{ store.job.fileName }}</span>
        <span class="sheetMeta">{{ store.job.loadedLines.toLocaleString() }} 行 · 先頭から実行</span>
      </p>
      <div class="sheetRow">
        <button class="btn large strong sheetButton" @click="closeSheet">キャンセル</button>
        <button class="btn large primary sheetButton" @click="startJob">実行する</button>
      </div>
    </PendantSheet>

    <PendantSheet :open="sheet === 'queue'" title="ジョブキュー" @close="closeSheet">
      <p v-if="store.queue.items.length === 0" class="sheetMeta">
        キューは空です。積んだジョブは、1 本ずつ確認してから実行します
      </p>
      <ol v-else class="queueList">
        <li v-for="item in store.queue.items" :key="item.id" class="queueItem" :class="item.status">
          <span class="queueName">{{ item.fileName }}</span>
          <span class="queueMeta">{{ item.lineCount.toLocaleString() }} 行 · {{ QUEUE_STATUS_TEXT[item.status] }}</span>
          <button
            v-if="item.status === 'pending'"
            class="btn large queueRemove"
            aria-label="キューから外す"
            :disabled="!gate.canQueueEdit.value"
            @click="ipc.queueRemove(item.id)"
          >
            <X :size="18" :stroke-width="1.75" />
          </button>
        </li>
      </ol>
      <div class="sheetRow">
        <button class="btn large strong sheetButton" :disabled="!gate.canQueueEdit.value" @click="openQueuePicker">
          ファイルを追加
        </button>
        <button class="btn large danger sheetButton" :disabled="!gate.canQueueClear.value" @click="clearQueue">
          すべて消去
        </button>
      </div>
      <div class="sheetRow">
        <button class="btn large strong sheetButton wide" @click="closeSheet">閉じる</button>
      </div>
    </PendantSheet>

    <PendantSheet
      :open="sheet === 'queueConfirm'"
      :title="queueConfirmTitle"
      @close="closeSheet"
    >
      <p v-if="queueRetryReturnOnly" class="sheetMeta">
        ジョブは最後まで終わっています。原点 (X0 Y0 Z0) へ戻り終えたら、次のジョブの確認を待ちます
      </p>
      <p v-else class="sheetInfo">
        <span class="sheetFile">{{ queueTarget?.fileName }}</span>
        <span class="sheetMeta">
          {{ queueTarget?.lineCount.toLocaleString() }} 行 · 先頭から実行 · 完了後に原点 (X0 Y0 Z0) へ戻ります
        </span>
      </p>
      <p v-if="!queueRetryReturnOnly" class="sheetMeta">
        準備ができていることを確かめてから開始してください。開始の前にリセットの合図を送ります
      </p>
      <div class="sheetRow">
        <button class="btn large strong sheetButton" @click="closeSheet">キャンセル</button>
        <button class="btn large primary sheetButton" :disabled="!gate.canQueueConfirm.value" @click="confirmQueue">
          開始する
        </button>
      </div>
    </PendantSheet>

    <PendantSheet :open="sheet === 'setOrigin'" title="現在位置を原点にします" @close="closeSheet">
      <!-- どこを原点にしようとしているかが見えないまま確定させない(§5.2) -->
      <div class="sheetCoords">
        <span v-for="(value, axis) in wposText" :key="axis" class="sheetAxis">
          <span class="sheetAxisName">{{ axis.toUpperCase() }}</span>{{ value }}
        </span>
      </div>
      <div class="sheetRow">
        <button class="btn large strong sheetButton" @click="setOrigin(['X'])">X</button>
        <button class="btn large strong sheetButton" @click="setOrigin(['Y'])">Y</button>
        <button class="btn large strong sheetButton" @click="setOrigin(['Z'])">Z</button>
        <button class="btn large primary sheetButton" @click="setOrigin(['X', 'Y', 'Z'])">全て</button>
      </div>
      <!-- キャンセルは軸ボタンと行を分ける(誤って軸を押す位置に置かない) -->
      <div class="sheetRow">
        <button class="btn large strong sheetButton wide" @click="closeSheet">キャンセル</button>
      </div>
    </PendantSheet>

    <!-- ステップは機械が動く操作ではないため確認ではなく選択のみ。行き過ぎる(周回する)のを避けて直接選ばせる -->
    <PendantSheet :open="sheet === 'step'" title="ステップサイズ" @close="closeSheet">
      <div class="sheetRow">
        <button
          v-for="size in JOG_STEPS"
          :key="size"
          class="btn large strong sheetButton"
          :class="{ selected: jogStep === size }"
          @click="jogStep = size; closeSheet()"
        >
          {{ size }}
        </button>
      </div>
      <div class="sheetRow">
        <button class="btn large strong sheetButton wide" @click="closeSheet">キャンセル</button>
      </div>
    </PendantSheet>

    <PendantSheet :open="sheet === 'gotoOrigin'" title="原点 (X0 Y0 Z0) へ移動します" @close="closeSheet">
      <p class="sheetWarn">⚠ 早送りで直線移動します。経路上の障害物を確認してください</p>
      <div class="sheetRow">
        <button class="btn large strong sheetButton" @click="closeSheet">キャンセル</button>
        <button class="btn large primary sheetButton" @click="gotoOrigin">移動する</button>
      </div>
    </PendantSheet>
  </div>
</template>

<style scoped>
.pendant {
  position: relative;
  display: flex;
  flex-direction: column;
  /* モバイルブラウザの URL バー伸縮に追従させる。ページ本体はスクロールさせない */
  height: 100dvh;
  overflow: hidden;
  background-color: var(--bg);
  touch-action: manipulation;
}
.center {
  flex: 1;
  min-height: 0;
  /* キューの帯が出て高さが減っても、中身が下の操作帯に重ならないようにする */
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background-color: var(--bg);
}
.tabs {
  flex: none;
  display: flex;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-3);
}
.tab {
  /* 見た目は小さくするが、高さ 44px はタッチターゲットとして維持する(§2.2) */
  width: 52px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: manipulation;
}
.statusBanner {
  flex: none;
  padding: var(--space-2) var(--space-3);
  background-color: color-mix(in srgb, var(--warning) 14%, var(--surface));
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  color: var(--warning);
}
.notice {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-4);
  text-align: center;
}
.noticeTitle {
  margin: 0;
  font-size: 18px;
  color: var(--tp);
}
.noticeText {
  margin: 0;
  font-size: 13px;
  color: var(--ts);
}
.loadButton {
  min-height: 52px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: 0 var(--space-4);
  font-size: 15px;
  touch-action: manipulation;
}
.hiddenInput {
  display: none;
}
.bigCoords {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
}
.bigAxis {
  font-family: var(--font-mono);
  font-size: 32px;
  color: var(--tp);
}
.bigAxisName {
  margin-right: var(--space-2);
  font-size: 14px;
  color: var(--ts);
}
.offline {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  background-color: color-mix(in srgb, var(--bg) 92%, var(--danger));
  color: var(--danger);
}
.offlineTitle {
  margin: 0;
  font-size: 20px;
  font-weight: 500;
}
.offlineText {
  margin: 0;
  font-size: 14px;
  color: var(--ts);
}
.sheetColumn {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.sheetRow {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
.sheetButton {
  flex: 1;
  min-height: 52px;
  font-size: 15px;
  touch-action: manipulation;
}
.sheetButton.wide {
  flex: 1;
}
.diagnosticsBlock {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 0 var(--space-3);
}
.diagnosticsBlock[open] {
  padding-bottom: var(--space-3);
}
.diagnosticsSummary {
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: 15px;
  color: var(--tp);
  cursor: pointer;
}
.diagnosticsBadge {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background-color: var(--danger);
  color: var(--surface);
}
.sheetLink {
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--ts);
  text-decoration: none;
}
.sheetInfo {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
}
.sheetFile {
  font-family: var(--font-mono);
  font-size: 15px;
  color: var(--tp);
  overflow-wrap: anywhere;
}
.grblSettingsSheet {
  height: 70dvh;
}
.sheetMeta {
  font-size: 13px;
  color: var(--ts);
}
.sheetCoords {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.sheetAxis {
  font-family: var(--font-mono);
  font-size: 20px;
  color: var(--tp);
}
.sheetAxisName {
  margin-right: var(--space-2);
  font-size: 12px;
  color: var(--ts);
}
.queueList {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  max-height: 50dvh;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}
.queueItem {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  column-gap: var(--space-2);
  min-height: 52px;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}
.queueItem.running {
  border-color: var(--accent);
}
.queueItem.failed {
  border-color: var(--warning);
}
.queueItem.done {
  opacity: 0.5;
}
.queueName {
  grid-column: 1;
  font-family: var(--font-mono);
  font-size: 14px;
  color: var(--tp);
  overflow-wrap: anywhere;
}
.queueMeta {
  grid-column: 1;
  font-size: 12px;
  color: var(--ts);
}
.queueItem.failed .queueMeta {
  color: var(--warning);
}
.queueRemove {
  grid-column: 2;
  grid-row: 1 / span 2;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.sheetWarn {
  margin: 0;
  font-size: 13px;
  color: var(--warning);
}
</style>
