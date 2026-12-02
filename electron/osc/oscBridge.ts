/**
 * grbl/state.ts の状態変化を購読し、ワーク座標(WPos)をOSCで送信する。
 * Renderer描画レートとは無関係に、状態が変化した時点で即座に送信する。
 * もう 1 つ、ジョブキューが次のジョブを始める前の「リセットの合図」(sendReset)を同じ送信先へ送る。
 */
import { UDPPort } from 'osc'
import type { GrblState } from '../grbl/state'
import type { AppState } from '../../shared/ipcContract'

/** ジョブキューが次のジョブを始める前に送るリセットの合図。 */
export const OSC_ADDRESS_RESET = '/gcodeTracer/reset'

export class OscBridge {
  private readonly state: GrblState
  private readonly onError: (err: unknown) => void
  private unsubscribe: (() => void) | null = null
  private port: UDPPort | null = null
  private portReady = false
  private appliedSettings: AppState['osc'] | null = null
  private lastSentKey = ''

  /**
   * onError: ソケットのエラー(送信先不正・ネットワーク断など)。座標が変わるたびに送るため同じエラーが
   * 高頻度で繰り返されうる。間引きは受け手(診断ログ)に任せ、ここでは渡すだけにする。
   */
  constructor(state: GrblState, onError: (err: unknown) => void = () => {}) {
    this.state = state
    this.onError = onError
  }

  start(): void {
    this.unsubscribe = this.state.onChange((appState) => this.handleChange(appState))
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.closePort()
  }

  /**
   * リセットの合図(`/gcodeTracer/reset`、引数なし)を送る。受け手(映像側など)が描画を最初からにするための合図で、
   * 何をするかは受け手が決める。送信先は座標と同じ。OSC が無効・準備中なら送らずに false を返す。
   */
  sendReset(): boolean {
    if (!this.appliedSettings?.enabled || !this.portReady || !this.port) return false
    try {
      this.port.send({ address: OSC_ADDRESS_RESET, args: [] }, this.appliedSettings.ip, this.appliedSettings.port)
      // 受け手は描画を消すので、今の位置が前回と同じでも次の変化で送り直す(描き始めの点を欠かさない)。
      this.lastSentKey = ''
      return true
    } catch (err) {
      this.onError(err)
      return false
    }
  }

  private handleChange(appState: AppState): void {
    this.syncPort(appState.osc)
    if (!appState.osc.enabled || !this.portReady || !this.port) return

    const { wpos } = appState.grbl
    const key = `${wpos.x},${wpos.y},${wpos.z}`
    if (key === this.lastSentKey) return
    this.lastSentKey = key

    try {
      this.port.send(
        {
          address: '/gcodeTracer/position',
          args: [
            { type: 'f', value: wpos.x },
            { type: 'f', value: wpos.y },
            { type: 'f', value: wpos.z },
          ],
        },
        appState.osc.ip,
        appState.osc.port,
      )
    } catch (err) {
      // 不正な送信先などで同期的に投げられることがある。状態の購読ごと止めないよう、ここで受ける。
      this.onError(err)
    }
  }

  private syncPort(settings: AppState['osc']): void {
    const sameTarget =
      this.appliedSettings?.ip === settings.ip && this.appliedSettings?.port === settings.port
    if (this.appliedSettings?.enabled === settings.enabled && sameTarget) return
    this.appliedSettings = settings

    this.closePort()
    if (!settings.enabled) return

    const port = new UDPPort({ localAddress: '0.0.0.0', localPort: 0, metadata: true })
    port.on('ready', () => {
      this.portReady = true
    })
    // 'error' の listener が無いと EventEmitter は例外を投げ、プロセス全体が落ちる。
    port.on('error', (err: unknown) => this.onError(err))
    port.open()
    this.port = port
  }

  private closePort(): void {
    this.port?.close()
    this.port = null
    this.portReady = false
    this.lastSentKey = ''
  }
}
