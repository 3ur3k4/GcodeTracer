<script setup lang="ts">
/**
 * エラー / アラームのアラート(ペンダントUI仕様 §3.4)。
 *
 * コンソールの全ログは載せない。載せるのは `isError` の行だけで、平常時は高さを持たず、
 * 発生時のみ上部へ割り込む。エラー判定は state.ts が済ませており、ここで GRBL の応答文字列を
 * 解釈し直さない(CLAUDE.md「レンダラは GRBL 文字列をパースしない」)。
 */
import { computed, ref } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { TriangleAlert } from '@lucide/vue'

const MAX_ALERTS = 3

const store = useAppStore()
const ipc = useIpc()
const gate = usePendantGate()

const expanded = ref(false)

// 新しいものが上。表示は最新 MAX_ALERTS 件まで。
const alerts = computed(() =>
  store.console.lines.filter((line) => line.isError).slice(-MAX_ALERTS).reverse(),
)

// hasError は $X アンロック成功(Alarm から他状態への遷移)で false に戻る。そこでアラートを閉じる。
const visible = computed(() => store.console.hasError && alerts.value.length > 0)
</script>

<template>
  <div v-if="visible" class="alerts">
    <button class="list" @click="expanded = !expanded">
      <div v-for="alert in alerts" :key="alert.id" class="alert" :class="{ expanded }">
        <TriangleAlert class="icon" :size="15" :stroke-width="2" />
        <span class="text">{{ alert.text }}</span>
      </div>
    </button>
    <button v-if="gate.canUnlock.value" class="unlockButton" @click="ipc.unlock()">
      アンロック ($X)
    </button>
  </div>
</template>

<style scoped>
.alerts {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background-color: color-mix(in srgb, var(--danger) 12%, var(--surface));
  border-bottom: 1px solid var(--border);
}
.list {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0;
  border: none;
  background-color: transparent;
  text-align: left;
}
.alert {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--danger);
}
.icon {
  flex: none;
  margin-top: 2px;
}
.text {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  /* 既定は1行に省略し、タップで全文を折り返して表示する */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.alert.expanded .text {
  white-space: normal;
  overflow: visible;
}
.unlockButton {
  flex: none;
  min-height: 44px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-md);
  border: 1px solid var(--warning);
  background-color: transparent;
  font-size: 13px;
  color: var(--warning);
  white-space: nowrap;
}
</style>
