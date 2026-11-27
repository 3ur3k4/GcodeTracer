import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import PendantApp from './pendant/PendantApp.vue'
import { ensureApi } from './remote/bootstrap'
import { installErrorReporting } from './composables/useErrorReporting'
import './styles/base.css'

// Electron では preload が window.api を注入済み。ブラウザ(リモート)では WS クライアントを注入する。
ensureApi()

// ルーティングは pathname の分岐のみ(Vue Router は導入しない / 設計書 §14.2)。
const PENDANT_PATH = '/pendant'

/**
 * スマホ相当の端末がルート(/)を開いたときは、ペンダントへ寄せる(設計書 §14.2)。
 *
 * 判定は「粗いポインタ(タッチ) かつ 画面の短辺が小さい」こと。画面幅だけで判断すると、
 * デスクトップのウィンドウを縮めただけで切り替わってしまう。短辺で見るのは、横向きのスマホ
 * (例 844x390)も対象に含めるため。閾値 600px はスマホとタブレットの間にあり、iPad(短辺 768px 以上)は
 * フル UI のままになる。
 *
 * 抑止手段を必ず残す: `?desktop=1` を付けたルートは切り替えない(スマホでフル UI を見たい場合)。
 * ペンダント側のメニューからもこの URL を開ける。
 */
const PENDANT_MAX_SHORT_SIDE_PX = 600

function shouldRedirectToPendant(): boolean {
  if (window.location.pathname !== '/') return false
  if (new URLSearchParams(window.location.search).has('desktop')) return false
  // Electron(単一ローカル利用)は対象外。ブラウザで開いた場合のみ。
  if (window.api.mode !== 'remote') return false
  if (!window.matchMedia('(pointer: coarse)').matches) return false
  return Math.min(window.innerWidth, window.innerHeight) <= PENDANT_MAX_SHORT_SIDE_PX
}

if (shouldRedirectToPendant()) {
  // replace: 戻るボタンでルートへ戻ると再びリダイレクトされる(ループに見える)のを避ける
  // クエリは引き継ぐ(アクセスキーを保存できない環境では URL の ?key= が唯一の持ち主のため)
  window.location.replace(PENDANT_PATH + window.location.search)
} else {
  const isPendant = window.location.pathname.startsWith(PENDANT_PATH)
  const app = createApp(isPendant ? PendantApp : App).use(createPinia())
  installErrorReporting(app, isPendant ? 'pendant' : 'main')
  app.mount('#app')
}
