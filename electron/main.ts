import path from 'node:path'
import { app, BrowserWindow, nativeImage, shell } from 'electron'
import { IPC_CHANNELS } from '../shared/ipcContract'
import { createApp, type App } from './app'
import { IpcGateway } from './ipc/gateway'
import { SerialTransport } from './serial/transport'
import { createFileSettingsStore } from './settings/settingsStore'
import { createFileQueueStore } from './job/queueStore'
import { DiagnosticLog, createFileSink, installProcessErrorLogging } from './log/diagnosticLog'

const APP_ROOT = path.join(__dirname, '..')
const MAIN_DIST = path.join(APP_ROOT, 'dist-electron')
const RENDERER_DIST = path.join(APP_ROOT, 'dist')
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

let win: BrowserWindow | null = null
let runningApp: App | null = null
// 診断ログはウィンドウ(createApp)より長く生きる。macOS では ~/Library/Logs/Gcode Tracer/ に置かれる。
let diagnosticLog: DiagnosticLog | null = null

function getDiagnosticLog(): DiagnosticLog {
  if (!diagnosticLog) {
    diagnosticLog = new DiagnosticLog(createFileSink(app.getPath('logs'), {}, (message) => console.error(message)))
    // Electron の Main は未処理の reject で落ちない(警告のみ)ため、別途記録する。
    installProcessErrorLogging(diagnosticLog, { observeUnhandledRejection: true })
  }
  return diagnosticLog
}

function createWindow(): void {
  const iconPath = path.join(APP_ROOT, 'build', 'icon.icns')
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'Gcode Tracer',
    icon: iconPath,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 15 },
    webPreferences: {
      preload: path.join(MAIN_DIST, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }

  runningApp = createApp({
    createGateway: (state, handlers) => new IpcGateway(win!, state, handlers),
    createTransport: () => new SerialTransport(),
    revealFile: (filePath) => shell.showItemInFolder(filePath),
    settingsStore: createFileSettingsStore(path.join(app.getPath('userData'), 'settings.json'), (message) => {
      console.error(message)
      getDiagnosticLog().error(message, undefined, { context: false })
    }),
    queueStore: createFileQueueStore(path.join(app.getPath('userData'), 'queue.json'), (message) => {
      console.error(message)
      getDiagnosticLog().error(message, undefined, { context: false })
    }),
    diagnosticLog: getDiagnosticLog(),
  })

  win.on('enter-full-screen', () => win?.webContents.send(IPC_CHANNELS.fullscreenChanged, true))
  win.on('leave-full-screen', () => win?.webContents.send(IPC_CHANNELS.fullscreenChanged, false))
  win.webContents.on('did-finish-load', () => win?.webContents.send(IPC_CHANNELS.fullscreenChanged, win.isFullScreen()))
  // 画面プロセス自体の異常終了・応答停止は Renderer 内のエラーハンドラでは捕まえられないため、Main 側で記録する。
  win.webContents.on('render-process-gone', (_event, details) => {
    getDiagnosticLog().error(`画面プロセスが終了しました(reason: ${details.reason}, exitCode: ${details.exitCode})`)
  })
  win.on('unresponsive', () => getDiagnosticLog().warn('画面が応答しなくなりました'))
  win.on('responsive', () => getDiagnosticLog().info('画面の応答が回復しました'))
  win.on('closed', () => {
    win = null
  })
}

app.on('window-all-closed', () => {
  void runningApp?.dispose()
  runningApp = null
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

app.whenReady().then(() => {
  const icon = nativeImage.createFromPath(path.join(APP_ROOT, 'build', 'icon.icns'))
  if (!icon.isEmpty()) app.dock?.setIcon(icon)
  createWindow()
})
