<script setup lang="ts">
/**
 * デスクトップの GRBL 設定値パネル(ビジュアライザの右に開く)。中身は GrblSettingsTable を共有する。
 * 読み込みは機械への送信なので、制御権を持つときだけ押せる。
 */
import { computed } from 'vue'
import { X } from '@lucide/vue'
import { useAppStore } from '@/stores/appStore'
import { useControl } from '@/composables/useControl'
import GrblSettingsTable from '@/components/GrblSettingsTable.vue'

defineEmits<{ close: [] }>()

const store = useAppStore()
const { canOperate } = useControl()
const canRefresh = computed(() => canOperate.value && store.connection.connected && !store.job.running)
</script>

<template>
  <div class="panel">
    <div class="header">
      <span class="title">GRBL SETTINGS · $$</span>
      <button class="headerBtn" title="閉じる" @click="$emit('close')">
        <X :size="17" :stroke-width="2" />
      </button>
    </div>
    <div class="body">
      <GrblSettingsTable :can-refresh="canRefresh" />
    </div>
  </div>
</template>

<style scoped>
.panel {
  flex: none;
  width: 360px;
  display: flex;
  flex-direction: column;
  background-color: var(--surface);
  border-left: 1px solid var(--border);
  overflow: hidden;
}
.header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 32px;
  padding: 0 8px 0 14px;
  border-bottom: 1px solid var(--border);
}
.title {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: var(--ts);
}
.headerBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--ts);
}
.headerBtn:hover {
  color: var(--tp);
  background-color: var(--surface2);
}
.body {
  flex: 1;
  min-height: 0;
  padding: var(--space-2) 14px 0;
}
</style>
