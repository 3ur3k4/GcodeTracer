<script setup lang="ts">
/**
 * 現在行コンテキスト(ペンダントUI仕様 §4.3)。
 * G コード全文の閲覧・検索・行ジャンプは載せない。実行中の行と前後数行だけを見せる
 * (「今どこで、次に何が起きるか」が現場で分かれば足りる)。
 */
import { computed } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useGcodeFileStore } from '@/stores/gcodeFileStore'

const BEFORE = 3
const AFTER = 6

const store = useAppStore()
const gcodeFile = useGcodeFileStore()

// currentLine は「完了した行数」。次に実行される行は 0 始まりで currentLine 番目にあたる。
const rows = computed(() => {
  const lines = gcodeFile.lines
  const current = store.job.currentLine
  const from = Math.max(0, current - BEFORE)
  const to = Math.min(lines.length, current + AFTER + 1)
  const result: Array<{ index: number; text: string; state: 'done' | 'current' | 'next' }> = []
  for (let i = from; i < to; i++) {
    result.push({
      index: i,
      text: lines[i],
      state: i < current ? 'done' : i === current ? 'current' : 'next',
    })
  }
  return result
})
</script>

<template>
  <div class="context">
    <div v-for="row in rows" :key="row.index" class="row" :class="row.state">
      <span class="marker">{{ row.state === 'current' ? '▶' : '' }}</span>
      <span class="lineNo">{{ (row.index + 1).toLocaleString() }}</span>
      <span class="text">{{ row.text }}</span>
    </div>
  </div>
</template>

<style scoped>
.context {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--space-3);
  font-family: var(--font-mono);
  font-size: 14px;
  line-height: 1.9;
}
.row {
  display: flex;
  gap: var(--space-2);
  white-space: nowrap;
}
.marker {
  width: 12px;
  flex: none;
  color: var(--accent);
}
.lineNo {
  flex: none;
  min-width: 5ch;
  text-align: right;
  color: var(--ts);
  font-size: 12px;
}
.text {
  overflow: hidden;
  text-overflow: ellipsis;
}
.row.done {
  color: var(--ts);
}
.row.current {
  color: var(--accent);
  font-weight: 500;
}
.row.next {
  color: var(--tp);
}
</style>
