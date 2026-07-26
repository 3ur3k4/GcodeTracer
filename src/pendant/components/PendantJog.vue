<script setup lang="ts">
/**
 * ジョグ帯(ペンダントUI仕様 §4.5)。
 *
 * 既存の jog メッセージをそのまま送る(Main 側は無改造 / 設計書 §14.5)。1 タップ = 1 ステップで、
 * 押している間だけ動く連続ジョグは対象外。
 *
 * レイアウトは 5 列 × 3 行の単一グリッド:
 *   左列 = 原点へ戻る / 原点設定 / ステップサイズ、中央 3 列 = XY パッド、右列 = Z。
 * 原点行とステップ行を独立させず左列へ畳むことで、中央帯(軌跡・現在行)に 2 行分の高さを渡す。
 *
 * 方向パッドの中央には操作を置かない(親指が最も置かれやすい位置に機械が動く操作を置かない)。
 * 原点系の 2 操作はシート経由の 2 段階とする。
 */
import { useIpc } from '@/composables/useIpc'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { usePendantSettings } from '@/pendant/composables/usePendantSettings'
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

const emit = defineEmits<{
  'request-set-origin': []
  'request-goto-origin': []
  'request-step': []
}>()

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
    <!-- 1行目: 原点へ戻る / ↖ ↑ ↗ / Z+ -->
    <button class="cell action" :disabled="!gate.canGotoOrigin.value" @click="emit('request-goto-origin')">
      <Home :size="20" :stroke-width="1.75" />
      <span class="cellLabel">原点へ</span>
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="左上" @click="jog(-1, 1, 0)">
      <ArrowUpLeft :size="24" :stroke-width="1.75" />
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="上 (Y+)" @click="jog(0, 1, 0)">
      <ArrowUp :size="24" :stroke-width="1.75" />
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="右上" @click="jog(1, 1, 0)">
      <ArrowUpRight :size="24" :stroke-width="1.75" />
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="Z+" @click="jog(0, 0, 1)">
      <ChevronUp :size="24" :stroke-width="1.75" />
    </button>

    <!-- 2行目: 原点設定 / ← · → / Z ラベル -->
    <button class="cell action" :disabled="!gate.canSetOrigin.value" @click="emit('request-set-origin')">
      <Crosshair :size="20" :stroke-width="1.75" />
      <span class="cellLabel">原点設定</span>
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="左 (X-)" @click="jog(-1, 0, 0)">
      <ArrowLeft :size="24" :stroke-width="1.75" />
    </button>
    <!-- 中央は表示のみ。操作は持たせない(§4.5) -->
    <span class="cell center" aria-hidden="true"><Target :size="18" :stroke-width="1.5" /></span>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="右 (X+)" @click="jog(1, 0, 0)">
      <ArrowRight :size="24" :stroke-width="1.75" />
    </button>
    <span class="cell zLabel" aria-hidden="true">Z</span>

    <!-- 3行目: ステップサイズ / ↙ ↓ ↘ / Z- -->
    <button class="cell step" @click="emit('request-step')">
      <span class="stepValue">{{ jogStep }}</span>
      <span class="cellLabel">mm</span>
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="左下" @click="jog(-1, -1, 0)">
      <ArrowDownLeft :size="24" :stroke-width="1.75" />
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="下 (Y-)" @click="jog(0, -1, 0)">
      <ArrowDown :size="24" :stroke-width="1.75" />
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="右下" @click="jog(1, -1, 0)">
      <ArrowDownRight :size="24" :stroke-width="1.75" />
    </button>
    <button class="cell pad" :disabled="!gate.canJog.value" aria-label="Z-" @click="jog(0, 0, -1)">
      <ChevronDown :size="24" :stroke-width="1.75" />
    </button>
  </div>
</template>

<style scoped>
.jog {
  flex: none;
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom));
  background-color: var(--surface);
}
.cell {
  min-height: 64px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background-color: transparent;
  color: var(--tp);
  touch-action: manipulation;
}
.cell:disabled {
  opacity: 0.3;
}
/* 方向キーは面で押せるように塗り、押下で色が変わる */
.cell.pad {
  background-color: var(--surface2);
}
.cell.pad:active:not(:disabled) {
  background-color: var(--accent);
  border-color: var(--accent);
  color: var(--surface);
}
.cell.action:active:not(:disabled),
.cell.step:active {
  background-color: var(--surface2);
}
/* 中央と Z ラベルは表示のみ。枠を持たせない */
.cell.center,
.cell.zLabel {
  border-color: transparent;
  color: var(--ts);
}
.zLabel {
  font-family: var(--font-mono);
  font-size: 13px;
}
.cellLabel {
  font-size: 10px;
  color: var(--ts);
  white-space: nowrap;
}
.stepValue {
  font-family: var(--font-mono);
  font-size: 18px;
  color: var(--accent);
}
</style>
