/**
 * Renderer⇄Mainの唯一の境界。全Renderer→Mainメッセージをzodで検証し、不正値は拒否する。
 * Main→Rendererの状態pushも、ここから1本のチャンネルのみで配信する(変更があった場合のみ・間引いて送る)。
 */
import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import { IPC_CHANNELS, type AppState, type RendererToMainMessage } from '../../shared/ipcContract'
import type { GrblState } from '../grbl/state'
import {
  dispatchRendererMessage,
  parseRendererMessage,
  type Gateway,
  type GatewayHandlers,
} from './dispatcher'

// 検証・ルーティング・ハンドラ契約は dispatcher.ts に集約(Electron/WS で共有)。
// 後方互換のため、従来 gateway.ts から import していた型はここから再エクスポートする。
export type { Gateway, GatewayHandlers } from './dispatcher'

const DEFAULT_PUSH_INTERVAL_MS = 100

export class IpcGateway implements Gateway {
  private readonly win: BrowserWindow
  private readonly state: GrblState
  private readonly handlers: GatewayHandlers
  private readonly pushIntervalMs: number

  private unsubscribeState: (() => void) | null = null
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  private pendingState: AppState | null = null
  private lastPushedJson = ''
  private lastFlushAt = 0

  constructor(win: BrowserWindow, state: GrblState, handlers: GatewayHandlers, pushIntervalMs = DEFAULT_PUSH_INTERVAL_MS) {
    this.win = win
    this.state = state
    this.handlers = handlers
    this.pushIntervalMs = pushIntervalMs
  }

  start(): void {
    ipcMain.on(IPC_CHANNELS.dispatch, this.onDispatch)
    ipcMain.handle(IPC_CHANNELS.listPorts, () => this.handlers.listPorts())
    this.unsubscribeState = this.state.onChange((state) => this.schedulePush(state))
    this.schedulePush(this.state.getState())
  }

  stop(): void {
    ipcMain.removeListener(IPC_CHANNELS.dispatch, this.onDispatch)
    ipcMain.removeHandler(IPC_CHANNELS.listPorts)
    this.unsubscribeState?.()
    this.unsubscribeState = null
    if (this.pushTimer) {
      clearTimeout(this.pushTimer)
      this.pushTimer = null
    }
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

  private schedulePush(state: AppState): void {
    const json = JSON.stringify(state)
    if (json === this.lastPushedJson) return
    this.pendingState = state

    const elapsed = Date.now() - this.lastFlushAt
    if (elapsed >= this.pushIntervalMs) {
      this.flushPush()
    } else if (!this.pushTimer) {
      this.pushTimer = setTimeout(() => this.flushPush(), this.pushIntervalMs - elapsed)
    }
  }

  private flushPush(): void {
    this.pushTimer = null
    if (!this.pendingState) return
    const json = JSON.stringify(this.pendingState)
    if (json !== this.lastPushedJson) {
      this.lastPushedJson = json
      this.lastFlushAt = Date.now()
      this.win.webContents.send(IPC_CHANNELS.stateChanged, this.pendingState)
    }
    this.pendingState = null
  }
}
