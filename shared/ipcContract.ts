/**
 * Renderer ⇄ Main の唯一の契約。zodスキーマと、そこから導出したTS型のみを置く。
 * Node/Electron APIへの依存はゼロ(Renderer/Preload/Mainの全プロセスからimport可能)。
 */
import { z } from 'zod'

// ---------------------------------------------------------------------------
// Renderer -> Main: ユーザー操作のdispatch(push一本、要件定義6.4の「例」を実装範囲として確定)
// ---------------------------------------------------------------------------

export const rendererToMainMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('connect'), path: z.string().min(1), baudRate: z.number().int().positive() }),
  z.object({ type: z.literal('disconnect') }),
  z.object({ type: z.literal('send-command'), command: z.string().min(1) }),
  z.object({
    type: z.literal('jog'),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    stepSize: z.number().positive(),
  }),
  z.object({ type: z.literal('zero'), axis: z.enum(['X', 'Y', 'Z']) }),
  z.object({ type: z.literal('goto-work-zero') }),
  z.object({ type: z.literal('home') }),
  z.object({ type: z.literal('unlock') }),
  z.object({ type: z.literal('soft-reset') }),
  z.object({ type: z.literal('run-file'), lines: z.array(z.string()), startLine: z.number().int().min(0).default(0) }),
  z.object({ type: z.literal('pause') }),
  z.object({ type: z.literal('resume') }),
  z.object({ type: z.literal('cancel') }),
  z.object({ type: z.literal('set-poll-interval'), ms: z.number().int().positive() }),
  z.object({
    type: z.literal('update-osc-settings'),
    ip: z.string().min(1),
    port: z.number().int().min(1).max(65535),
    enabled: z.boolean(),
  }),
  z.object({ type: z.literal('reveal-file'), filePath: z.string().min(1) }),
  // 制御権の明示的な取得/解放(リモート運用の同時接続ポリシー / 設計書 §8)。
  // 接続スコープの操作のため、GatewayHandlers ではなく各 Gateway が接続情報付きで処理する。
  z.object({ type: z.literal('acquire-control') }),
  z.object({ type: z.literal('release-control') }),
])

export type RendererToMainMessage = z.infer<typeof rendererToMainMessageSchema>

// list-ports は機械状態のpushに乗らない単発の問い合わせ/応答(invoke)として、
// dispatch一覧とは別チャンネルで扱う(要件定義6.4のRendererToMainMessage一覧は「例」と明記されているための拡張)。
export const portInfoSchema = z.object({
  path: z.string(),
  manufacturer: z.string().optional(),
})
export type PortInfo = z.infer<typeof portInfoSchema>

export const listPortsResponseSchema = z.array(portInfoSchema)

// ---------------------------------------------------------------------------
// Main -> Renderer: 状態の単一push
// ---------------------------------------------------------------------------

export const machineStateSchema = z.enum([
  'Idle',
  'Run',
  'Hold',
  'Alarm',
  'Door',
  'Home',
  'Check',
  'Unknown',
])
export type MachineState = z.infer<typeof machineStateSchema>

const positionSchema = z.object({ x: z.number(), y: z.number(), z: z.number() })

export const consoleLineSchema = z.object({
  id: z.number().int(),
  direction: z.enum(['tx', 'rx', 'info']),
  text: z.string(),
  timestamp: z.number(),
})
export type ConsoleLine = z.infer<typeof consoleLineSchema>

export const appStateSchema = z.object({
  connection: z.object({
    connected: z.boolean(),
    port: z.string().nullable(),
    baudRate: z.number(),
  }),
  grbl: z.object({
    machineState: machineStateSchema,
    mpos: positionSchema,
    wpos: positionSchema,
  }),
  job: z.object({
    running: z.boolean(),
    paused: z.boolean(),
    currentLine: z.number().int(),
    sentLine: z.number().int(),
    totalLines: z.number().int(),
  }),
  osc: z.object({
    ip: z.string(),
    port: z.number(),
    enabled: z.boolean(),
  }),
  console: z.object({
    lines: z.array(consoleLineSchema),
    hasError: z.boolean(),
  }),
  // 制御権を保持するクライアントの識別子(設計書 §8)。null = 誰も保持していない。
  // 単一保持者(state.ts)が管理し、全クライアントへ push される。各クライアントは
  // 自分の clientId(hello で受領)と holderId を比較して操作可否を判定する。
  // Electron 版は常に LOCAL_CONTROL_ID が入る(単一ローカル利用のため自動付与)。
  control: z.object({
    holderId: z.string().nullable(),
  }),
})

export type AppState = z.infer<typeof appStateSchema>

export const initialAppState: AppState = {
  connection: { connected: false, port: null, baudRate: 115200 },
  grbl: {
    machineState: 'Unknown',
    mpos: { x: 0, y: 0, z: 0 },
    wpos: { x: 0, y: 0, z: 0 },
  },
  job: { running: false, paused: false, currentLine: 0, sentLine: 0, totalLines: 0 },
  osc: { ip: '127.0.0.1', port: 9000, enabled: false },
  console: { lines: [], hasError: false },
  control: { holderId: null },
}

// Electron 版(単一ローカル利用)で IpcGateway が自動付与する制御権 clientId。
// preload.ts の onControlId もこの値を返し、Electron の UI は常に「自分が制御中」と判定する。
export const LOCAL_CONTROL_ID = 'local'

// ---------------------------------------------------------------------------
// IPCチャンネル名(preload.ts / gateway.ts で共有)
// ---------------------------------------------------------------------------

export const IPC_CHANNELS = {
  dispatch: 'gcode-tracer:dispatch',
  stateChanged: 'gcode-tracer:state-changed',
  listPorts: 'gcode-tracer:list-ports',
  fullscreenChanged: 'gcode-tracer:fullscreen-changed',
} as const

// ---------------------------------------------------------------------------
// WebSocket 多重化エンベロープ(リモート運用モード / 設計書 §5)
//
// Electron 版が Electron IPC の複数チャンネルで扱う通信を、WebSocket 上では単一のテキストフレームに
// `{ channel, ... }` として多重化する。チャンネル名は上記の論理識別子(dispatch / stateChanged /
// listPorts)を流用する。このスキーマは Node/Electron 非依存で、server.ts(WsGateway)と
// Renderer(WS クライアント)の双方から import される。
// ---------------------------------------------------------------------------

// クライアント → サーバ。サーバ側で必ずこのスキーマで検証してから処理する。
export const wsClientMessageSchema = z.discriminatedUnion('channel', [
  // ユーザー操作(ブラウザの window.api.dispatch と等価)
  z.object({ channel: z.literal('dispatch'), payload: rendererToMainMessageSchema }),
  // シリアルポート一覧の request/response(invoke 相当)。requestId で応答を相関させる。
  z.object({ channel: z.literal('listPorts'), requestId: z.string().min(1) }),
])
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>

// サーバ → クライアント。サーバが構築し、クライアントは channel で振り分ける。
export type WsServerMessage =
  // 接続直後の識別子通知(設計書 §8)。クライアントは自分の clientId を知り、holderId と比較する。
  | { channel: 'hello'; clientId: string }
  | { channel: 'stateChanged'; payload: AppState }
  | { channel: 'listPorts'; requestId: string; payload: PortInfo[] }
