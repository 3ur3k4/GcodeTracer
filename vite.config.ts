import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron/simple'

// dev:server では、ページを配信する Vite dev サーバ(5173)と WS バックエンド(server.ts / 既定8080)が
// 別オリジンになる。index.html の `default-src 'self'`(connect-src のフォールバック)のままだと
// ブラウザが WS 接続を拒否し、hello が届かず isRemote が false のままになる。
// 本番(server.ts が dist を配信・WS も同一オリジン)では 'self' で足りるため、dev の serve 時のみ緩める。
function devCspPlugin(): Plugin {
  return {
    name: 'gcode-tracer:dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/,
        '$1$2; connect-src \'self\' ws: wss:$3',
      )
    },
  }
}

// `--mode server`(dev:server)ではレンダラの Vite dev サーバのみを起動し、Electron は立ち上げない
// (ヘッドレスな Pi 上でブラウザ UI を HMR 開発するため)。WS バックエンドは別プロセスの server.ts が担う。
export default defineConfig(({ mode }) => {
  const headless = mode === 'server'
  return {
    plugins: [
      vue(),
      ...(headless
        ? [devCspPlugin()]
        : [
            electron({
              main: {
                entry: 'electron/main.ts',
                vite: {
                  build: {
                    outDir: 'dist-electron',
                    // serialportはネイティブアドオン(.node)を動的に解決するため、バンドルせずnode_modulesから
                    // そのままrequireさせる(バンドルするとプリビルド探索ロジックが壊れ、ABI不一致エラーになる)。
                    // Vite 8はRolldownを既定バンドラとして使うため、rollupOptionsではなくrolldownOptionsで指定する。
                    rolldownOptions: { external: ['serialport', '@serialport/bindings-cpp'] },
                  },
                },
              },
              preload: {
                input: fileURLToPath(new URL('electron/preload.ts', import.meta.url)),
                vite: {
                  build: { outDir: 'dist-electron' },
                },
              },
              renderer: {},
            }),
          ]),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
      },
    },
    test: {
      environment: 'node',
      include: ['electron/**/*.test.ts'],
    },
  }
})
