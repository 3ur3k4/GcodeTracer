<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'
import { useControl } from '@/composables/useControl'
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
} from '@lucide/vue'
import AppTooltip from '@/components/AppTooltip.vue'

const store = useAppStore()
const ipc = useIpc()
const { canOperate } = useControl()

const STEP_SIZES = [0.1, 1, 10, 100]
const stepSize = ref(1)
const customStepInput = ref('')
const isCustom = ref(false)

// ステップ量の選択は XY パッド中央のマスから開くパネルで行う。
const stepPickerOpen = ref(false)
const xyPadRef = ref<HTMLElement | null>(null)
const customInputRef = ref<HTMLInputElement | null>(null)

function selectPreset(size: number): void {
  stepSize.value = size
  isCustom.value = false
  customStepInput.value = ''
  stepPickerOpen.value = false
}

function applyCustomStep(): void {
  const val = parseFloat(customStepInput.value)
  if (val > 0) {
    stepSize.value = val
    isCustom.value = true
    stepPickerOpen.value = false
  }
}

function toggleStepPicker(): void {
  stepPickerOpen.value = !stepPickerOpen.value
}

function onDocumentPointerDown(e: PointerEvent): void {
  if (xyPadRef.value && !xyPadRef.value.contains(e.target as Node)) stepPickerOpen.value = false
}

function onDocumentKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') stepPickerOpen.value = false
}

watch(stepPickerOpen, async (open) => {
  if (open) {
    document.addEventListener('pointerdown', onDocumentPointerDown)
    document.addEventListener('keydown', onDocumentKeydown)
    if (isCustom.value) {
      await nextTick()
      customInputRef.value?.focus()
    }
  } else {
    document.removeEventListener('pointerdown', onDocumentPointerDown)
    document.removeEventListener('keydown', onDocumentKeydown)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})

const jogDisabled = computed(
  () => !canOperate.value || !store.connection.connected || store.grbl.machineState === 'Alarm',
)

function jog(x: number, y: number, z: number): void {
  if (jogDisabled.value) return
  ipc.jog(x, y, z, stepSize.value)
}
</script>

<template>
  <div class="section">
    <div class="pads">
      <div ref="xyPadRef" class="xyPad">
        <AppTooltip :text="`X-${stepSize} Y+${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="左上" @click="jog(-1, 1, 0)"><ArrowUpLeft :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <AppTooltip :text="`Y+${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="上" @click="jog(0, 1, 0)"><ArrowUp :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <AppTooltip :text="`X+${stepSize} Y+${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="右上" @click="jog(1, 1, 0)"><ArrowUpRight :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <AppTooltip :text="`X-${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="左" @click="jog(-1, 0, 0)"><ArrowLeft :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <!-- ジョグできない状態でもステップ量は選べるよう、中央のマスは無効化しない。 -->
        <AppTooltip text="ステップ量を変更">
          <button
            class="btn large stepToggle"
            :class="{ selected: stepPickerOpen }"
            :aria-expanded="stepPickerOpen"
            :aria-label="`ステップ量 ${stepSize} mm(クリックで変更)`"
            @click="toggleStepPicker"
          >
            <span class="stepValue">{{ stepSize }}</span>
            <span class="stepUnit">mm</span>
          </button>
        </AppTooltip>
        <AppTooltip :text="`X+${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="右" @click="jog(1, 0, 0)"><ArrowRight :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <AppTooltip :text="`X-${stepSize} Y-${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="左下" @click="jog(-1, -1, 0)"><ArrowDownLeft :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <AppTooltip :text="`Y-${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="下" @click="jog(0, -1, 0)"><ArrowDown :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <AppTooltip :text="`X+${stepSize} Y-${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="右下" @click="jog(1, -1, 0)"><ArrowDownRight :size="20" :stroke-width="1.5" /></button></AppTooltip>

        <!-- ステップ量の選択パネル。中央の列に重ねて縦 1 列で開く。 -->
        <div v-if="stepPickerOpen" class="stepPicker" role="dialog" aria-label="ステップ量 (mm)">
          <button
            v-for="size in STEP_SIZES"
            :key="size"
            class="btn presetButton"
            :class="{ selected: !isCustom && stepSize === size }"
            @click="selectPreset(size)"
          >
            {{ size }}
          </button>
          <input
            ref="customInputRef"
            v-model="customStepInput"
            class="btn customInput"
            :class="{ selected: isCustom }"
            type="number"
            min="0.001"
            step="any"
            placeholder="…"
            aria-label="任意のステップ量 (mm)"
            @change="applyCustomStep"
            @keydown.enter="applyCustomStep"
          />
        </div>
      </div>
      <div class="zPad">
        <AppTooltip :text="`Z+${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="Z+" @click="jog(0, 0, 1)"><ChevronUp :size="20" :stroke-width="1.5" /></button></AppTooltip>
        <span class="zLabel" :class="{ disabled: jogDisabled }" aria-hidden="true">Z</span>
        <AppTooltip :text="`Z-${stepSize}`"><button class="btn large padButton" :disabled="jogDisabled" aria-label="Z-" @click="jog(0, 0, -1)"><ChevronDown :size="20" :stroke-width="1.5" /></button></AppTooltip>
      </div>
    </div>

    <div class="actionRow">
      <AppTooltip text="ワークゼロへ移動" sub="G0 X0 Y0">
        <button class="btn large actionButton" :disabled="!canOperate || !store.connection.connected" aria-label="ワークゼロへ移動" @click="ipc.gotoWorkZero()">
          <Crosshair :size="20" :stroke-width="1.5" />
          <span class="actionLabel">Work Zero</span>
        </button>
      </AppTooltip>
    </div>
  </div>
</template>

<style scoped>
.section {
  /* 上の余白は境界線を挟んだ座標側の下の余白、左右の余白と同じ 10px にそろえる */
  padding: 10px 10px 8px;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.pads {
  /* 上の WPos リセット行(X=0 / Y=0 / Z=0 / All)と同じ 4 等分・4px 間隔にして、
     XY パッドの各列と Z 列の幅、列の境目をそろえる。 */
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  align-items: center;
}
.xyPad {
  position: relative;
  grid-column: span 3;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
}
.zPad {
  display: grid;
  grid-template-rows: repeat(3, 1fr);
  gap: 4px;
  align-self: stretch;
}
.zLabel {
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--ts);
}
.zLabel.disabled {
  opacity: var(--disabled-opacity);
}
.padButton {
  width: 100%;
  aspect-ratio: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}
.stepToggle {
  width: 100%;
  aspect-ratio: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  /* 押すとパネルが開くマスであることを点線で示す(色は共通の .btn のまま) */
  border-style: dashed;
}
.stepValue {
  color: var(--tp);
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1;
}
.stepUnit {
  font-size: 9px;
  line-height: 1;
  color: var(--ts);
}
.stepPicker {
  position: absolute;
  top: 50%;
  left: 50%;
  /* 中央の列(1 マス分)より左右に少しだけ張り出す幅 */
  width: calc((100% - 8px) / 3 + 8px);
  transform: translate(-50%, -50%);
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 3px;
  /* 内側のボタンと角の丸みが同心になるよう、内側の R に padding + 枠線の幅を足す */
  border-radius: calc(var(--radius-sm) + 4px);
  border: 1px solid var(--border);
  background-color: var(--surface);
}
.presetButton,
.customInput {
  /* 5 つ並べたパネルの高さが XY パッドの高さ(3 マス分)に収まる最大値 */
  height: 27px;
  padding: 0;
  font-family: var(--font-mono);
  font-size: 11px;
}
.customInput {
  min-width: 0;
  text-align: center;
}
.customInput::-webkit-inner-spin-button,
.customInput::-webkit-outer-spin-button {
  -webkit-appearance: none;
}
.actionRow {
  display: flex;
  gap: 4px;
}
.actionButton {
  flex: 1;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}
.actionLabel {
  font-size: 11px;
}
</style>
