/**
 * ツールパス描画のコア。Canvas 2D への描画のうち、操作 UI に依存しない部分だけを持つ。
 * デスクトップの `VisualizerPanel.vue` とペンダントの表示専用 Visualizer が共有する
 * (ペンダント UI 仕様書 §6.1)。描画仕様が 2 箇所に分かれるのを避けるためのモジュール。
 *
 * ここに置くもの: ワールド⇄キャンバス変換 / 表示範囲のフィット計算 / グリッド / ツールパス /
 * 現在位置マーカー / ヘッド位置の算出。
 *
 * ここに置かないもの:
 * - ズーム・パンの**状態**(呼び出し側が `View` を保持し、更新して渡す)。
 * - 用紙ガイド・プレビュー再生 UI・表示キャリブレーション(デスクトップ固有)。
 * - CSS カスタムプロパティの解決(`getComputedStyle`)。色は呼び出し側が解決して渡す。
 *   こうすることで、この関数群は DOM とテーマの都合から独立した純粋な描画になる。
 *
 * 座標系: ワールドは GRBL の作業座標(mm・Y上向き)、キャンバスは CSS ピクセル(Y下向き)。
 * 渡す幅・高さは常に CSS ピクセル(`clientWidth`/`clientHeight`)であり、devicePixelRatio の
 * スケールは呼び出し側が `ctx.scale()` で済ませておく。
 */
import type { PathSegment, ToolPath } from './gcodeToPath'

/** 表示変換。scale は px/mm、offset はワールド原点のキャンバス上の位置(CSSピクセル)。 */
export interface View {
  scale: number
  offsetX: number
  offsetY: number
}

export interface CanvasSize {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** ワールド座標(mm)→キャンバス座標(CSSピクセル)。 */
export function toCanvas(view: View, x: number, y: number): [number, number] {
  return [x * view.scale + view.offsetX, -y * view.scale + view.offsetY]
}

/** キャンバス座標(CSSピクセル)→ワールド座標(mm)。ズーム中心の算出などに使う。 */
export function toWorld(view: View, screenX: number, screenY: number): Point {
  return {
    x: (screenX - view.offsetX) / view.scale,
    y: -(screenY - view.offsetY) / view.scale,
  }
}

export interface FitOptions {
  /** 余白(CSSピクセル)。 */
  padding: number
  /** ツールパスが無いときに使う倍率(px/mm)。 */
  emptyScale: number
}

/**
 * ツールパス全体が収まる `View` を求める。
 * ツールパスが無い場合は、GRBL 座標系の原点(0,0)を左下に置いた既定ビューを返す。
 */
export function computeFitView(size: CanvasSize, toolPath: ToolPath, options: FitOptions): View {
  if (toolPath.segments.length === 0) {
    return { scale: options.emptyScale, offsetX: options.padding, offsetY: size.height - options.padding }
  }
  const { bounds } = toolPath
  const width = bounds.maxX - bounds.minX || 1
  const height = bounds.maxY - bounds.minY || 1
  const scale = Math.min(
    (size.width - options.padding * 2) / width,
    (size.height - options.padding * 2) / height,
  )
  return {
    scale,
    offsetX: size.width / 2 - ((bounds.minX + bounds.maxX) / 2) * scale,
    offsetY: size.height / 2 + ((bounds.minY + bounds.maxY) / 2) * scale,
  }
}

// ---------------------------------------------------------------------------
// グリッド
// ---------------------------------------------------------------------------

const MAJOR_MULTIPLE = 5

/** 目盛り間隔を 1/2/5 × 10^n に丸める。 */
function niceStep(rawStep: number): number {
  const exponent = Math.floor(Math.log10(rawStep))
  const base = rawStep / 10 ** exponent
  let niceBase: number
  if (base < 1.5) niceBase = 1
  else if (base < 3.5) niceBase = 2
  else if (base < 7.5) niceBase = 5
  else niceBase = 10
  return niceBase * 10 ** exponent
}

function applyGridLineStyle(
  ctx: CanvasRenderingContext2D,
  kind: 'origin' | 'major' | 'minor',
  colors: GridColors,
): void {
  if (kind === 'origin') {
    ctx.globalAlpha = 1
    ctx.strokeStyle = colors.axis
    ctx.lineWidth = 1.25
  } else if (kind === 'major') {
    ctx.globalAlpha = 0.5
    ctx.strokeStyle = colors.axis
    ctx.lineWidth = 0.75
  } else {
    ctx.globalAlpha = 1
    ctx.strokeStyle = colors.minor
    ctx.lineWidth = 0.5
  }
}

export interface GridColors {
  axis: string
  minor: string
  label: string
}

export interface GridOptions {
  /** グリッド線の最小間隔(CSSピクセル)。これを下回らない範囲で目盛りを粗くする。 */
  minGridPx: number
  /** 目盛りラベルのフォント指定(例: `10px 'IBM Plex Mono'`)。省略時はラベルを描かない。 */
  labelFont?: string
}

/** ワールド座標系のグリッドと目盛りラベルを描く。 */
export function drawGrid(
  ctx: CanvasRenderingContext2D,
  size: CanvasSize,
  view: View,
  colors: GridColors,
  options: GridOptions,
): void {
  if (view.scale <= 0) return

  const step = niceStep(options.minGridPx / view.scale)
  const leftWorld = -view.offsetX / view.scale
  const rightWorld = (size.width - view.offsetX) / view.scale
  const bottomWorld = (view.offsetY - size.height) / view.scale
  const topWorld = view.offsetY / view.scale

  const withLabels = options.labelFont !== undefined
  if (withLabels) {
    ctx.font = options.labelFont as string
    ctx.fillStyle = colors.label
  }

  ctx.textBaseline = 'top'
  for (let idx = Math.floor(leftWorld / step); idx <= Math.ceil(rightWorld / step); idx++) {
    const x = idx * step
    const kind = idx === 0 ? 'origin' : idx % MAJOR_MULTIPLE === 0 ? 'major' : 'minor'
    const [screenX] = toCanvas(view, x, 0)
    applyGridLineStyle(ctx, kind, colors)
    ctx.beginPath()
    ctx.moveTo(screenX, 0)
    ctx.lineTo(screenX, size.height)
    ctx.stroke()
    ctx.globalAlpha = 1
    if (withLabels && kind !== 'minor') {
      ctx.fillText(x.toFixed(step < 1 ? 1 : 0), screenX + 3, size.height - 14)
    }
  }

  ctx.textBaseline = 'bottom'
  for (let idx = Math.floor(bottomWorld / step); idx <= Math.ceil(topWorld / step); idx++) {
    const y = idx * step
    const kind = idx === 0 ? 'origin' : idx % MAJOR_MULTIPLE === 0 ? 'major' : 'minor'
    const [, screenY] = toCanvas(view, 0, y)
    applyGridLineStyle(ctx, kind, colors)
    ctx.beginPath()
    ctx.moveTo(0, screenY)
    ctx.lineTo(size.width, screenY)
    ctx.stroke()
    ctx.globalAlpha = 1
    if (withLabels && kind !== 'minor') {
      ctx.fillText(y.toFixed(step < 1 ? 1 : 0), 3, screenY - 2)
    }
  }
}

// ---------------------------------------------------------------------------
// ツールパス
// ---------------------------------------------------------------------------

export interface ToolPathColors {
  /** 切削(G1/G2/G3)の線。 */
  cut: string
  /** 早送り(G0)の線。 */
  rapid: string
}

/**
 * 描画の強調モード。
 * - `job`: 実行中の進捗表示。未実行部分もある程度見える濃度にする。
 * - `preview`: 手送りプレビュー。実行済みを強く、未実行を薄くして「今どこか」を際立たせる。
 *
 * これは**描画の見た目のモードであり、プレビュー機能の状態ではない**
 * (プレビューの有効・行番号は呼び出し側が持つ)。
 */
export type ToolPathEmphasis = 'job' | 'preview'

interface StrokeStyle {
  alpha: number
  lineWidth: number
}

function segmentStyle(rapid: boolean, done: boolean, emphasis: ToolPathEmphasis): StrokeStyle {
  const preview = emphasis === 'preview'
  if (rapid) {
    return { alpha: done ? (preview ? 0.8 : 0.7) : preview ? 0.08 : 0.25, lineWidth: 1 }
  }
  return {
    alpha: done ? (preview ? 1.0 : 0.9) : preview ? 0.12 : 0.4,
    lineWidth: preview && done ? 2 : 1.5,
  }
}

export interface ToolPathDrawOptions {
  /** この行番号より前の `sourceLine` を「実行済み」として描く。 */
  currentLine: number
  emphasis?: ToolPathEmphasis
}

/** ツールパスを描く。実行済み/未実行を濃度で、早送り/切削を色と破線で区別する。 */
export function drawToolPath(
  ctx: CanvasRenderingContext2D,
  view: View,
  segments: readonly PathSegment[],
  colors: ToolPathColors,
  options: ToolPathDrawOptions,
): void {
  const emphasis = options.emphasis ?? 'job'
  for (const seg of segments) {
    const done = seg.sourceLine < options.currentLine
    const [x1, y1] = toCanvas(view, seg.x1, seg.y1)
    const [x2, y2] = toCanvas(view, seg.x2, seg.y2)
    const { alpha, lineWidth } = segmentStyle(seg.rapid, done, emphasis)
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.globalAlpha = alpha
    ctx.strokeStyle = seg.rapid ? colors.rapid : colors.cut
    ctx.lineWidth = lineWidth
    ctx.setLineDash(seg.rapid ? [4, 4] : [])
    ctx.stroke()
  }
  ctx.setLineDash([])
  ctx.globalAlpha = 1
}

/** 機械の現在位置(十字 + 点)。 */
export function drawMachineMarker(
  ctx: CanvasRenderingContext2D,
  view: View,
  position: Point,
  color: string,
): void {
  const [px, py] = toCanvas(view, position.x, position.y)
  const markerRadius = 4
  const crosshairLength = 9
  ctx.strokeStyle = color
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(px - crosshairLength, py)
  ctx.lineTo(px + crosshairLength, py)
  ctx.moveTo(px, py - crosshairLength)
  ctx.lineTo(px, py + crosshairLength)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(px, py, markerRadius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

/** 指定行まで進んだときのヘッド位置(最後に完了したセグメントの終点)。無ければ null。 */
export function headPositionAt(segments: readonly PathSegment[], line: number): Point | null {
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].sourceLine < line) {
      return { x: segments[i].x2, y: segments[i].y2 }
    }
  }
  return null
}

/** ヘッド位置のひし形マーカー。 */
export function drawHeadMarker(
  ctx: CanvasRenderingContext2D,
  view: View,
  position: Point,
  color: string,
): void {
  const [hx, hy] = toCanvas(view, position.x, position.y)
  const halfSize = 5
  ctx.strokeStyle = color
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(hx, hy - halfSize)
  ctx.lineTo(hx + halfSize, hy)
  ctx.lineTo(hx, hy + halfSize)
  ctx.lineTo(hx - halfSize, hy)
  ctx.closePath()
  ctx.stroke()
  ctx.globalAlpha = 0.3
  ctx.fillStyle = color
  ctx.fill()
  ctx.globalAlpha = 1
}
