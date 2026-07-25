/**
 * 制御権(設計書 §8)のレンダラ側判定。
 *
 * 自分の clientId(window.api.onControlId 経由: Electron は LOCAL_CONTROL_ID、リモートは hello の値)と
 * AppState.control.holderId を比較し、「自分が制御中か」「制御権が空いているか」を導出する。
 * Electron 版では holderId も自分の id も LOCAL_CONTROL_ID なので isRemote=false・常に制御中となり、
 * 制御 UI は表示されない(単一ローカル利用のため)。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { LOCAL_CONTROL_ID } from '@shared/ipcContract'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'

export function useControl() {
  const store = useAppStore()
  const ipc = useIpc()
  const myClientId = ref<string | null>(null)
  let dispose: (() => void) | null = null

  onMounted(() => {
    dispose = window.api.onControlId((id) => {
      myClientId.value = id
    })
  })
  onUnmounted(() => {
    dispose?.()
    dispose = null
  })

  // リモート運用(ブラウザ)かどうか。Electron は LOCAL_CONTROL_ID なので false。
  const isRemote = computed(() => myClientId.value !== null && myClientId.value !== LOCAL_CONTROL_ID)
  const holderId = computed(() => store.control.holderId)
  const iAmController = computed(
    () => myClientId.value !== null && myClientId.value === holderId.value,
  )
  const controlAvailable = computed(() => holderId.value === null)

  return {
    isRemote,
    iAmController,
    controlAvailable,
    holderId,
    acquire: () => ipc.acquireControl(),
    release: () => ipc.releaseControl(),
  }
}
