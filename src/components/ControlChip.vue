<script setup lang="ts">
/**
 * リモート運用時の制御権 UI(設計書 §8)。Electron(単一ローカル利用)では isRemote=false のため表示されない。
 * - サーバ未接続: 再接続中の表示(操作は届かない)
 * - 自分が制御中: 「制御中」+ 解放ボタン
 * - 制御権が空き: 「制御権を取得」ボタン
 * - 他クライアントが制御中: 閲覧専用の表示
 */
import { useControl } from '@/composables/useControl'

const control = useControl()
</script>

<template>
  <div v-if="control.isRemote.value" class="controlChip">
    <template v-if="!control.linkConnected.value">
      <span class="dot offline" />
      <span class="label muted">サーバ未接続(再接続中…)</span>
    </template>
    <template v-else-if="control.iAmController.value">
      <span class="dot active" />
      <span class="label">制御中</span>
      <button class="chipButton" @click="control.release()">解放</button>
    </template>
    <template v-else-if="control.controlAvailable.value">
      <span class="dot" />
      <span class="label muted">閲覧のみ</span>
      <button class="chipButton primary" @click="control.acquire()">制御権を取得</button>
    </template>
    <template v-else>
      <span class="dot busy" />
      <span class="label muted">他クライアントが制御中(閲覧のみ)</span>
    </template>
  </div>
</template>

<style scoped>
.controlChip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  -webkit-app-region: no-drag;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--ts);
}
.dot.active {
  background-color: var(--accent);
}
.dot.busy {
  background-color: var(--warning);
}
.dot.offline {
  background-color: var(--danger);
}
.label {
  font-size: 12px;
  color: var(--tp);
  white-space: nowrap;
}
.label.muted {
  color: var(--ts);
}
.chipButton {
  font-size: 12px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background-color: transparent;
  color: var(--tp);
  cursor: pointer;
  white-space: nowrap;
}
.chipButton:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.chipButton.primary {
  border-color: var(--accent);
  color: var(--accent);
}
</style>
