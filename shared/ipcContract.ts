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
  // ジョブは「登録(load-file)」と「開始(start)」に分かれる(設計書 §14.7)。
  // lines の単一保持者はサーバ(electron/job/loadedJob.ts)であり、AppState には載せない
  // (状態 push は最大10Hzの全クライアント broadcast のため、巨大配列を含めてはならない)。
  z.object({ type: z.literal('load-file'), fileName: z.string().min(1), lines: z.array(z.string()) }),
  z.object({ type: z.literal('clear-file') }),
  // 開始 / 指定行からの再開。lines は送らない(登録済みのものを使う)。
  z.object({ type: z.literal('start'), startLine: z.number().int().min(0).default(0) }),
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
  // ジョブキュー(electron/job/jobQueue.ts)。複数のファイルを積み、1 本ごとに確認待ちで止める。
  // 本文(lines)はキューの中だけに持ち、AppState には載せない(load-file と同じ理由)。
  z.object({ type: z.literal('queue-add'), fileName: z.string().min(1), lines: z.array(z.string()) }),
  z.object({ type: z.literal('queue-remove'), id: z.string().min(1) }),
  z.object({ type: z.literal('queue-clear') }),
  // 準備完了・確認待ちでは次のジョブを、停止中は止まったジョブを先頭からやり直す。
  // 開始の前にリセットの合図(OSC)を送り、少し待ってから始める。
  z.object({ type: z.literal('queue-confirm') }),
  // ジョブ完走時の自動動作の設定。機械操作を伴うため Main(state.ts)が単一保持する。
  z.object({ type: z.literal('update-job-settings'), returnToOriginOnComplete: z.boolean() }),
  // GRBL の設定値を `$$` で読み直す(表示用)。値の書き込み(`$N=`)は UI からは送らない。
  z.object({ type: z.literal('refresh-grbl-settings') }),
  z.object({ type: z.literal('reveal-file'), filePath: z.string().min(1) }),
  // 制御権の明示的な取得/解放(リモート運用の同時接続ポリシー / 設計書 §8)。
  // 接続スコープの操作のため、GatewayHandlers ではなく各 Gateway が接続情報付きで処理する。
  z.object({ type: z.literal('acquire-control') }),
  z.object({ type: z.literal('release-control') }),
  // 画面側で起きた例外の報告(Main の診断ログへ書く)。機械操作ではないため制御権に関わらず受け付ける。
  // 長さに上限を設け、壊れたクライアントが巨大な文字列を送り付けても受け付けない。
  z.object({
    type: z.literal('report-client-error'),
    source: z.string().max(200),
    message: z.string().max(4000),
    stack: z.string().max(16000).optional(),
    // error: 異常として画面へも知らせる(件数・印)。warn: 記録だけ(握りつぶしてよいが痕跡は残したいもの)。
    level: z.enum(['error', 'warn']).default('error'),
  }),
])

export type RendererToMainMessage = z.infer<typeof rendererToMainMessageSchema>

// list-ports は機械状態のpushに乗らない単発の問い合わせ/応答(invoke)として、
// dispatch一覧とは別チャンネルで扱う(要件定義6.4のRendererToMainMessage一覧は「例」と明記されているための拡張)。
export const portInfoSchema = z.object({
  path: z.string(),
  manufacturer: z.string().optional(),
  // USB Vendor ID(16進小文字, 例 '2341')。サーバ起動時の Arduino 自動接続の判定に使う。
  vendorId: z.string().optional(),
})
export type PortInfo = z.infer<typeof portInfoSchema>

export const listPortsResponseSchema = z.array(portInfoSchema)

// ロード済みジョブの本文(Gコード行)。list-ports と同じく状態pushには乗せず、
// 要求時に1回だけ返す request/response とする(設計書 §14.7)。
// ペンダント等、ファイルを読み込んでいないクライアントが軌跡を描くために取得する。
export const jobLinesResponseSchema = z.object({
  fileName: z.string().nullable(),
  lines: z.array(z.string()),
})
export type JobLines = z.infer<typeof jobLinesResponseSchema>

// 診断ログ(electron/log/diagnosticLog.ts)の末尾。状態pushには載せず、要求時に1回だけ返す。
// 直近の世代(.1)と現行ファイルを連結し、上限を超える分は先頭(古い側)を切り捨てる。
export const diagnosticLogResponseSchema = z.object({
  path: z.string().nullable(),
  text: z.string(),
  truncated: z.boolean(),
})
export type DiagnosticLogContent = z.infer<typeof diagnosticLogResponseSchema>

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
  // その行がエラー/アラームか。判定は state.ts(parser のイベント種別)が行い、表示側は再判定しない。
  // クライアントで `error:` 等の文字列マッチをやり直すと、GRBL の解釈がレンダラへ漏れる。
  isError: z.boolean(),
  // tx 行のみ: その送信に対する GRBL の応答(ok/error)。対応付けは Main が scheduler の FIFO で行う。
  // 表示側は直前・直後の行から ok を推測しない。ok が返らない送信(リアルタイムコマンド)には付かない。
  ack: z.enum(['pending', 'ok', 'error']).optional(),
})
export type ConsoleLine = z.infer<typeof consoleLineSchema>

// ジョブキューの局面(electron/job/jobQueue.ts)。
// idle: 空 / ready: 積んであり未開始 / resetting: リセットの合図を送り開始を待っている /
// running: 実行中 / returning: 完走して原点へ戻っている / awaiting-confirm: 次の確認待ち /
// stopped: 異常・中断で止まった(人の対処待ち) / finished: 全部終えて待機
export const queuePhaseSchema = z.enum([
  'idle',
  'ready',
  'resetting',
  'running',
  'returning',
  'awaiting-confirm',
  'stopped',
  'finished',
])
export type QueuePhase = z.infer<typeof queuePhaseSchema>

export const queueItemSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  lineCount: z.number().int(),
  // pending: 未実行 / running: 実行中(リセット待ち・原点復帰を含む) / done: 完走 / failed: 異常・中断で止まった
  status: z.enum(['pending', 'running', 'done', 'failed']),
})
export type QueueItem = z.infer<typeof queueItemSchema>

// GRBL の設定値 1 項目(`$$` の応答 1 行、またはコンソールで書き込んだ値)。
// 値は GRBL が返した文字列のまま(桁を保つ)。名前・単位・意味の読み下しは表示専用の辞書
// (shared/grblSettingsCatalog.ts)が番号から引く。
export const grblSettingEntrySchema = z.object({
  id: z.number().int(),
  value: z.string(),
  // report: `$$` の応答で受け取った値。console: コンソールで `$N=値` を送り ok が返った値(GRBL からの読み直しではない)。
  source: z.enum(['report', 'console']),
  updatedAt: z.number(),
})
export type GrblSettingEntry = z.infer<typeof grblSettingEntrySchema>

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
    // ロード済みジョブ(設計書 §14.7)。本文(lines)は載せず、識別に足る情報だけを push する。
    // どのファイルが実行対象かを全クライアントが共有するための唯一の情報源。
    fileName: z.string().nullable(),
    loadedLines: z.number().int(),
  }),
  osc: z.object({
    ip: z.string(),
    port: z.number(),
    enabled: z.boolean(),
  }),
  // ジョブ完走時の自動動作。true のとき、エラーなく最終行まで完了したらワーク原点(X0 Y0 Z0)へ戻る。
  // 中断(cancel)・エラー停止では戻らない。
  jobSettings: z.object({
    returnToOriginOnComplete: z.boolean(),
  }),
  // ジョブキュー。本文は載せない(識別に足る情報と局面だけ)。
  queue: z.object({
    phase: queuePhaseSchema,
    items: z.array(queueItemSchema),
  }),
  // GRBL の設定値(`$$`)。取得は手動と接続直後の 1 回だけ。切断で空に戻す(別の基板に繋ぎ替えうるため)。
  grblSettings: z.object({
    entries: z.array(grblSettingEntrySchema),
    // `$$` を送って ok を待っている間 true。
    loading: z.boolean(),
    // 最後に `$$` を読み終えた時刻。一度も読んでいなければ null。
    fetchedAt: z.number().nullable(),
    // 最後の `$$` が error:N で終わったときのコード。成功で null に戻る。
    lastErrorCode: z.number().int().nullable(),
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
  // 診断ログ(不具合の原因追跡用)の案内。異常の詳細(直前の通信など)をログへ書き出すたびに更新される。
  // ログ本文はここに載せない(diagnosticLog チャンネルで要求時に取得する)。
  diagnostics: z.object({
    // ログファイルの保存先(Main 側のパス)。書き出し先が無い場合は null。
    logPath: z.string().nullable(),
    // この起動以降に詳細を書き出した回数。
    incidentCount: z.number().int(),
    lastIncident: z.object({ at: z.number(), summary: z.string() }).nullable(),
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
  job: { running: false, paused: false, currentLine: 0, sentLine: 0, totalLines: 0, fileName: null, loadedLines: 0 },
  osc: { ip: '127.0.0.1', port: 9000, enabled: false },
  jobSettings: { returnToOriginOnComplete: false },
  queue: { phase: 'idle', items: [] },
  grblSettings: { entries: [], loading: false, fetchedAt: null, lastErrorCode: null },
  console: { lines: [], hasError: false },
  control: { holderId: null },
  diagnostics: { logPath: null, incidentCount: 0, lastIncident: null },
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
  jobLines: 'gcode-tracer:job-lines',
  diagnosticLog: 'gcode-tracer:diagnostic-log',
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
  // ロード済みジョブの本文取得(同上)。状態pushに載せない大きなデータはこの経路で運ぶ。
  z.object({ channel: z.literal('jobLines'), requestId: z.string().min(1) }),
  // 診断ログの末尾の取得(同上)。読み取り専用のため制御権に関わらず応答する。
  z.object({ channel: z.literal('diagnosticLog'), requestId: z.string().min(1) }),
])
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>

// サーバ → クライアント。サーバが構築し、クライアントは channel で振り分ける。
export type WsServerMessage =
  // 接続直後の識別子通知(設計書 §8)。クライアントは自分の clientId を知り、holderId と比較する。
  | { channel: 'hello'; clientId: string }
  | { channel: 'stateChanged'; payload: AppState }
  | { channel: 'listPorts'; requestId: string; payload: PortInfo[] }
  | { channel: 'jobLines'; requestId: string; payload: JobLines }
  | { channel: 'diagnosticLog'; requestId: string; payload: DiagnosticLogContent }

// アクセスキー不一致で接続を拒否したときの close コード(設計書 §8)。4000 番台はアプリ定義用。
// クライアントはこれを受けたら再接続を止める(同じキーで何度繋いでも通らないため)。
export const WS_CLOSE_UNAUTHORIZED = 4401
