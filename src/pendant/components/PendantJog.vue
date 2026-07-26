<script setup lang="ts">
/**
 * ジョグ帯(ペンダントUI仕様 §4.5)。
 *
 * 既存の jog メッセージをそのまま送る(Main 側は無改造 / 設計書 §14.5)。1 タップ = 1 ステップで、
 * 押している間だけ動く連続ジョグは対象外。
 *
 * 方向パッドの中央には操作を置かない(親指が最も置かれやすい位置に機械が動く操作を置かない)。
 * 原点系の 2 操作はパッドの外に出し、どちらもシート経由の 2 段階とする。
 */
import { useIpc } from '@/composables/useIpc'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { JOG_STEPS, usePendantSettings } from '@/pendant/composables/usePendantSettings'
import {
  ArrowDown,
  ArrowDownLeft,
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Home,
  Target,
} from '@lucide/vue'

const emit = defineEmits<{ 'request-set-origin': []; 'request-goto-origin': [] }>()

const ipc = useIpc()
const gate = usePendantGate()
const { jogStep } = usePendantSettings()

function jog(x: number, y: number, z: number): void {
  if (!gate.canJog.value) return
  ipc.jog(x, y, z, jogStep.value)
}
</script>

<template>
  <div class="jog">
    <div class="pads" :class="{ disabled: !gate.canJog.value }">
      <div class="xyPad">
        <button class="padButton" aria-label="左上" @click="jog(-1, 1, 0)"><ArrowUpLeft :size="24" :stroke-width="1.75" /></button>
        <button class="padButton" aria-label="上 (Y+)" @click="jog(0, 1, 0)"><ArrowUp :size="24" :stroke-width="1.75" /></button>
        <button class="padButton" aria-label="右上" @click="jog(1, 1, 0)"><ArrowUpRight :size="24" :stroke-width="1.75" /></button>
        <button class="padButton" aria-label="左 (X-)" @click="jog(-1, 0, 0)"><ArrowLeft :size="24" :stroke-width="1.75" /></button>
        <!-- 中央は表示のみ。操作は持たせない(§4.5) -->
        <span class="padCenter" aria-hidden="true"><Target :size="20" :stroke-width="1.5" /></span>
        <button class="padButton" aria-label="右 (X+)" @click="jog(1, 0, 0)"><ArrowRight :size="24" :stroke-width="1.75" /></button>
        <button class="padButton" aria-label="左下" @click="jog(-1, -1, 0)"><ArrowDownLeft :size="24" :stroke-width="1.75" /></button>
        <button class="padButton" aria-label="下 (Y-)" @click="jog(0, -1, 0)"><ArrowDown :size="24" :stroke-width="1.75" /></button>
        <button class="padButton" aria-label="右下" @click="jog(1, -1, 0)"><ArrowDownRight :size="24" :stroke-width="1.75" /></button>
      </div>
      <div class="zPad">
        <button class="padButton" aria-label="Z+" @click="jog(0, 0, 1)"><ChevronUp :size="24" :stroke-width="1.75" /></button>
        <span class="zLabel">Z</span>
        <button class="padButton" aria-label="Z-" @click="jog(0, 0, -1)"><ChevronDown :size="24" :stroke-width="1.75" /></button>
      </div>
    </div>

    <div class="originRow">
      <button class="originButton" :disabled="!gate.canGotoOrigin.value" @click="emit('request-goto-origin')">
        <Home :size="18" :stroke-width="1.75" />
        <span>原点へ戻る</span>
      </button>
      <button class="originButton" :disabled="!gate.canSetOrigin.value" @click="emit('request-set-origin')">
        <Crosshair :size="18" :stroke-width="1.75" />
        <span>原点設定</span>
      </button>
    </div>

    <div class="stepRow">
      <button
        v-for="size in JOG_STEPS"
        :key="size"
        class="stepButton"
        :class="{ active: jogStep === size }"
        @click="jogStep = size"
      >
        {{ size }}
      </button>
      <span class="stepUnit">mm</span>
    </div>
  </div>
</template>

<style scoped>
.jog {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom));
  background-color: var(--surface);
}
.pads {
  display: flex;
  gap: var(--space-3);
}
.pads.disabled {
  opacity: 0.3;
  pointer-events: none;
}
.xyPad {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--space-2);
}
.zPad {
  flex: none;
  width: 72px;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.padButton {
  min-height: 64px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: var(--surface2);
  color: var(--tp);
  touch-action: manipulation;
}
.padButton:active {
  background-color: var(--accent);
  border-color: var(--accent);
  color: var(--surface);
}
.padCenter {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ts);
}
.zLabel {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--ts);
  text-align: center;
}
.originRow {
  display: flex;
  gap: var(--space-2);
}
.originButton {
  flex: 1;
  min-height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: transparent;
  font-size: 13px;
  color: var(--tp);
  touch-action: manipulation;
}
.originButton:active:not(:disabled) {
  background-color: var(--surface2);
}
.originButton:disabled {
  opacity: 0.3;
}
.stepRow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.stepButton {
  flex: 1;
  min-height: 44px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: transparent;
  font-family: var(--font-mono);
  font-size: 14px;
  color: var(--ts);
  touch-action: manipulation;
}
.stepButton.active {
  border-color: var(--accent);
  color: var(--accent);
}
.stepUnit {
  flex: none;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--ts);
}
</style>
