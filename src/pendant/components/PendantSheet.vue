<script setup lang="ts">
/**
 * 下から出る確認シート(ペンダントUI仕様 §5.2)。
 * 取り消せない操作・機械が動き出す操作は必ずこれを経由する(開始 / 原点設定 / 原点へ戻る)。
 *
 * 作法はシート側で固定する: 背景タップとスワイプダウンでキャンセル、実行系は右・アクセント色。
 * 位置を操作ごとに変えないことで、押し間違いの余地を減らす。
 */
import { ref } from 'vue'

defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()

const SWIPE_CLOSE_PX = 60
const dragY = ref(0)
let startY: number | null = null

function onPointerDown(event: PointerEvent): void {
  startY = event.clientY
}

function onPointerMove(event: PointerEvent): void {
  if (startY === null) return
  dragY.value = Math.max(0, event.clientY - startY)
}

function onPointerUp(): void {
  if (startY !== null && dragY.value > SWIPE_CLOSE_PX) emit('close')
  startY = null
  dragY.value = 0
}
</script>

<template>
  <Transition name="sheet">
    <div v-if="open" class="backdrop" @click.self="emit('close')">
      <div class="sheet" :style="{ transform: `translateY(${dragY}px)` }">
        <div
          class="handle"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        >
          <span class="grabber" />
        </div>
        <h2 class="title">{{ title }}</h2>
        <div class="body">
          <slot />
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  background-color: rgb(0 0 0 / 45%);
}
.sheet {
  background-color: var(--surface);
  border-top-left-radius: var(--radius-lg);
  border-top-right-radius: var(--radius-lg);
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
  touch-action: none;
}
.handle {
  display: flex;
  justify-content: center;
  padding: 10px 0 6px;
}
.grabber {
  width: 40px;
  height: 4px;
  border-radius: 2px;
  background-color: var(--border);
}
.title {
  margin: 0;
  padding: 0 var(--space-4) var(--space-2);
  font-size: 16px;
  font-weight: 500;
  color: var(--tp);
}
.body {
  padding: 0 var(--space-4);
}
.sheet-enter-active,
.sheet-leave-active {
  transition: opacity 0.15s ease;
}
.sheet-enter-active .sheet,
.sheet-leave-active .sheet {
  transition: transform 0.18s ease;
}
.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}
.sheet-enter-from .sheet,
.sheet-leave-to .sheet {
  transform: translateY(100%);
}
</style>
