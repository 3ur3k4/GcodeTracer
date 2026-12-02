<script setup lang="ts">
/**
 * 上帯: 機械状態 + 制御権 + 座標 + 進捗(ペンダントUI仕様 §4.1)。
 * 「読むもの」の帯であり、操作は制御権チップとメニューだけに限る。
 */
import { computed } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { usePendantGate } from '@/pendant/composables/usePendantGate'
import { useDiagnostics } from '@/composables/useDiagnostics'
import { Menu } from '@lucide/vue'

defineProps<{ showMpos: boolean }>()
const emit = defineEmits<{ 'toggle-pos': []; 'open-menu': [] }>()

const store = useAppStore()
const gate = usePendantGate()
// 未確認の異常記録があればメニューボタンに印を付ける(メニューの「診断ログ」を開くと消える)。
const diagnostics = useDiagnostics()

const axes = ['x', 'y', 'z'] as const

const progressPercent = computed(() => {
  if (store.job.totalLines === 0) return 0
  return Math.round((store.job.currentLine / store.job.totalLines) * 100)
})

function fmt(n: number): string {
  return n.toFixed(3)
}
</script>

<template>
  <header class="header">
    <div class="topRow">
      <button
        class="btn large ghost strong menuButton"
        :aria-label="diagnostics.hasUnseen.value ? 'メニュー(診断ログに未確認の異常があります)' : 'メニュー'"
        @click="emit('open-menu')"
      >
        <Menu :size="22" :stroke-width="1.75" />
        <span v-if="diagnostics.hasUnseen.value" class="unseenDot" />
      </button>
      <span class="state" :class="store.grbl.machineState.toLowerCase()">{{ store.grbl.machineState }}</span>
      <span class="fileName">{{ store.job.fileName ?? 'ファイル未登録' }}</span>

      <button v-if="gate.canRelease.value" class="btn large strong controlChip" @click="gate.release()">
        <span class="heldDot" />制御中 · 解放
      </button>
      <button
        v-else-if="gate.canAcquire.value"
        class="btn large primary controlChip"
        @click="gate.acquire()"
      >
        制御権を取得
      </button>
      <span v-else class="controlChip busy">他端末が操作中</span>
    </div>

    <!-- 座標はタップで WPos / MPos を切り替える(常時両方は出さない) -->
    <button class="coords" :aria-label="showMpos ? 'MPos を表示中' : 'WPos を表示中'" @click="emit('toggle-pos')">
      <span class="posLabel">{{ showMpos ? 'MPos' : 'WPos' }}</span>
      <span v-for="axis in axes" :key="axis" class="axisCell">
        <span class="axisName">{{ axis.toUpperCase() }}</span>
        <span class="axisValue">{{ fmt(showMpos ? store.grbl.mpos[axis] : store.grbl.wpos[axis]) }}</span>
      </span>
    </button>

    <div v-if="gate.jobActive.value" class="progress">
      <div class="progressTrack">
        <div class="progressFill" :style="{ width: `${progressPercent}%` }" />
      </div>
      <span class="progressLabel">
        {{ progressPercent }}% ({{ store.job.currentLine.toLocaleString() }} / {{ store.job.totalLines.toLocaleString() }})
      </span>
    </div>
  </header>
</template>

<style scoped>
.header {
  flex: none;
  padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-3) var(--space-2);
  background-color: var(--surface);
  border-bottom: 1px solid var(--border);
}
.topRow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 44px;
}
.menuButton {
  position: relative;
  width: 44px;
  height: 44px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-left: -10px;
  touch-action: manipulation;
}
.unseenDot {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background-color: var(--danger);
  box-shadow: 0 0 0 2px var(--surface);
}
.state {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
  color: var(--state-idle);
  white-space: nowrap;
}
.state.run { color: var(--state-run); }
.state.hold { color: var(--state-hold); }
.state.alarm { color: var(--state-alarm); }
.fileName {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--ts);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.controlChip {
  flex: none;
  /* span(閲覧のみの表示)でも縦中央に揃うよう、ボタンと同じ inline-flex にする */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 var(--space-3);
  font-size: 12px;
  white-space: nowrap;
  touch-action: manipulation;
}
/* 閲覧のみの表示(ボタンではない)。ボタンと同じ形の枠だけ持たせる */
.controlChip.busy {
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  color: var(--ts);
}
/* 制御中の印。デスクトップの制御権チップと同じく緑の点で示す */
.heldDot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--accent);
}
.coords {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  width: 100%;
  margin-top: var(--space-2);
  padding: var(--space-1) 0;
  border: none;
  background-color: transparent;
  text-align: left;
}
.posLabel {
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--ts);
}
.axisCell {
  display: flex;
  align-items: baseline;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.axisName {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ts);
}
.axisValue {
  font-family: var(--font-mono);
  font-size: 24px;
  color: var(--tp);
  letter-spacing: -0.02em;
}
.progress {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.progressTrack {
  flex: 1;
  height: 3px;
  background-color: var(--border);
}
.progressFill {
  height: 100%;
  background-color: var(--accent);
}
.progressLabel {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ts);
  white-space: nowrap;
}
</style>
