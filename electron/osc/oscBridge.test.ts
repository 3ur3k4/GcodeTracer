import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

// 実際の UDP ソケットを開かずに、ソケットのエラーの扱いだけを確かめる。
const ports: FakeUdpPort[] = []
class FakeUdpPort extends EventEmitter {
  sendImpl: () => void = () => {}
  constructor() {
    super()
    ports.push(this)
  }
  open(): void {
    queueMicrotask(() => this.emit('ready'))
  }
  close(): void {}
  send(): void {
    this.sendImpl()
  }
}
vi.mock('osc', () => ({ UDPPort: FakeUdpPort }))

const { OscBridge } = await import('./oscBridge')
const { GrblState } = await import('../grbl/state')

describe('OscBridge のエラー', () => {
  it('ソケットの error イベントでプロセスを落とさず、onError へ渡す', () => {
    const state = new GrblState()
    const onError = vi.fn()
    new OscBridge(state, onError).start()
    state.setOscSettings({ enabled: true })

    const err = new Error('EHOSTUNREACH')
    expect(() => ports.at(-1)!.emit('error', err)).not.toThrow()
    expect(onError).toHaveBeenCalledWith(err)
  })

  it('send が同期的に投げても状態の購読を止めず、onError へ渡す', async () => {
    const state = new GrblState()
    const onError = vi.fn()
    new OscBridge(state, onError).start()
    state.setOscSettings({ enabled: true })
    await Promise.resolve()
    ports.at(-1)!.sendImpl = () => {
      throw new Error('bad address')
    }

    expect(() => state.applyGrblEvent({ type: 'status', machineState: 'Idle', wpos: { x: 1, y: 0, z: 0 }, raw: '' })).not.toThrow()
    expect(onError).toHaveBeenCalledTimes(1)
  })
})
