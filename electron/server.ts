/**
 * リモート運用モードのエントリポイント(設計書 §3・§4・§13)。
 *
 * ヘッドレスな Node サーバとして常駐し、
 *  - HTTP: ビルド済みの Vue(dist/)を静的配信し、/healthz を返す。
 *  - WebSocket: WsGateway を介してブラウザ等のクライアントと state/dispatch をやり取りする。
 * コア(parser/state/scheduler/jobRunner/oscBridge)は Electron 版と同一のものを createApp で配線する。
 *
 * このファイルは Electron に依存しない(素の Node で動く)。electron/main.ts の兄弟エントリ。
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { createApp } from './app'
import { WsGateway } from './ipc/wsGateway'
import { SerialTransport } from './serial/transport'
import { findArduinoPorts } from './serial/autoConnect'
import type { GrblState } from './grbl/state'
import type { GatewayHandlers } from './ipc/dispatcher'
import { defaultLogDir, defaultQueuePath, defaultSettingsPath, loadServerConfig, parseCliArgs } from './serverConfig'
import { createFileSettingsStore } from './settings/settingsStore'
import { createFileQueueStore } from './job/queueStore'
import { DiagnosticLog, createFileSink, installProcessErrorLogging } from './log/diagnosticLog'

const RENDERER_DIST = path.join(__dirname, '..', 'dist')

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
}

// 診断ログは設定ファイルの読み込みより前に用意する(設定ファイルの誤りで起動できなかった理由も残すため)。
// --list-ports のような単発コマンドでは作らない。
let diagnosticLog: DiagnosticLog | null = null

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2))

  // --list-ports: シリアルデバイスを列挙して終了する(接続前の確認用 / 設計書 §13.3)。
  if (args.listPorts) {
    const ports = await new SerialTransport().list()
    if (ports.length === 0) {
      console.log('(シリアルポートが見つかりませんでした)')
    } else {
      for (const p of ports) console.log(p.manufacturer ? `${p.path}\t${p.manufacturer}` : p.path)
    }
    return
  }

  const log = new DiagnosticLog(createFileSink(defaultLogDir(), {}, (message) => console.error(message)))
  diagnosticLog = log
  // 素の Node では未処理の reject も既定で異常終了する(uncaughtException に昇格)。その既定を変えずに記録だけする。
  installProcessErrorLogging(log, { observeUnhandledRejection: false })

  const config = loadServerConfig(args)
  const settingsPath = defaultSettingsPath()
  const queuePath = defaultQueuePath()

  // 入口ごとに HTTP サーバ(静的配信 + /healthz)と、それに相乗りする WebSocket サーバを立てる。
  // port は tailnet/LAN 内専用、publicPort(任意)は Funnel 等の公開用でアクセスキー必須(設計書 §8)。
  let stateRef: GrblState | null = null
  let handlersRef: GatewayHandlers | null = null
  const createListener = () => {
    const httpServer = http.createServer((req, res) => handleHttpRequest(req, res, stateRef))
    return { httpServer, wss: new WebSocketServer({ server: httpServer }) }
  }
  const privateListener = createListener()
  const publicListener = config.publicPort === undefined ? null : createListener()
  const listeners = publicListener ? [privateListener, publicListener] : [privateListener]

  const app = createApp({
    createGateway: (state, handlers) => {
      stateRef = state
      handlersRef = handlers
      // 設定ファイルの OSC 既定値を初期状態へ反映する(接続クライアントより前に適用)。
      state.setOscSettings(config.osc)
      const entrances = publicListener
        ? [{ server: privateListener.wss }, { server: publicListener.wss, accessKey: config.accessKey }]
        : [{ server: privateListener.wss, accessKey: config.accessKey }]
      return new WsGateway(entrances, state, handlers, {
        // 公開入口では総当たり・古いリンクの再試行で連続しうるため、1 分に 1 回へ間引く。異常としては知らせない。
        onUnauthorized: (remoteAddress) =>
          log.repeatedError('ws-unauthorized', `アクセスキーが一致しない接続を拒否しました(接続元: ${remoteAddress ?? '不明'})`, undefined, {
            level: 'warn',
          }),
      })
    },
    createTransport: () => new SerialTransport(),
    // Finder で開くはリモートでは無意味(設計書 §6)。no-op を注入する。
    revealFile: () => {},
    settingsStore: createFileSettingsStore(settingsPath, (message) => {
      console.error(message)
      log.error(message, undefined, { context: false })
    }),
    queueStore: createFileQueueStore(queuePath, (message) => {
      console.error(message)
      log.error(message, undefined, { context: false })
    }),
    diagnosticLog: log,
  })

  privateListener.httpServer.listen(config.port, config.host, () => {
    console.log(`Gcode Tracer リモートサーバを起動しました`)
    console.log(
      publicListener || !config.accessKey
        ? `  内部用入口: http://${config.host}:${config.port}(アクセスキー不要。tailnet/LAN 内専用 — Funnel で公開しないこと)`
        : `  入口: http://${config.host}:${config.port}(アクセスキー必須。リンクに ?key=<accessKey> を付けて共有)`,
    )
    if (publicListener) {
      console.log(`  公開用入口: http://${config.host}:${config.publicPort}(アクセスキー必須。Funnel の転送先はこちら)`)
    }
    console.log(`  静的配信: ${RENDERER_DIST}`)
    console.log(`  設定の保存先: ${settingsPath}`)
    console.log(`  キューの保存先: ${queuePath}`)
    console.log(`  診断ログ: ${log.location}`)
    console.log(`  OSC 既定値: ${config.osc.enabled ? `${config.osc.ip}:${config.osc.port}` : '無効'}`)
  })
  publicListener?.httpServer.listen(config.publicPort, config.host)

  if (config.serial.autoConnect && handlersRef && stateRef) {
    void autoConnect(handlersRef, stateRef, config.serial.baudRate, log)
  }

  const shutdown = (signal: string): void => {
    console.log(`\n${signal} を受信しました。停止します...`)
    for (const { wss, httpServer } of listeners) {
      wss.close()
      httpServer.close()
    }
    void app.dispose().finally(() => process.exit(0))
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

/**
 * 起動時に Arduino と判定できるポートがあれば接続する。接続はブラウザからの操作と同じ handlers.connect を通す
 * (シリアルへ触る第2経路を作らない)。見つからない・失敗した場合はログのみで、サーバは起動したまま。
 */
async function autoConnect(
  handlers: GatewayHandlers,
  state: GrblState,
  baudRate: number,
  log: DiagnosticLog,
): Promise<void> {
  let candidates
  try {
    candidates = findArduinoPorts(await handlers.listPorts())
  } catch (err) {
    console.error(`  自動接続: ポート一覧の取得に失敗しました: ${err instanceof Error ? err.message : String(err)}`)
    log.error('自動接続: ポート一覧の取得に失敗しました', err, { context: false })
    return
  }
  const target = candidates[0]
  if (!target) {
    console.log('  自動接続: Arduino が見つかりませんでした(ブラウザ UI から接続してください)')
    log.warn('自動接続: Arduino が見つかりませんでした')
    return
  }
  if (candidates.length > 1) {
    console.log(`  自動接続: 候補が複数あります(${candidates.map((p) => p.path).join(', ')})。先頭を使います`)
  }
  await handlers.connect(target.path, baudRate)
  if (state.getState().connection.connected) {
    console.log(`  自動接続: ${target.path} @ ${baudRate} に接続しました`)
  } else {
    // 失敗の理由(例外)は connect 側で診断ログへ記録済み。ここでは自動接続の文脈だけ残す。
    console.error(`  自動接続: ${target.path} への接続に失敗しました`)
    log.warn(`自動接続: ${target.path} への接続に失敗しました`)
  }
}

function handleHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  state: GrblState | null,
): void {
  const url = new URL(req.url ?? '/', 'http://localhost')

  // ヘルスチェック(設計書 §13.3): 稼働 + シリアル接続有無の軽量チェック。
  if (url.pathname === '/healthz') {
    const connected = state?.getState().connection.connected ?? false
    sendJson(res, 200, { ok: true, connected })
    return
  }

  // 末尾スラッシュ付きのルート(例: /pendant/)はスラッシュ無しへ正規化する。
  // ビルド済み index.html はアセットを相対パス(./assets/...)で参照しており(Electron の file://
  // 読み込みのため base='./')、/pendant/ のままだと /pendant/assets/... へ解決されて 404 になる。
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    res.writeHead(301, { Location: url.pathname.replace(/\/+$/, '') + url.search })
    res.end()
    return
  }

  serveStatic(url.pathname, res)
}

function serveStatic(pathname: string, res: http.ServerResponse): void {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''))
  const resolved = path.resolve(RENDERER_DIST, relative)

  // パストラバーサル対策: dist/ の外は配信しない。
  if (resolved !== RENDERER_DIST && !resolved.startsWith(RENDERER_DIST + path.sep)) {
    sendText(res, 403, 'Forbidden')
    return
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      // アセット以外(SPA のルート)は index.html にフォールバックする。
      if (path.extname(resolved) === '') {
        serveIndexFallback(res)
        return
      }
      sendText(res, 404, 'Not Found')
      return
    }
    res.writeHead(200, { 'Content-Type': CONTENT_TYPES[path.extname(resolved)] ?? 'application/octet-stream' })
    res.end(data)
  })
}

function serveIndexFallback(res: http.ServerResponse): void {
  fs.readFile(path.join(RENDERER_DIST, 'index.html'), (err, data) => {
    if (err) {
      sendText(res, 404, 'dist/ が見つかりません。先に npm run build を実行してください。')
      return
    }
    res.writeHead(200, { 'Content-Type': CONTENT_TYPES['.html'] })
    res.end(data)
  })
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function sendText(res: http.ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end(body)
}

main().catch((err) => {
  console.error(`起動に失敗しました: ${err instanceof Error ? err.message : String(err)}`)
  diagnosticLog?.error('起動に失敗しました', err, { context: false })
  process.exit(1)
})
