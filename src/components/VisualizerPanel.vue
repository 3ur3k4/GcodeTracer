<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useGcodeFileStore } from '@/stores/gcodeFileStore'
import { BASE_PX_PER_MM, useDisplayCalibration } from '@/composables/useDisplayCalibration'
import { ChevronLeft, ChevronRight, Frame, Group, SlidersHorizontal, SquareEqual } from '@lucide/vue'
import AppSelect from '@/components/AppSelect.vue'
// 描画そのものは src/lib/toolPathRenderer.ts が持つ(ペンダントと共有 / ペンダントUI仕様 §6.1)。
// このコンポーネントが持つのは操作系(ズーム・パン・プレビュー・用紙ガイド・キャリブレーション)。
import {
  computeFitView,
  drawGrid as drawGridCore,
  drawHeadMarker,
  drawMachineMarker,
  drawToolPath,
  headPositionAt,
  toCanvas as toCanvasPoint,
  toWorld,
} from '@/lib/toolPathRenderer'

const store = useAppStore()
const gcodeFile = useGcodeFileStore()

const canvasRef = ref<HTMLCanvasElement | null>(null)
const containerRef = ref<HTMLDivElement | null>(null)

const { calibrationFactor } = useDisplayCalibration()
const effectiveActualScale = computed(() => BASE_PX_PER_MM * calibrationFactor.value)
const view = ref({ scale: BASE_PX_PER_MM * calibrationFactor.value, offsetX: 0, offsetY: 0 })
const zoomPercent = computed(() => Math.round((view.value.scale / effectiveActualScale.value) * 100))

// スライダーの v-model 用: ストアの previewLine を直接書き換える
const previewLineModel = computed({
  get: () => gcodeFile.previewLine,
  set: (v: number) => { gcodeFile.previewLine = v },
})

// プレビューヘッドの座標 (最後に完了したセグメントの終点)
const previewHeadPos = computed(
  () => headPositionAt(gcodeFile.toolPath.segments, gcodeFile.previewLine) ?? { x: 0, y: 0 },
)

const progressPercent = computed(() => {
  if (store.job.totalLines === 0) return 0
  return Math.round((store.job.currentLine / store.job.totalLines) * 100)
})

// 用紙ガイド線
interface PaperSize { label: string; w: number; h: number }
const PAPER_SIZES: PaperSize[] = [
  { label: 'なし', w: 0, h: 0 },
  { label: 'A3 (横)', w: 420, h: 297 },
  { label: 'A3 (縦)', w: 297, h: 420 },
  { label: 'A4 (横)', w: 297, h: 210 },
  { label: 'A4 (縦)', w: 210, h: 297 },
  { label: 'A5 (横)', w: 210, h: 148 },
  { label: 'A5 (縦)', w: 148, h: 210 },
  { label: 'カスタム', w: -1, h: -1 },
]
const paperOptions = PAPER_SIZES.map((p, i) => ({ value: i, label: p.label }))
const selectedPaperIdx = ref(0)
const customW = ref(200)
const customH = ref(150)

const activePaper = computed<PaperSize | null>(() => {
  const p = PAPER_SIZES[selectedPaperIdx.value]
  if (!p || p.w === 0) return null
  if (p.w === -1) return { label: 'カスタム', w: customW.value, h: customH.value }
  return p
})
const isCustomPaper = computed(() => PAPER_SIZES[selectedPaperIdx.value]?.w === -1)

const MIN_GRID_PX = 40
const PADDING_PX = 24
let dragging = false
let lastPointer = { x: 0, y: 0 }
let resizeObserver: ResizeObserver | null = null
const darkModeQuery = window.matchMedia('(prefers-color-scheme: dark)')

function token(name: string): string {
  const canvas = canvasRef.value
  if (!canvas) return '#000000'
  return getComputedStyle(canvas).getPropertyValue(name).trim()
}

function toCanvas(x: number, y: number): [number, number] {
  return toCanvasPoint(view.value, x, y)
}

function fitToView(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  // toolpath が無いときは GRBL座標系の原点(0,0)を左下に配置する(computeFitView 側の既定動作)
  view.value = computeFitView(
    { width: canvas.clientWidth, height: canvas.clientHeight },
    gcodeFile.toolPath,
    { padding: PADDING_PX, emptyScale: effectiveActualScale.value },
  )
  draw()
}

function zoomToActual(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  view.value = {
    scale: effectiveActualScale.value,
    offsetX: canvas.clientWidth / 2,
    offsetY: canvas.clientHeight / 2,
  }
  draw()
}

function drawPaperGuide(ctx: CanvasRenderingContext2D): void {
  const paper = activePaper.value
  if (!paper) return
  const [x0, y0] = toCanvas(0, 0)
  const [x1, y1] = toCanvas(paper.w, paper.h)
  ctx.save()
  ctx.strokeStyle = token('--warning')
  ctx.lineWidth = 1.5
  ctx.setLineDash([6, 4])
  ctx.globalAlpha = 0.7
  ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0))
  ctx.globalAlpha = 0.08
  ctx.fillStyle = token('--warning')
  ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0))
  ctx.setLineDash([])
  ctx.globalAlpha = 1
  ctx.restore()
}

function draw(): void {
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return

  const size = { width: canvas.clientWidth, height: canvas.clientHeight }
  ctx.clearRect(0, 0, size.width, size.height)

  drawGridCore(
    ctx,
    size,
    view.value,
    { axis: token('--border'), minor: token('--grid-line'), label: token('--ts') },
    { minGridPx: MIN_GRID_PX, labelFont: `10px ${token('--font-mono')}` },
  )
  drawPaperGuide(ctx)

  const drawColor = token('--accent')
  const isPreview = gcodeFile.previewActive

  drawToolPath(
    ctx,
    view.value,
    gcodeFile.toolPath.segments,
    { cut: drawColor, rapid: token('--rapid-path') },
    {
      currentLine: isPreview ? gcodeFile.previewLine : store.job.currentLine,
      emphasis: isPreview ? 'preview' : 'job',
    },
  )

  drawMachineMarker(ctx, view.value, store.grbl.wpos, token('--danger'))

  if (isPreview) {
    const head = headPositionAt(gcodeFile.toolPath.segments, gcodeFile.previewLine)
    if (head) drawHeadMarker(ctx, view.value, head, drawColor)
  }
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
  const ctx = canvas.getContext('2d')
  ctx?.scale(dpr, dpr)
  draw()
}

function onWheel(event: WheelEvent): void {
  event.preventDefault()
  const canvas = canvasRef.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  const mouseX = event.clientX - rect.left
  const mouseY = event.clientY - rect.top
  const zoomFactor = event.deltaY < 0 ? 1.06 : 1 / 1.06
  const world = toWorld(view.value, mouseX, mouseY)
  const newScale = view.value.scale * zoomFactor
  view.value = {
    scale: newScale,
    offsetX: mouseX - world.x * newScale,
    offsetY: mouseY + world.y * newScale,
  }
  draw()
}

function onPointerDown(event: PointerEvent): void {
  dragging = true
  lastPointer = { x: event.clientX, y: event.clientY }
}

function onPointerMove(event: PointerEvent): void {
  if (!dragging) return
  const dx = event.clientX - lastPointer.x
  const dy = event.clientY - lastPointer.y
  lastPointer = { x: event.clientX, y: event.clientY }
  view.value = { ...view.value, offsetX: view.value.offsetX + dx, offsetY: view.value.offsetY + dy }
  draw()
}

function onPointerUp(): void {
  dragging = false
}

function onDoubleClick(): void {
  fitToView()
}

watch(calibrationFactor, () => draw())

watch(() => gcodeFile.toolPath, () => {
  // previewActive/previewLine はストアの load() でリセット済み
  fitToView()
})

watch(() => gcodeFile.previewActive, () => draw())

watch(() => gcodeFile.previewLine, () => {
  if (gcodeFile.previewActive) draw()
})

// wpos参照の差し替えではなく実際の値変化・進捗変化のみで再描画する
watch(
  () => `${store.grbl.wpos.x},${store.grbl.wpos.y},${store.job.currentLine}`,
  () => draw(),
)

watch(activePaper, () => draw())

onMounted(() => {
  resizeObserver = new ResizeObserver(resizeCanvas)
  if (containerRef.value) resizeObserver.observe(containerRef.value)
  darkModeQuery.addEventListener('change', draw)
  resizeCanvas()
  fitToView()
  draw()
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  darkModeQuery.removeEventListener('change', draw)
})
</script>

<template>
  <div ref="containerRef" class="canvasContainer">
    <canvas
      ref="canvasRef"
      @wheel="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="onPointerUp"
      @dblclick="onDoubleClick"
    />
    <div class="overlay">
      <span class="overlayLabel">X</span>
      <span class="overlayValue">
        {{ (gcodeFile.previewActive ? previewHeadPos.x : store.grbl.wpos.x).toFixed(3) }}
      </span>
      <span class="overlayLabel">Y</span>
      <span class="overlayValue">
        {{ (gcodeFile.previewActive ? previewHeadPos.y : store.grbl.wpos.y).toFixed(3) }}
      </span>
      <span class="overlayLabel">Zoom</span>
      <span class="overlayValue">{{ zoomPercent }}%</span>
    </div>
    <div class="viewControls">
      <button class="viewButton iconOnly" title="ズームを100%にリセット" @click="zoomToActual">
        <SquareEqual :size="15" :stroke-width="1.75" />
      </button>
      <button class="viewButton iconOnly" title="ファイルの描画範囲にフィット (ダブルクリックでも可)" @click="fitToView">
        <Group :size="15" :stroke-width="1.75" />
      </button>
      <button
        v-if="gcodeFile.lines.length > 0"
        class="viewButton iconOnly"
        :class="{ active: gcodeFile.previewActive }"
        title="軌跡プレビュー (もう一度押すと解除)"
        @click="gcodeFile.togglePreview"
      >
        <SlidersHorizontal :size="15" :stroke-width="1.75" />
      </button>
      <div class="paperControl">
        <Frame :size="14" :stroke-width="1.75" class="paperIcon" />
        <AppSelect v-model="selectedPaperIdx" :options="paperOptions" class="paperSelect" />
        <template v-if="isCustomPaper">
          <input v-model.number="customW" class="customSizeInput" type="number" min="1" step="1" @change="draw" />
          <span class="customSizeX">×</span>
          <input v-model.number="customH" class="customSizeInput" type="number" min="1" step="1" @change="draw" />
          <span class="customSizeUnit">mm</span>
        </template>
      </div>
    </div>
    <div v-if="gcodeFile.previewActive && gcodeFile.lines.length > 0" class="previewBar">
      <button
        class="previewStep"
        title="一コマンド戻る"
        :disabled="gcodeFile.previewLine === 0"
        @click="gcodeFile.stepPrev"
      >
        <ChevronLeft :size="14" :stroke-width="2" />
      </button>
      <input
        v-model.number="previewLineModel"
        type="range"
        min="0"
        :max="gcodeFile.lines.length"
        class="previewSlider"
      />
      <button
        class="previewStep"
        title="一コマンド進める"
        :disabled="gcodeFile.previewLine >= gcodeFile.lines.length"
        @click="gcodeFile.stepNext"
      >
        <ChevronRight :size="14" :stroke-width="2" />
      </button>
      <span class="previewCount">{{ gcodeFile.previewLine }} / {{ gcodeFile.lines.length }}</span>
    </div>
    <div v-if="store.job.running" class="progressOverlay">
      <div class="progressTrack">
        <div class="progressFill" :style="{ width: `${progressPercent}%` }" />
      </div>
      <span class="progressText">{{ progressPercent }}%</span>
    </div>
  </div>
</template>

<style scoped>
.canvasContainer {
  flex: 1;
  position: relative;
  background-color: var(--bg);
  overflow: hidden;
  min-width: 0;
}
canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: move;
}
.overlay {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  background-color: var(--surface);
  opacity: 0.88;
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 0 10px;
  font-family: var(--font-mono);
  font-size: 12px;
  pointer-events: none;
}
.overlayLabel {
  color: var(--ts);
}
.overlayValue {
  color: var(--tp);
}
.viewControls {
  position: absolute;
  top: 10px;
  right: 10px;
  display: flex;
  align-items: center;
  gap: 4px;
}
.viewButton {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--ts);
  font-size: 11px;
  font-family: var(--font-mono);
  opacity: 0.88;
}
.viewButton:hover {
  background-color: var(--surface2);
  color: var(--tp);
  opacity: 1;
}
.viewButton.iconOnly {
  width: 28px;
  padding: 0;
  justify-content: center;
}
.paperControl {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 5px;
  opacity: 0.88;
}
.paperControl:hover {
  opacity: 1;
}
.paperControl :deep(.trigger) {
  height: 22px;
  padding-top: 0;
  padding-bottom: 0;
  padding-right: 1px;
  border: none;
  background-color: transparent;
}
.paperIcon {
  color: var(--warning);
  flex: none;
}
.paperSelect {
  min-width: 110px;
}
.customSizeInput {
  width: 44px;
  height: 24px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background-color: var(--surface2);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--tp);
  padding: 0 4px;
  text-align: center;
}
.customSizeInput::-webkit-inner-spin-button,
.customSizeInput::-webkit-outer-spin-button {
  -webkit-appearance: none;
}
.customSizeX,
.customSizeUnit {
  font-size: 11px;
  color: var(--ts);
}
.viewButton.active {
  background-color: var(--accent);
  border-color: var(--accent);
  color: var(--bg);
  opacity: 1;
}
.previewBar {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  background-color: var(--surface);
  border-top: 1px solid var(--border);
}
.previewStep {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background-color: var(--surface2);
  color: var(--ts);
  flex: none;
}
.previewStep:hover:not(:disabled) {
  color: var(--tp);
  background-color: var(--surface);
}
.previewStep:disabled {
  opacity: 0.3;
  cursor: default;
}
.previewSlider {
  flex: 1;
  accent-color: var(--accent);
  cursor: pointer;
  height: 4px;
}
.previewCount {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ts);
  min-width: 72px;
  text-align: right;
  flex: none;
}
.progressOverlay {
  position: absolute;
  bottom: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  background-color: var(--surface);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 6px 10px;
  opacity: 0.9;
}
.progressTrack {
  width: 120px;
  height: 3px;
  background-color: var(--border);
  border-radius: 2px;
  overflow: hidden;
}
.progressFill {
  height: 100%;
  background-color: var(--accent);
  border-radius: 2px;
  transition: width 0.2s ease;
}
.progressText {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--tp);
  min-width: 32px;
  text-align: right;
}
</style>
