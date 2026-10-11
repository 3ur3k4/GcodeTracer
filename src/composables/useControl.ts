/**
 * 制御権(設計書 §8)のレンダラ側判定。
 *
 * 自分の clientId(window.api.onControlId 経由: Electron は LOCAL_CONTROL_ID、リモートは hello の値)と
 * AppState.control.holderId を比較し、「自分が制御中か」「制御権が空いているか」を導出する。
 * Electron 版では holderId も自分の id も LOCAL_CONTROL_ID なので常に制御中となり、制御 UI は
 * 表示されない(単一ローカル利用のため)。
 *
 * リモートかどうかの判定は `window.api.mode`(境界実装そのものが持つ種別)で行う。clientId は WS の
 * hello 受信まで届かないため、これを判定に使うと未接続時に Electron と区別がつかなくなる。接続状態は
 * `linkConnected` として別に公開し、UI が「未接続」を明示できるようにする。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useIpc } from '@/composables/useIpc'

export function useControl() {
  const store = useAppStore()
  const ipc = useIpc()
  const myClientId = ref<string | null>(null)
  const linkConnected = ref(false)
  const disposers: Array<() => void> = []

  onMounted(() => {
    disposers.push(
      window.api.onControlId((id) => {
        myClientId.value = id
      }),
      window.api.onLink((connected) => {
        linkConnected.value = connected
      }),
    )
  })
  onUnmounted(() => {
    for (const dispose of disposers.splice(0)) dispose()
  })

  // リモート運用(ブラウザ)かどうか。境界実装の種別で決まり、接続状態には左右されない。
  const isRemote = computed(() => window.api.mode === 'remote')
  const holderId = computed(() => store.control.holderId)
  // 切断中は「制御中」とみなさない。holderId は切断前の最後のスナップショットのまま残るが、
  // その間の操作はサーバに届かない(wsClient が破棄する)ため、操作 UI は無効にしておく。
  // Electron は onLink が常に true を返すので影響しない。
  const iAmController = computed(
    () => linkConnected.value && myClientId.value !== null && myClientId.value === holderId.value,
  )
  const controlAvailable = computed(() => holderId.value === null)
  // 機械操作の UI を有効にしてよいか。各コンポーネントはこれだけを見る(判定を散らさない)。
  // Electron は常に true。リモートは「サーバと繋がっていて、かつ自分が制御権を持つ」ときだけ true。
  const canOperate = computed(() => !isRemote.value || iAmController.value)

  return {
    isRemote,
    linkConnected,
    iAmController,
    controlAvailable,
    canOperate,
    holderId,
    acquire: () => ipc.acquireControl(),
    release: () => ipc.releaseControl(),
  }
}
