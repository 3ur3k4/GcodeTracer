<script setup lang="ts">
/**
 * 表示専用の Visualizer(ペンダントUI仕様 §4.2)。
 *
 * ズーム・パン・用紙ガイド・プレビュー再生・キャリブレーションは載せない。表示は「全体が収まる」
 * 固定ビューのみで、操作は一切受け付けない。描画は src/lib/toolPathRenderer.ts をデスクトップと
 * 共有する(§6.1)。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useGcodeFileStore } from '@/stores/gcodeFileStore'
import {
  computeFitView,
  drawGrid,
  drawMachineMarker,
  drawToolPath,
  type View,
} from '@/lib/toolPathRenderer'

const PADDING_PX = 16
const MIN_GRID_PX = 48
const EMPTY_SCALE = 2

const store = useAppStore()
const gcodeFile = useGcodeFileStore()

const canvasRef = ref<HTMLCanvasElement | null>(null)
const containerRef = ref<HTMLDivElement | null>(null)
let view: View = { scale: EMPTY_SCALE, offsetX: 0, offsetY: 0 }
let resizeObserver: ResizeObserver | null = null
const darkModeQuery = window.matchMedia('(prefers-color-scheme: dark)')

function token(name: string): string {
  const canvas = canvasRef.value
  if (!canvas) return '#000000'
  return getComputedStyle(canvas).getPropertyValue(name).trim()
}

function draw(): void {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  const size = { width: canvas.clientWidth, height: canvas.clientHeight }
  ctx.clearRect(0, 0, size.width, size.height)

  // 目盛りラベルは付けない(小画面では情報量過多になるため / §4.2)
  drawGrid(
    ctx,
    size,
    view,
    { axis: token('--border'), minor: token('--grid-line'), label: token('--ts') },
    { minGridPx: MIN_GRID_PX },
  )
  drawToolPath(
    ctx,
    view,
    gcodeFile.toolPath.segments,
    { cut: token('--accent'), rapid: token('--rapid-path') },
    { currentLine: store.job.currentLine, emphasis: 'job' },
  )
  drawMachineMarker(ctx, view, store.grbl.wpos, token('--danger'))
}

function fitAndDraw(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  view = computeFitView(
    { width: canvas.clientWidth, height: canvas.clientHeight },
    gcodeFile.toolPath,
    { padding: PADDING_PX, emptyScale: EMPTY_SCALE },
  )
  draw()
}

function resizeCanvas(): void {
  const canvas = canvasRef.value
  const container = containerRef.value
  if (!canvas || !container) return
  const dpr = window.devicePixelRatio || 1
  const cssW = container.clientWidth
  const cssH = container.clientHeight
  canvas.width = cssW * dpr
  canvas.height = cssH * dpr
  canvas.style.width = `${cssW}px`
  canvas.style.height = `${cssH}px`
  canvas.getContext('2d')?.scale(dpr, dpr)
  fitAndDraw()
}

watch(() => gcodeFile.toolPath, fitAndDraw)
// wpos 参照の差し替えではなく実際の値変化・進捗変化のみで再描画する
watch(() => `${store.grbl.wpos.x},${store.grbl.wpos.y},${store.job.currentLine}`, draw)

onMounted(() => {
  resizeObserver = new ResizeObserver(resizeCanvas)
  if (containerRef.value) resizeObserver.observe(containerRef.value)
  darkModeQuery.addEventListener('change', draw)
  resizeCanvas()
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  darkModeQuery.removeEventListener('change', draw)
})
</script>

<template>
  <div ref="containerRef" class="container">
    <canvas ref="canvasRef" class="canvas" />
  </div>
</template>

<style scoped>
.container {
  flex: 1;
  min-height: 0;
  position: relative;
  background-color: var(--bg);
}
.canvas {
  display: block;
  /* 表示専用。スクロール・ズームのジェスチャを奪わない */
  pointer-events: none;
}
</style>
