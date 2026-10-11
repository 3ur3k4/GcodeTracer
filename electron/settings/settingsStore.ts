/**
 * UI から変更され、再起動後も残すべき設定(永続設定)のファイル保存を担う。
 * 読み書きするのは JSON ファイル 1 つだけで、AppState は持たない(保持者は grbl/state.ts)。
 * 起動時に load() した値を app.ts が state.ts へ反映し、変更時に save() で書き戻す。
 */
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

// 欠けたキーは既定値で埋める(古い保存ファイルや、項目を追加したあとの読み込みに備える)。
const persistedSettingsSchema = z.object({
  jobSettings: z
    .object({
      returnToOriginOnComplete: z.boolean().default(false),
    })
    .default({ returnToOriginOnComplete: false }),
})

export type PersistedSettings = z.output<typeof persistedSettingsSchema>

export interface SettingsStore {
  load(): PersistedSettings
  save(settings: PersistedSettings): void
}

export const DEFAULT_SETTINGS: PersistedSettings = persistedSettingsSchema.parse({})

/**
 * filePath の JSON に保存する SettingsStore。
 * - ファイルが無い: 既定値を返す。
 * - 読めない / 壊れている: onError で通知し、既定値を返す(設定ファイルの破損でアプリを起動不能にしない)。
 * - 保存は一時ファイル経由の rename で行い、書き込み途中のファイルを残さない。
 */
export function createFileSettingsStore(filePath: string, onError: (message: string) => void = () => {}): SettingsStore {
  return {
    load() {
      let text: string
      try {
        text = fs.readFileSync(filePath, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          onError(`設定ファイルの読み込みに失敗しました(${filePath}): ${String(err)}`)
        }
        return structuredClone(DEFAULT_SETTINGS)
      }
      try {
        const parsed = persistedSettingsSchema.safeParse(JSON.parse(text))
        if (parsed.success) return parsed.data
        onError(`設定ファイルが不正なため既定値を使います(${filePath}): ${parsed.error.message}`)
      } catch (err) {
        onError(`設定ファイルの JSON 解析に失敗したため既定値を使います(${filePath}): ${String(err)}`)
      }
      return structuredClone(DEFAULT_SETTINGS)
    },

    save(settings) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        const tmpPath = `${filePath}.tmp`
        fs.writeFileSync(tmpPath, JSON.stringify(settings, null, 2) + '\n', 'utf8')
        fs.renameSync(tmpPath, filePath)
      } catch (err) {
        onError(`設定の保存に失敗しました(${filePath}): ${String(err)}`)
      }
    },
  }
}

/** 保存しない SettingsStore(テスト用)。save された値は load で返る。 */
export function createMemorySettingsStore(initial: PersistedSettings = DEFAULT_SETTINGS): SettingsStore {
  let current = structuredClone(initial)
  return {
    load: () => structuredClone(current),
    save: (settings) => {
      current = structuredClone(settings)
    },
  }
}
