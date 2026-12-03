/**
 * キューの保存(queueStore.ts)と、保存からの復元(jobQueue.ts)。
 * 再起動の後に自分から機械を動かさないこと(動いている最中に終わっていたら stopped で人の確認を待つ)を確かめる。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobQueue, type JobQueueDeps } from './jobQueue'
import { createFileQueueStore, createMemoryQueueStore, type QueueStore } from './queueStore'
import { GrblState } from '../grbl/state'

const DELAY = 1000
const ORIGIN = { x: 0, y: 0, z: 0 }

/** 同じ保存先で JobQueue を作り直す(= 再起動)。 */
function boot(store: QueueStore) {
  const state = new GrblState()
  const started: { fileName: string; lines: readonly string[] }[] = []
  let originDone: ((ok: boolean) => void) | null = null
  const deps: JobQueueDeps = {
    state,
    startJob: vi.fn((fileName: string, lines: readonly string[]) => {
      started.push({ fileName, lines: [...lines] })
      return null
    }),
    returnToOrigin: vi.fn((onDone: (ok: boolean) => void) => {
      originDone = onDone
      return true
    }),
    signalReset: vi.fn(() => true),
    resetDelayMs: DELAY,
    store,
  }
  const queue = new JobQueue(deps)
  return {
    state,
    deps,
    queue,
    started,
    originDone: () => originDone,
    phase: () => state.getState().queue.phase,
    items: () => state.getState().queue.items,
    consoleText: () => state.getState().console.lines.map((l) => l.text).join('\n'),
  }
}

describe('JobQueue の保存と復元', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('積んだジョブは再起動後も残り、新しく積んだものと id が重ならない', () => {
    const store = createMemoryQueueStore()
    const first = boot(store)
    first.queue.add('a.gcode', ['G0 X1'])
    first.queue.add('b.gcode', ['G0 X2'])
    first.queue.dispose()

    const second = boot(store)
    expect(second.phase()).toBe('ready')
    expect(second.items().map((i) => [i.id, i.fileName, i.status])).toEqual([
      ['q1', 'a.gcode', 'pending'],
      ['q2', 'b.gcode', 'pending'],
    ])
    second.queue.add('c.gcode', ['G0 X3'])
    expect(second.items().map((i) => i.id)).toEqual(['q1', 'q2', 'q3'])

    // 本文も戻っていて、確認でそのまま始められる
    second.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(second.started).toEqual([{ fileName: 'a.gcode', lines: ['G0 X1'] }])
  })

  it('確認待ち・完了済みの局面もそのまま戻る(完了したジョブの本文は保存しない)', () => {
    const store = createMemoryQueueStore()
    const first = boot(store)
    first.queue.add('a.gcode', ['G0 X1'])
    first.queue.add('b.gcode', ['G0 X2'])
    first.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    first.queue.onJobComplete()
    first.originDone()?.(true)
    first.queue.onStatus('Idle', ORIGIN)
    expect(first.phase()).toBe('awaiting-confirm')
    expect(store.load()?.entries[0].lines).toEqual([])

    const second = boot(store)
    expect(second.phase()).toBe('awaiting-confirm')
    expect(second.items().map((i) => i.status)).toEqual(['done', 'pending'])
  })

  it('実行中に終わっていたら、動かさずに stopped で戻し、確認でそのジョブを先頭からやり直す', () => {
    const store = createMemoryQueueStore()
    const first = boot(store)
    first.queue.add('a.gcode', ['G0 X1', 'G0 X2'])
    first.queue.add('b.gcode', ['G0 X3'])
    first.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(first.phase()).toBe('running')
    // ここで電源断(dispose も abort も呼ばれない)

    const second = boot(store)
    expect(second.phase()).toBe('stopped')
    expect(second.items().map((i) => i.status)).toEqual(['failed', 'pending'])
    vi.advanceTimersByTime(DELAY * 10)
    expect(second.deps.startJob).not.toHaveBeenCalled()
    expect(second.deps.returnToOrigin).not.toHaveBeenCalled()
    expect(second.deps.signalReset).not.toHaveBeenCalled()
    expect(second.consoleText()).toContain('a.gcode のジョブの途中で止まっています')

    second.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    expect(second.started).toEqual([{ fileName: 'a.gcode', lines: ['G0 X1', 'G0 X2'] }])
    expect(second.items().map((i) => i.status)).toEqual(['running', 'pending'])
  })

  it('リセット待ちの間に終わっていても、stopped で戻す', () => {
    const store = createMemoryQueueStore()
    const first = boot(store)
    first.queue.add('a.gcode', ['G0 X1'])
    first.queue.confirm()
    expect(first.phase()).toBe('resetting')

    const second = boot(store)
    vi.advanceTimersByTime(DELAY * 10)
    expect(second.phase()).toBe('stopped')
    expect(second.deps.startJob).not.toHaveBeenCalled()
  })

  it('原点復帰の途中で終わっていたら stopped で戻し、確認では原点復帰だけをやり直す', () => {
    const store = createMemoryQueueStore()
    const first = boot(store)
    first.queue.add('a.gcode', ['G0 X1'])
    first.queue.add('b.gcode', ['G0 X2'])
    first.queue.confirm()
    vi.advanceTimersByTime(DELAY)
    first.queue.onJobComplete()
    expect(first.phase()).toBe('returning')

    const second = boot(store)
    expect(second.phase()).toBe('stopped')
    expect(second.items().map((i) => i.status)).toEqual(['done', 'pending'])
    expect(second.deps.returnToOrigin).not.toHaveBeenCalled()

    second.queue.confirm()
    expect(second.deps.returnToOrigin).toHaveBeenCalledTimes(1)
    expect(second.deps.startJob).not.toHaveBeenCalled()
    second.originDone()?.(true)
    second.queue.onStatus('Idle', ORIGIN)
    expect(second.phase()).toBe('awaiting-confirm')
  })

  it('消去したキューは再起動後も空', () => {
    const store = createMemoryQueueStore()
    const first = boot(store)
    first.queue.add('a.gcode', ['G0 X1'])
    first.queue.clear()

    const second = boot(store)
    expect(second.phase()).toBe('idle')
    expect(second.items()).toEqual([])
  })
})

describe('createFileQueueStore', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcode-tracer-queue-'))
  })
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('ファイルが無ければ null、保存したものは読み戻せる', () => {
    const file = path.join(dir, 'sub', 'queue.json')
    const store = createFileQueueStore(file)
    expect(store.load()).toBeNull()
    const saved = {
      version: 1 as const,
      nextId: 2,
      phase: 'ready' as const,
      currentId: null,
      returnInterrupted: false,
      entries: [{ item: { id: 'q1', fileName: 'a.gcode', lineCount: 1, status: 'pending' as const }, lines: ['G0 X1'] }],
    }
    store.save(saved)
    expect(createFileQueueStore(file).load()).toEqual(saved)
    expect(fs.existsSync(`${file}.tmp`)).toBe(false)
  })

  it('壊れたファイルでは起動を止めず、通知して空のキューで始める', () => {
    const file = path.join(dir, 'queue.json')
    fs.writeFileSync(file, '{ not json')
    const onError = vi.fn()
    expect(createFileQueueStore(file, onError).load()).toBeNull()
    expect(onError).toHaveBeenCalledTimes(1)

    fs.writeFileSync(file, JSON.stringify({ version: 1, phase: 'nope' }))
    expect(createFileQueueStore(file, onError).load()).toBeNull()
    expect(onError).toHaveBeenCalledTimes(2)
  })
})
