/**
 * ジョブキューの局面の遷移。単体(注入する関数を偽物にする)と、composition root 経由で MockTransport に
 * 2 本を流し切る通しの両方を見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobQueue, type JobQueueDeps } from './jobQueue'
import { GrblState } from '../grbl/state'
import { createApp } from '../app'
import { MockTransport } from '../serial/mockTransport'
import type { GatewayHandlers } from '../ipc/dispatcher'
import { createMemorySettingsStore } from '../settings/settingsStore'
import { DiagnosticLog, createMemorySink } from '../log/diagnosticLog'

const DELAY = 1000
const ORIGIN = { x: 0, y: 0, z: 0 }
const AWAY = { x: 12.5, y: 3, z: 0 }

function setupUnit(overrides: Partial<JobQueueDeps> = {}) {
  const state = new GrblState()
  const started: string[] = []
  let originDone: ((ok: boolean) => void) | null = null
  const deps: JobQueueDeps = {
    state,
    startJob: vi.fn((fileName: string) => {
      started.push(fileName)
      return null
    }),
    returnToOrigin: vi.fn((onDone: (ok: boolean) => void) => {
      originDone = onDone
      return true
    }),
    signalReset: vi.fn(() => true),
    resetDelayMs: DELAY,
    ...overrides,
  }
  const queue = new JobQueue(deps)
  const phase = () => state.getState().queue.phase
  const statuses = () => state.getState().queue.items.map((i) => i.status)
  /** 完走 → 原点復帰の ok → Idle の状態報告、までを進める。 */
  const finishJob = () => {
    queue.onJobComplete()
    originDone?.(true)
    queue.onStatus('Idle', ORIGIN)
  }
  return { state, deps, queue, started, phase, statuses, finishJob, originDone: () => originDone }
}

describe('JobQueue(単体)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('積むと ready になり、AppState には本文を載せない', () => {
    const { queue, state, phase } = setupUnit()
    queue.add('a.gcode', ['G0 X1', 'G0 X2'])

    expect(phase()).toBe('ready')
    expect(state.getState().queue.items).toEqual([{ id: 'q1', fileName: 'a.gcode', lineCount: 2, status: 'pending' }])
    expect(JSON.stringify(state.getState())).not.toContain('G0 X1')
  })

  it('確認でリセットの合図を送り、待ってから開始する', () => {
    const { queue, deps, started, phase } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])

    queue.confirm()
    expect(deps.signalReset).toHaveBeenCalledTimes(1)
    expect(phase()).toBe('resetting')
    expect(started).toEqual([])

    vi.advanceTimersByTime(DELAY)
    expect(started).toEqual(['a.gcode'])
    expect(phase()).toBe('running')
  })

  it('完走したら原点へ戻り、戻り終えて Idle になってから確認待ちになる。最後の 1 本の後は finished', () => {
    const { queue, deps, started, phase, statuses, originDone } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.add('b.gcode', ['G0 X2'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)

    queue.onJobComplete()
    expect(deps.returnToOrigin).toHaveBeenCalledTimes(1)
    expect(phase()).toBe('returning')

    // ok の前の Idle(まだ動き出していない時の報告)では終わらせない
    queue.onStatus('Idle', AWAY)
    expect(phase()).toBe('returning')
    originDone()?.(true)
    queue.onStatus('Run', AWAY)
    expect(phase()).toBe('returning')
    queue.onStatus('Idle', AWAY)
    expect(phase()).toBe('awaiting-confirm')
    expect(statuses()).toEqual(['done', 'pending'])

    // 確認するまで次は始まらない
    vi.advanceTimersByTime(DELAY * 10)
    expect(started).toEqual(['a.gcode'])

    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(started).toEqual(['a.gcode', 'b.gcode'])
    queue.onJobComplete()
    originDone()?.(true)
    queue.onStatus('Idle', ORIGIN)
    expect(phase()).toBe('finished')
    expect(statuses()).toEqual(['done', 'done'])
  })

  it('エラー停止では stopped で待機し、確認で止まったジョブを先頭からやり直す', () => {
    const { queue, started, phase, statuses, finishJob } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.add('b.gcode', ['G0 X2'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)

    queue.onJobHalt()
    expect(phase()).toBe('stopped')
    expect(statuses()).toEqual(['failed', 'pending'])
    vi.advanceTimersByTime(DELAY * 10)
    expect(started).toEqual(['a.gcode'])

    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(started).toEqual(['a.gcode', 'a.gcode'])
    finishJob()
    expect(statuses()).toEqual(['done', 'pending'])
    expect(phase()).toBe('awaiting-confirm')
  })

  it('原点復帰中のアラーム・原点復帰の error でも stopped になる', () => {
    const a = setupUnit()
    a.queue.add('a.gcode', ['G0 X1'])
    a.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    a.queue.onJobComplete()
    a.queue.onStatus('Alarm', AWAY)
    expect(a.phase()).toBe('stopped')

    const b = setupUnit()
    b.queue.add('a.gcode', ['G0 X1'])
    b.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    b.queue.onJobComplete()
    b.originDone()?.(false)
    expect(b.phase()).toBe('stopped')
  })

  it('リセット待ちの間に中断されたら、ジョブを始めない', () => {
    const { queue, started, phase } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.confirm()
    queue.abort('シリアル接続が切れました')
    vi.advanceTimersByTime(DELAY * 2)

    expect(started).toEqual([])
    expect(phase()).toBe('stopped')
  })

  it('開始できなければ stopped にする', () => {
    const { queue, phase } = setupUnit({ startJob: () => 'シリアルが接続されていません' })
    queue.add('a.gcode', ['G0 X1'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(phase()).toBe('stopped')
  })

  it('合図を送れなくてもジョブは始め、その旨をコンソールに残す', () => {
    const { queue, state, started } = setupUnit({ signalReset: () => false })
    queue.add('a.gcode', ['G0 X1'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(started).toEqual(['a.gcode'])
    expect(state.getState().console.lines.some((l) => l.text.includes('リセットの合図を送れませんでした'))).toBe(true)
  })

  it('原点復帰の ok の直後、動き出す前の Idle(原点から離れている)では終わらせない', () => {
    const { queue, phase, originDone } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.add('b.gcode', ['G0 X2'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    queue.onJobComplete()
    originDone()?.(true)

    queue.onStatus('Idle', AWAY)
    expect(phase()).toBe('returning')
    // 動かずに済んだ(すでに原点にいた)場合は、原点での Idle で終える
    queue.onStatus('Idle', ORIGIN)
    expect(phase()).toBe('awaiting-confirm')
  })

  it('原点復帰の途中で止まったら、ジョブは完了のまま。確認では原点復帰だけをやり直す', () => {
    const { queue, deps, started, phase, statuses, originDone } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.add('b.gcode', ['G0 X2'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    queue.onJobComplete()
    queue.abort('停止しました')
    expect(phase()).toBe('stopped')
    expect(statuses()).toEqual(['done', 'pending'])

    queue.confirm()
    expect(phase()).toBe('returning')
    expect(deps.returnToOrigin).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(DELAY * 2)
    expect(started).toEqual(['a.gcode'])

    originDone()?.(true)
    queue.onStatus('Idle', ORIGIN)
    expect(phase()).toBe('awaiting-confirm')
    expect(statuses()).toEqual(['done', 'pending'])
  })

  it('上限は未完了の本数で数え、完了したものは数えない', () => {
    const { queue, state, finishJob } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    finishJob()
    for (let i = 0; i < 100; i++) queue.add(`f${i}.gcode`, ['G0 X1'])
    expect(state.getState().queue.items).toHaveLength(101)
    queue.add('over.gcode', ['G0 X1'])
    expect(state.getState().queue.items).toHaveLength(101)
  })

  it('自分が始めていないジョブの完了・停止には反応しない', () => {
    const { queue, deps, phase } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.onJobComplete()
    queue.onJobHalt()
    expect(deps.returnToOrigin).not.toHaveBeenCalled()
    expect(phase()).toBe('ready')
  })

  it('外せるのは未実行のものだけ。実行中は消去できない', () => {
    const { queue, phase, statuses } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.add('b.gcode', ['G0 X2'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)

    queue.remove('q1')
    queue.clear()
    expect(statuses()).toEqual(['running', 'pending'])

    queue.remove('q2')
    expect(statuses()).toEqual(['running'])
    expect(phase()).toBe('running')
  })

  it('確認待ちで残りを外すと finished、finished に積み足すと ready', () => {
    const { queue, phase, finishJob } = setupUnit()
    queue.add('a.gcode', ['G0 X1'])
    queue.add('b.gcode', ['G0 X2'])
    queue.confirm()
    vi.advanceTimersByTime(DELAY)
    finishJob()
    expect(phase()).toBe('awaiting-confirm')

    queue.remove('q2')
    expect(phase()).toBe('finished')
    queue.add('c.gcode', ['G0 X3'])
    expect(phase()).toBe('ready')
  })
})

describe('JobQueue(composition root 経由)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setupApp() {
    const transport = new MockTransport()
    let handlers!: GatewayHandlers
    let state!: GrblState
    const app = createApp({
      createGateway: (s, h) => {
        state = s
        handlers = h
        return { start: vi.fn(), stop: vi.fn() }
      },
      createTransport: () => transport,
      revealFile: vi.fn(),
      settingsStore: createMemorySettingsStore(),
      diagnosticLog: new DiagnosticLog(createMemorySink()),
      queueResetDelayMs: DELAY,
    })
    return { app, transport, handlers: () => handlers, state: () => state }
  }

  /** マイクロタスク(MockTransport の応答)とタイマー(ポーリング・待ち)を交互に進める。 */
  async function run(ms: number): Promise<void> {
    for (let t = 0; t < ms; t += 50) {
      await vi.advanceTimersByTimeAsync(50)
    }
  }

  it('2 本を、確認 → 完走 → 原点復帰 → 確認待ち → 確認 → 完走 → finished と流し切る', async () => {
    const { app, transport, handlers, state } = setupApp()
    await handlers().connect('/dev/mock-grbl', 115200)

    handlers().queueAdd('a.gcode', ['G0 X1'])
    handlers().queueAdd('b.gcode', ['G0 X2'])
    handlers().queueConfirm()
    await run(DELAY + 1000)

    expect(state().getState().queue.phase).toBe('awaiting-confirm')
    const sent = () => transport.writes.filter((w) => w !== '?')
    expect(sent()).toEqual(['G0 X1\n', 'G90 G0 Z0\n', 'G0 X0 Y0\n'])

    // 確認するまで 2 本目は始まらない(上の expect)。確認で 2 本目を流し切る
    handlers().queueConfirm()
    await run(DELAY + 1000)
    expect(sent()).toEqual(['G0 X1\n', 'G90 G0 Z0\n', 'G0 X0 Y0\n', 'G0 X2\n', 'G90 G0 Z0\n', 'G0 X0 Y0\n'])
    expect(state().getState().queue.phase).toBe('finished')
    expect(state().getState().job.fileName).toBe('b.gcode')

    await app.dispose()
  })

  it('GRBL が予期せず再起動したら(ソフトリセットなしの起動メッセージ)、キューを止める', async () => {
    const { app, transport, handlers, state } = setupApp()
    await handlers().connect('/dev/mock-grbl', 115200)
    handlers().queueAdd('a.gcode', ['G0 X1'])
    handlers().queueConfirm()
    expect(state().getState().queue.phase).toBe('resetting')

    transport.emit("Grbl 1.1h ['$' for help]\r\n")
    expect(state().getState().queue.phase).toBe('stopped')
    await run(DELAY * 2)
    expect(transport.writes).not.toContain('G0 X1\n')
    await app.dispose()
  })

  it('キューが手で読み込んだ別のファイルを差し替えたら、コンソールに残す', async () => {
    const { app, handlers, state } = setupApp()
    await handlers().connect('/dev/mock-grbl', 115200)
    handlers().loadFile('part.gcode', ['G0 X9'])
    handlers().queueAdd('a.gcode', ['G0 X1'])
    handlers().queueConfirm()
    await run(DELAY + 1000)

    expect(state().getState().console.lines.map((l) => l.text)).toContain(
      '読み込み済みの part.gcode をキューの a.gcode に差し替えました',
    )
    await app.dispose()
  })

  it('キューの実行中は手動の読み込み・開始・ジョグを拒否する', async () => {
    const { app, transport, handlers, state } = setupApp()
    await handlers().connect('/dev/mock-grbl', 115200)
    handlers().queueAdd('a.gcode', ['G0 X1'])
    handlers().queueConfirm()

    handlers().loadFile('other.gcode', ['G0 Y9'])
    handlers().start(0)
    handlers().jog(1, 0, 0, 1)
    await run(DELAY + 1000)

    expect(transport.writes.filter((w) => w !== '?')).toEqual(['G0 X1\n', 'G90 G0 Z0\n', 'G0 X0 Y0\n'])
    expect(state().getState().job.fileName).toBe('a.gcode')
    await app.dispose()
  })

  it('停止(cancel)でキューは stopped になり、そのまま待機する', async () => {
    const { app, transport, handlers, state } = setupApp()
    await handlers().connect('/dev/mock-grbl', 115200)
    handlers().queueAdd('a.gcode', ['G0 X1'])
    handlers().queueAdd('b.gcode', ['G0 X2'])
    handlers().queueConfirm()
    handlers().cancel()
    await run(DELAY * 3)

    expect(state().getState().queue.phase).toBe('stopped')
    // ソフトリセット後の起動メッセージで GRBL 設定値の自動取得($$)が走るのは想定内。ジョブの行は送らない。
    expect(transport.writes.filter((w) => w !== '?' && w !== '\x18' && w !== '$$\n')).toEqual([])
    await app.dispose()
  })
})
