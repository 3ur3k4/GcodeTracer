/**
 * grbl/state.ts の状態変化を購読し、ワーク座標(WPos)をOSCで送信するのみを担う。
 * Renderer描画レートとは無関係に、状態が変化した時点で即座に送信する。
 */
import { UDPPort } from 'osc'
import type { GrblState } from '../grbl/state'
import type { AppState } from '../../shared/ipcContract'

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
