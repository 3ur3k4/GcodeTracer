/**
 * contextBridgeで`window.api`のみを公開する。Node API・ipcRendererそのものはRendererに渡さない。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS, LOCAL_CONTROL_ID } from '../shared/ipcContract'
import type { AppState, DiagnosticLogContent, JobLines, PortInfo, RendererToMainMessage } from '../shared/ipcContract'

/** クライアント境界の実装種別。リモート運用(ブラウザ)判定の一次情報(設計書 §4)。 */
export type ClientMode = 'electron' | 'remote'

const api = {
  // Electron 版は preload 経由の IPC。リモート版(src/remote/wsClient.ts)は 'remote' を返す。
  mode: 'electron' as ClientMode,
  // クライアント⇄Main の接続状態。Electron の IPC は常時接続なので即座に true を返して終わり。
  onLink(callback: (connected: boolean) => void): () => void {
    callback(true)
    return () => {}
  },
  dispatch(message: RendererToMainMessage): void {
    ipcRenderer.send(IPC_CHANNELS.dispatch, message)
  },
  onState(callback: (state: AppState) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, state: AppState) => callback(state)
    ipcRenderer.on(IPC_CHANNELS.stateChanged, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.stateChanged, listener)
  },
  listPorts(): Promise<PortInfo[]> {
    return ipcRenderer.invoke(IPC_CHANNELS.listPorts)
  },
  // ロード済みジョブの本文(設計書 §14.7)。状態pushには乗らないため要求して取得する。
  getJobLines(): Promise<JobLines> {
    return ipcRenderer.invoke(IPC_CHANNELS.jobLines)
  },
  // 診断ログの末尾(状態pushに乗らない大きなデータのため要求して取得する)。
  getDiagnosticLog(): Promise<DiagnosticLogContent> {
    return ipcRenderer.invoke(IPC_CHANNELS.diagnosticLog)
  },
  onFullscreen(callback: (isFullscreen: boolean) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, value: boolean) => callback(value)
    ipcRenderer.on(IPC_CHANNELS.fullscreenChanged, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.fullscreenChanged, listener)
  },
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file)
  },
  // Electron は単一ローカルクライアント。常に LOCAL_CONTROL_ID を自分の識別子として返す
  // (IpcGateway が同じ値を制御権に自動付与するため、UI は常に「自分が制御中」と判定する / 設計書 §8)。
  onControlId(callback: (clientId: string) => void): () => void {
    callback(LOCAL_CONTROL_ID)
    return () => {}
  },
}

export type GcodeTracerApi = typeof api

contextBridge.exposeInMainWorld('api', api)
