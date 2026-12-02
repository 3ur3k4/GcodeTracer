<script setup lang="ts">
/**
 * ジョブキューの帯。キューに何か積まれているときだけ、ジョブ制御の上に出る。
 *
 * 何本目か・今の局面と、確認を待っているときだけ大きな確認ボタンを出す。確認は機械が動き出す操作なので、
 * ここでは押されたことを親へ知らせるだけで、実行は確認シート(PendantApp)を経由する(§5.2)。
 * 局面の判定はサーバ(jobQueue.ts)が済ませており、ここは表示を選ぶだけ。
 */
import { computed } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { ListChecks, Play, RotateCcw } from '@lucide/vue'

const emit = defineEmits<{ 'request-confirm': []; 'open-list': [] }>()

const store = useAppStore()
const gate = usePendantGate()

const items = computed(() => store.queue.items)
const doneCount = computed(() => items.value.filter((i) => i.status === 'done').length)

const PHASE_TEXT: Record<string, string> = {
  idle: '空',
  ready: '開始待ち',
  resetting: 'リセットの合図を送りました。まもなく開始します',
  running: '実行中',
  returning: '完了。原点へ戻っています',
  'awaiting-confirm': '次のジョブの確認待ち',
  stopped: '停止中。状態を確認してください',
  finished: 'すべて完了。待機しています',
}
const phaseText = computed(() => PHASE_TEXT[store.queue.phase] ?? store.queue.phase)

// 確認ボタンの文言は局面で変える。stopped は「次へ進む」ではなく「止まったジョブのやり直し」。
const confirmLabel = computed(() => {
  switch (store.queue.phase) {
    case 'ready':
      return 'キューを開始'
    case 'awaiting-confirm':
      return '次のジョブへ'
    case 'stopped':
      return 'やり直す'
    default:
      return null
  }
})
</script>

<template>
  <div v-if="items.length > 0" class="queueBar" :class="{ stopped: store.queue.phase === 'stopped' }">
    <div class="summary">
      <button class="listButton" aria-label="キューの一覧" @click="emit('open-list')">
        <ListChecks :size="18" :stroke-width="1.75" />
        <span class="count">{{ doneCount }} / {{ items.length }}</span>
      </button>
      <span class="phase">{{ phaseText }}</span>
    </div>
    <button
      v-if="confirmLabel"
      class="confirmButton"
      :disabled="!gate.canQueueConfirm.value"
      @click="emit('request-confirm')"
    >
      <RotateCcw v-if="store.queue.phase === 'stopped'" :size="20" :stroke-width="2" />
      <Play v-else :size="20" :stroke-width="2" />
      <span>{{ confirmLabel }}</span>
    </button>
  </div>
</template>

<style scoped>
/* 中央帯(軌跡)の高さを奪いすぎないよう 1 行に収める。確認ボタンだけは大きく、右端(親指の位置)に置く */
.queueBar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background-color: var(--surface);
  border-top: 1px solid var(--border);
}
.queueBar.stopped {
  background-color: color-mix(in srgb, var(--warning) 12%, var(--surface));
}
.summary {
  flex: 1;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.listButton {
  flex: none;
  min-width: 44px;
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-2);
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: transparent;
  color: var(--tp);
}
.count {
  font-family: var(--font-mono);
  font-size: 13px;
}
.phase {
  min-width: 0;
  font-size: 13px;
  color: var(--ts);
}
.queueBar.stopped .phase {
  color: var(--warning);
}
.confirmButton {
  flex: none;
  min-height: 52px;
  padding: 0 var(--space-4);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  border-radius: var(--radius-md);
  border: 1px solid var(--accent);
  background-color: var(--accent);
  font-size: 15px;
  color: var(--surface);
  touch-action: manipulation;
}
.confirmButton:disabled {
  opacity: 0.3;
}
</style>
