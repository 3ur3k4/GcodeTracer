import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import PendantApp from './pendant/PendantApp.vue'
import { ensureApi } from './remote/bootstrap'
import './styles/base.css'

// Electron では preload が window.api を注入済み。ブラウザ(リモート)では WS クライアントを注入する。
ensureApi()

// ルーティングは pathname の分岐のみ(Vue Router は導入しない / 設計書 §14.2)。
// 画面幅による自動切替はしない — タブレットでフル UI、スマホでペンダント、を利用者が URL で選ぶ。
const isPendant = window.location.pathname.startsWith('/pendant')

createApp(isPendant ? PendantApp : App).use(createPinia()).mount('#app')
