/**
 * ペンダントの操作可否の単一判定(ペンダントUI仕様 §3)。
 *
 * 可否は「リンク × 制御権 × 機械/ジョブ状態」の 3 軸で決まる。**判定を各コンポーネントに散らさず、
 * ここが返す真偽だけを使う**こと(条件が増えたときに取りこぼす箇所を作らないため)。
 *
 * これは UI の明示であって安全装置ではない。非制御クライアントの dispatch はサーバ側(WsGateway)でも
 * 破棄され、二重の防御になっている(設計書 §8)。
 */
import { computed } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useControl } from '@/composables/useControl'

export function usePendantGate() {
  const store = useAppStore()
  const control = useControl()

  const linkConnected = control.linkConnected
  const iAmController = control.iAmController
  const controlAvailable = control.controlAvailable

  const serialConnected = computed(() => store.connection.connected)
  const isAlarm = computed(() => store.grbl.machineState === 'Alarm')
  /** ジョブが走っているか。一時停止中も true(JobRunner は paused でも running を維持する)。 */
  const jobActive = computed(() => store.job.running)
  const paused = computed(() => store.job.paused)
  /** サーバにファイルが登録されているか。ローカルの表示用コピーではなくこちらで判定する(§14.7)。 */
  const jobLoaded = computed(() => store.job.loadedLines > 0)
  /** ジョブキューがリセット待ち・実行中・原点復帰中か。この間はサーバが手動の登録・開始を拒否する。 */
  const queueActive = computed(() => ['resetting', 'running', 'returning'].includes(store.queue.phase))
  /** 確認で次へ進める(またはやり直せる)局面か。 */
  const queueWaiting = computed(() => ['ready', 'awaiting-confirm', 'stopped'].includes(store.queue.phase))

  /** 全操作の前提: 経路が生きていて、かつ自分が制御権を持っている。 */
  const operable = computed(() => linkConnected.value && iAmController.value)
  /** 機械を触れる状態(上記に加えてシリアルが繋がっている)。 */
  const machineReady = computed(() => operable.value && serialConnected.value)
  /**
   * 動かして安全な状態(ジョブが走っておらず、キューのジョブの合間(リセット待ち・原点復帰)でもなく、
   * アラームでもない)。キューの合間の手動操作はサーバが拒否する。
   */
  const idle = computed(() => machineReady.value && !jobActive.value && !queueActive.value && !isAlarm.value)

  return {
    // 生の状態(表示用)
    linkConnected,
    iAmController,
    controlAvailable,
    serialConnected,
    isAlarm,
    jobActive,
    paused,
    jobLoaded,
    queueActive,

    // 操作可否(§3.2 の表と 1:1)
    canJog: idle,
    // 実行中・一時停止中のジョグは無効。デスクトップ(JogSection)は許しているが、手元にある
    // ペンダントでは誤爆の実害が大きく、実行中の手動ジョグは軌跡を壊すため意図的に厳しくする。
    canSetOrigin: idle,
    canGotoOrigin: idle,
    canHome: idle,
    canUnlock: computed(() => machineReady.value && isAlarm.value && !queueActive.value),
    canStart: computed(
      () => machineReady.value && jobLoaded.value && !jobActive.value && !isAlarm.value && !queueActive.value,
    ),
    canResume: computed(() => machineReady.value && paused.value),
    canPause: computed(() => machineReady.value && jobActive.value && !paused.value),
    // キューのリセット待ち・原点復帰の間(job.running は false)も止められるようにする。サーバの cancel が
    // キューも止める。一時停止はジョブの中だけ(合間に Feed Hold すると再開の手段が無い)。
    canStop: computed(() => machineReady.value && (jobActive.value || queueActive.value)),
    canSoftReset: machineReady,
    /** GRBL の設定値の読み込み($$)。機械は動かさないが送信を伴い、ジョブ中はサーバが拒否する。アラーム中も読める。 */
    canReadSettings: computed(() => machineReady.value && !jobActive.value && !queueActive.value),
    /**
     * ファイルの読み込み(登録)。機械は動かないためシリアル接続は不要だが、実行中・一時停止中は
     * サーバが拒否する(再開先が変わるため / §14.7)ので無効にする。デスクトップのような
     * 「停止して読み込む」はペンダントでは提供しない(手元での誤爆でジョブを失わないため)。
     */
    canLoadFile: computed(() => operable.value && !jobActive.value && !queueActive.value),
    /** キューの確認(次のジョブの開始・やり直し)。機械が開始できる状態で、キューが確認を待っているとき。 */
    canQueueConfirm: computed(
      () => machineReady.value && !jobActive.value && !isAlarm.value && queueWaiting.value,
    ),
    /** キューへの追加・未実行のものの削除。機械は動かないためシリアル接続は不要。 */
    canQueueEdit: operable,
    canQueueClear: computed(() => operable.value && !queueActive.value && store.queue.items.length > 0),
    /** 制御権の取得・解放はシリアル接続に依らない(接続前でも取れる)。 */
    canAcquire: computed(() => linkConnected.value && controlAvailable.value),
    canRelease: computed(() => linkConnected.value && iAmController.value),

    acquire: control.acquire,
    release: control.release,
  }
}
