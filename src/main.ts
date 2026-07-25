import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { ensureApi } from './remote/bootstrap'
import './styles/base.css'

// Electron では preload が window.api を注入済み。ブラウザ(リモート)では WS クライアントを注入する。
ensureApi()

createApp(App).use(createPinia()).mount('#app')
