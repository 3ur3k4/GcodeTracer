/**
 * ジョブキューの中身(本文を含む)を再起動後も残すためのファイル保存を担う。
 * 読み書きするのは JSON ファイル 1 つだけで、キューの状態機械は持たない(保持者は jobQueue.ts)。
 * jobQueue.ts は起動時に load() した内容から復元し、局面や中身が変わるたびに save() で書き戻す。
 *
 * 本文(lines)を AppState に載せない不変条件は変わらない。ここに書くのはファイルだけで、push はしない。
 */
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { queueItemSchema, queuePhaseSchema } from '../../shared/ipcContract'

const persistedQueueSchema = z.object({
  version: z.literal(1),
  nextId: z.number().int().min(1),
  phase: queuePhaseSchema,
  // 止まったジョブ(または原点復帰を中断したジョブ)の id。確認でやり直す対象。
  currentId: z.string().nullable(),
  // 原点復帰の途中で止まった(ジョブ自体は完走している)。
  returnInterrupted: z.boolean(),
  entries: z.array(z.object({ item: queueItemSchema, lines: z.array(z.string()) })),
})

export type PersistedQueue = z.infer<typeof persistedQueueSchema>

export interface QueueStore {
  /** 保存が無い・読めないときは null(空のキューで始める)。 */
  load(): PersistedQueue | null
  save(queue: PersistedQueue): void
}

/**
 * filePath の JSON に保存する QueueStore。
 * - ファイルが無い: null を返す。
 * - 読めない / 壊れている: onError で通知し、null を返す(保存ファイルの破損でアプリを起動不能にしない)。
 * - 保存は一時ファイル経由の rename で行い、書き込み途中のファイルを残さない(電源断に備える)。
 */
export function createFileQueueStore(filePath: string, onError: (message: string) => void = () => {}): QueueStore {
  return {
    load() {
      let text: string
      try {
        text = fs.readFileSync(filePath, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          onError(`キューの保存ファイルの読み込みに失敗しました(${filePath}): ${String(err)}`)
        }
        return null
      }
      try {
        const parsed = persistedQueueSchema.safeParse(JSON.parse(text))
        if (parsed.success) return parsed.data
        onError(`キューの保存ファイルが不正なため空のキューで始めます(${filePath}): ${parsed.error.message}`)
      } catch (err) {
        onError(`キューの保存ファイルの JSON 解析に失敗したため空のキューで始めます(${filePath}): ${String(err)}`)
      }
      return null
    },

    save(queue) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        const tmpPath = `${filePath}.tmp`
        fs.writeFileSync(tmpPath, JSON.stringify(queue), 'utf8')
        fs.renameSync(tmpPath, filePath)
      } catch (err) {
        onError(`キューの保存に失敗しました(${filePath}): ${String(err)}`)
      }
    },
  }
}

/** 保存しない QueueStore(テスト用・保存先を渡さないとき)。save された値は load で返る。 */
export function createMemoryQueueStore(initial: PersistedQueue | null = null): QueueStore {
  let current = initial ? structuredClone(initial) : null
  return {
    load: () => (current ? structuredClone(current) : null),
    save: (queue) => {
      current = structuredClone(queue)
    },
  }
}
