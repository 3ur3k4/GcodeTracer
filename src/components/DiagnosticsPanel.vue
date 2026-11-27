<script setup lang="ts">
/**
 * 診断ログの案内(設定画面・ペンダントのメニューで共用)。
 * 保存先、この起動以降に記録した異常の件数と最新の要約、ログを開く操作を出す。
 * 表示した時点で最新の異常を確認済みにする(ツールバー/メニューの印が消える)。
 */
import { computed, onMounted, watch } from 'vue'
import { Download, FolderOpen } from '@lucide/vue'
import { useDiagnostics } from '@/composables/useDiagnostics'

const diag = useDiagnostics()

// 開いている間に新しい異常が記録されても、見えているので確認済みとして扱う。
onMounted(diag.acknowledge)
watch(() => diag.lastIncident.value?.at, diag.acknowledge)

const lastIncidentTime = computed(() => {
  const at = diag.lastIncident.value?.at
  return at === undefined ? '' : new Date(at).toLocaleString()
})
</script>

<template>
  <div class="diagnostics">
    <div v-if="diag.lastIncident.value" class="incident">
      <span class="incidentHead">
        最後の異常 · {{ lastIncidentTime }}
        <span v-if="diag.incidentCount.value > 1" class="count">(この起動以降 {{ diag.incidentCount.value }} 件)</span>
      </span>
      <span class="incidentSummary">{{ diag.lastIncident.value.summary }}</span>
    </div>
    <span v-else class="muted">この起動以降、記録した異常はありません</span>

    <template v-if="diag.logPath.value">
      <span class="label">保存先{{ diag.isRemote.value ? '(サーバ上)' : '' }}</span>
      <code class="path">{{ diag.logPath.value }}</code>
      <button v-if="!diag.isRemote.value" class="action" @click="diag.reveal()">
        <FolderOpen :size="14" :stroke-width="1.75" />
        Finder で表示
      </button>
      <button v-else class="action" :disabled="diag.downloading.value" @click="diag.download()">
        <Download :size="14" :stroke-width="1.75" />
        {{ diag.downloading.value ? '取得中…' : 'ログをダウンロード' }}
      </button>
      <span v-if="diag.downloadError.value" class="error">取得に失敗しました: {{ diag.downloadError.value }}</span>
    </template>
    <span v-else class="muted">診断ログは出力されていません</span>
  </div>
</template>

<style scoped>
.diagnostics {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: 12px;
  color: var(--tp);
}
.incident {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-2);
  border-radius: var(--radius-sm);
  background-color: color-mix(in srgb, var(--danger) 10%, var(--surface));
}
.incidentHead {
  color: var(--danger);
  font-weight: 600;
}
.count {
  font-weight: 400;
  color: var(--ts);
}
.incidentSummary {
  word-break: break-all;
}
.label {
  margin-top: var(--space-1);
  color: var(--ts);
}
.path {
  font-family: var(--font-mono);
  font-size: 11px;
  word-break: break-all;
  user-select: text;
  color: var(--tp);
}
.muted {
  color: var(--ts);
}
.action {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: var(--space-1);
  min-height: 30px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background-color: transparent;
  color: var(--tp);
  font-size: 12px;
}
.action:hover:not(:disabled) {
  background-color: var(--surface2);
}
.action:disabled {
  opacity: 0.5;
}
.error {
  color: var(--danger);
}
</style>
