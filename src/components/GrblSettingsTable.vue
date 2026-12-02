<script setup lang="ts">
/**
 * GRBL の設定値(`$$`)の一覧。デスクトップのパネルとペンダントのシートが共有する中身。
 *
 * - 値は store.grblSettings(Main の state.ts が単一保持)を読むだけ。この画面から値は書き込まない。
 * - 生データ(`$130=470.000`)を必ず残し、その横に辞書の名前と読み下しを並べる。取り違えを減らすため、
 *   辞書の言葉だけで値を見せることはしない。
 * - 名前と読み下しは shared/grblSettingsCatalog.ts(表示専用の辞書)から引く。説明はホバー(title)で出す。
 */
import { computed } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'
import type { GrblSettingEntry } from '@shared/ipcContract'
import {
  GRBL_SETTING_GROUPS,
  describeGrblSettingValue,
  getGrblSettingInfo,
  type GrblSettingGroup,
} from '@shared/grblSettingsCatalog'

const props = defineProps<{
  /** 読み込みボタンを押せるか。判定は呼び出し側(デスクトップは制御権、ペンダントは usePendantGate)が持つ。 */
  canRefresh: boolean
}>()

const store = useAppStore()
const ipc = useIpc()

interface Row {
  entry: GrblSettingEntry
  raw: string
  name: string
  description: string
  value: string
  reading?: string
  known: boolean
}

function toRow(entry: GrblSettingEntry): Row {
  const info = getGrblSettingInfo(entry.id)
  const unit = info?.unit && info.kind === 'number' ? ` ${info.unit}` : ''
  return {
    entry,
    raw: `$${entry.id}=${entry.value}`,
    name: info?.name ?? '辞書にない設定',
    description: info?.description ?? 'この番号は GRBL 1.1 の辞書にありません(拡張版の設定の可能性があります)',
    value: `${entry.value}${unit}`,
    reading: describeGrblSettingValue(entry.id, entry.value),
    known: !!info,
  }
}

const groups = computed(() => {
  const byGroup = new Map<GrblSettingGroup, Row[]>()
  for (const entry of store.grblSettings.entries) {
    const group = getGrblSettingInfo(entry.id)?.group ?? 'other'
    const rows = byGroup.get(group) ?? []
    rows.push(toRow(entry))
    byGroup.set(group, rows)
  }
  return GRBL_SETTING_GROUPS.map((g) => ({ ...g, rows: byGroup.get(g.id) ?? [] })).filter((g) => g.rows.length > 0)
})

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

const statusText = computed(() => {
  const s = store.grblSettings
  if (s.loading) return '読み込み中…'
  if (!store.connection.connected) return '未接続'
  if (s.fetchedAt === null) return '未取得'
  return `${formatTime(s.fetchedAt)} に取得 · ${s.entries.length} 項目`
})
</script>

<template>
  <div class="grblSettings">
    <div class="toolbar">
      <span class="status">{{ statusText }}</span>
      <span v-if="store.grblSettings.lastErrorCode !== null" class="error">
        読み込みに失敗(error:{{ store.grblSettings.lastErrorCode }})
      </span>
      <button
        class="refresh"
        :class="{ spinning: store.grblSettings.loading }"
        :disabled="!props.canRefresh || store.grblSettings.loading"
        title="$$ を送って読み直す"
        @click="ipc.refreshGrblSettings()"
      >
        <RefreshCw :size="14" :stroke-width="1.75" />
        <span>$$ 読み込み</span>
      </button>
    </div>

    <div class="scroll">
      <p v-if="groups.length === 0" class="empty">
        {{ store.connection.connected ? '「$$ 読み込み」で GRBL の設定値を取得します' : 'GRBL に接続すると設定値を取得します' }}
      </p>
      <table v-else class="table">
        <template v-for="group in groups" :key="group.id">
          <tbody>
            <tr class="groupRow">
              <th colspan="3" scope="colgroup">{{ group.label }}</th>
            </tr>
            <tr
              v-for="row in group.rows"
              :key="row.entry.id"
              class="row"
              :class="{ unknown: !row.known, edited: row.entry.source === 'console' }"
            >
              <td class="raw">{{ row.raw }}</td>
              <td class="name" :title="row.description">
                {{ row.name }}
                <span v-if="row.entry.source === 'console'" class="badge" :title="`${formatTime(row.entry.updatedAt)} にコンソールで変更(GRBL からの読み直しではない)`">
                  コンソールで変更
                </span>
              </td>
              <td class="value">
                <span v-if="row.reading" class="reading">{{ row.reading }}</span>
                <span v-else>{{ row.value }}</span>
              </td>
            </tr>
          </tbody>
        </template>
      </table>
    </div>
  </div>
</template>

<style scoped>
.grblSettings {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}
.toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
}
.status {
  font-size: 12px;
  color: var(--ts);
}
.error {
  font-size: 12px;
  color: var(--danger);
}
.refresh {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background-color: var(--surface2);
  color: var(--tp);
  font-family: var(--font-mono);
  font-size: 12px;
}
.refresh:disabled {
  opacity: 0.45;
}
.refresh:not(:disabled):hover {
  border-color: var(--ts);
}
@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.refresh.spinning svg {
  animation: spin 0.8s linear infinite;
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  /* ペンダントのシートは touch-action: none なので、スクロール域で縦スクロールを許し直す */
  touch-action: pan-y;
}
.empty {
  margin: var(--space-4) 0;
  font-size: 13px;
  color: var(--ts);
}
.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.groupRow th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: var(--space-3) 0 var(--space-1);
  background-color: var(--surface);
  text-align: left;
  font-size: 11px;
  font-weight: 600;
  color: var(--ts);
  border-bottom: 1px solid var(--border);
}
.row td {
  padding: 6px var(--space-2) 6px 0;
  border-bottom: 1px solid var(--border);
  vertical-align: baseline;
}
.raw {
  font-family: var(--font-mono);
  color: var(--tp);
  white-space: nowrap;
}
.name {
  color: var(--ts);
  cursor: help;
}
.value {
  text-align: right;
  font-family: var(--font-mono);
  color: var(--tp);
  white-space: nowrap;
  padding-right: 0 !important;
}
.reading {
  font-family: var(--font-sans);
}
.row.unknown .name {
  font-style: italic;
}
.badge {
  display: inline-block;
  margin-left: var(--space-1);
  padding: 0 5px;
  border: 1px solid var(--warning);
  border-radius: var(--radius-sm);
  font-size: 10px;
  line-height: 16px;
  color: var(--warning);
  white-space: nowrap;
}
.row.edited .raw {
  color: var(--warning);
}
</style>
