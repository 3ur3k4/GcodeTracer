/**
 * Renderer⇄Mainの唯一の境界。全Renderer→Mainメッセージをzodで検証し、不正値は拒否する。
 * Main→Rendererの状態pushも、ここから1本のチャンネルのみで配信する(変更があった場合のみ・間引いて送る)。
 */
import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { IPC_CHANNELS, LOCAL_CONTROL_ID, type RendererToMainMessage } from '../../shared/ipcContract'
import type { GrblState } from '../grbl/state'
import {
  dispatchRendererMessage,
  parseRendererMessage,
  type Gateway,
  type GatewayHandlers,
} from './dispatcher'
import { StatePushThrottle } from './statePush'

// 検証・ルーティング・ハンドラ契約は dispatcher.ts に集約(Electron/WS で共有)。
// 後方互換のため、従来 gateway.ts から import していた型はここから再エクスポートする。
export type { Gateway, GatewayHandlers } from './dispatcher'

const DEFAULT_PUSH_INTERVAL_MS = 100

export class IpcGateway implements Gateway {
  private readonly win: BrowserWindow
  private readonly state: GrblState
  private readonly handlers: GatewayHandlers
  private readonly push: StatePushThrottle

  private unsubscribeState: (() => void) | null = null

  constructor(win: BrowserWindow, state: GrblState, handlers: GatewayHandlers, pushIntervalMs = DEFAULT_PUSH_INTERVAL_MS) {
    this.win = win
    this.state = state
    this.handlers = handlers
    this.push = new StatePushThrottle(pushIntervalMs, (s) => this.win.webContents.send(IPC_CHANNELS.stateChanged, s))
  }

  start(): void {
    ipcMain.on(IPC_CHANNELS.dispatch, this.onDispatch)
    ipcMain.handle(IPC_CHANNELS.listPorts, () => this.handlers.listPorts())
    // ロード済みジョブの本文は状態pushに乗せず、要求時に1回だけ返す(設計書 §14.7)。
    ipcMain.handle(IPC_CHANNELS.jobLines, () => this.handlers.getJobLines())
    ipcMain.handle(IPC_CHANNELS.diagnosticLog, () => this.handlers.getDiagnosticLog())
    // Electron は単一ローカルクライアント。制御権を自動付与し、常に「自分が制御中」とする(設計書 §8)。
    this.state.setControlHolder(LOCAL_CONTROL_ID)
    this.unsubscribeState = this.state.onChange((state) => this.push.schedule(state))
    this.push.schedule(this.state.getState())
  }

  stop(): void {
    ipcMain.removeListener(IPC_CHANNELS.dispatch, this.onDispatch)
    ipcMain.removeHandler(IPC_CHANNELS.listPorts)
    ipcMain.removeHandler(IPC_CHANNELS.jobLines)
    ipcMain.removeHandler(IPC_CHANNELS.diagnosticLog)
    this.unsubscribeState?.()
    this.unsubscribeState = null
    this.push.stop()
  }

  private onDispatch = (_event: IpcMainEvent, raw: unknown): void => {
    const result = parseRendererMessage(raw)
    if (!result.ok) {
      this.state.appendConsoleLine('info', `不正なメッセージを拒否しました: ${result.error}`)
      return
    }
    void this.handleMessage(result.message)
  }

  private async handleMessage(message: RendererToMainMessage): Promise<void> {
    try {
      await dispatchRendererMessage(message, this.handlers)
    } catch (err) {
      this.state.appendConsoleLine('info', `操作の処理中にエラーが発生しました: ${String(err)}`)
    }
  }
}
