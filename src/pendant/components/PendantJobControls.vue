<script setup lang="ts">
/**
 * ジョブ制御(ペンダントUI仕様 §4.4)。
 * 開始のみ確認シートを挟み、一時停止・停止は 1 タップ(止める操作は速い方がよい / §5.2)。
 */
import { computed } from 'vue'
import { useIpc } from '@/composables/useIpc'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { Pause, Play, Square } from '@lucide/vue'

const emit = defineEmits<{ 'request-start': [] }>()

const ipc = useIpc()
const gate = usePendantGate()

// 一時停止からの再開は 1 タップ、停止状態からの開始はシート経由。
const isResume = computed(() => gate.paused.value)
const playEnabled = computed(() => (isResume.value ? gate.canResume.value : gate.canStart.value))

function onPlay(): void {
  if (!playEnabled.value) return
  if (isResume.value) ipc.resume()
  else emit('request-start')
}
</script>

<template>
  <div class="controls">
    <button class="button play" :disabled="!playEnabled" @click="onPlay">
      <Play :size="20" :stroke-width="2" />
      <span>{{ isResume ? '再開' : '開始' }}</span>
    </button>
    <button class="button" :disabled="!gate.canPause.value" @click="ipc.pause()">
      <Pause :size="20" :stroke-width="2" />
      <span>一時停止</span>
    </button>
    <button class="button stop" :disabled="!gate.canStop.value" @click="ipc.cancel()">
      <Square :size="20" :stroke-width="2" />
      <span>停止</span>
    </button>
  </div>
</template>

<style scoped>
.controls {
  flex: none;
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background-color: var(--surface);
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.button {
  flex: 1;
  min-height: 52px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: transparent;
  font-size: 12px;
  color: var(--tp);
}
.button:active:not(:disabled) {
  background-color: var(--surface2);
}
.button:disabled {
  opacity: 0.3;
}
.button.play:not(:disabled) {
  border-color: var(--accent);
  background-color: var(--accent);
  color: var(--surface);
}
.button.stop:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}
</style>
