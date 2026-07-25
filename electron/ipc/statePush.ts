/**
 * 状態 push の「変化検知 + throttle + coalesce」ロジック。IpcGateway と WsGateway で共有する。
 *
 * セマンティクス(設計書 §3 / §10, 要件定義 §6.4):
 * - 直前に送った状態と JSON が同一なら送らない(変化があった時のみ)。
 * - 最短 intervalMs 間隔でしか flush しない(throttle)。
 * - 間隔内に複数変化しても、flush 時点の最新スナップショットのみを 1 回送る(coalesce)。
 *
 * flush の実体(Electron IPC への send / 全 WebSocket への broadcast)は呼び出し側が注入する。
 */
import type { AppState } from '../../shared/ipcContract'

export class StatePushThrottle {
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  private pendingState: AppState | null = null
  private lastPushedJson = ''
  private lastFlushAt = 0

  constructor(
    private readonly intervalMs: number,
    private readonly flush: (state: AppState) => void,
  ) {}

  schedule(state: AppState): void {
    const json = JSON.stringify(state)
    if (json === this.lastPushedJson) return
    this.pendingState = state

    const elapsed = Date.now() - this.lastFlushAt
    if (elapsed >= this.intervalMs) {
      this.doFlush()
    } else if (!this.pushTimer) {
      this.pushTimer = setTimeout(() => this.doFlush(), this.intervalMs - elapsed)
    }
  }

  stop(): void {
    if (this.pushTimer) {
      clearTimeout(this.pushTimer)
      this.pushTimer = null
    }
  }

  private doFlush(): void {
    this.pushTimer = null
    if (!this.pendingState) return
    const json = JSON.stringify(this.pendingState)
    if (json !== this.lastPushedJson) {
      this.lastPushedJson = json
      this.lastFlushAt = Date.now()
      this.flush(this.pendingState)
    }
    this.pendingState = null
  }
}
