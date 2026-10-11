import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFileSettingsStore, DEFAULT_SETTINGS } from './settingsStore'

const tmpDirs: string[] = []

function tmpPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gcode-tracer-settings-'))
  tmpDirs.push(dir)
  // 保存時に親ディレクトリを作ることも確かめるため、まだ存在しないサブディレクトリを指す。
  return path.join(dir, 'nested', 'settings.json')
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('createFileSettingsStore', () => {
  it('ファイルが無ければ既定値を返し、エラー通知もしない', () => {
    const onError = vi.fn()
    expect(createFileSettingsStore(tmpPath(), onError).load()).toEqual(DEFAULT_SETTINGS)
    expect(onError).not.toHaveBeenCalled()
  })

  it('保存した値を読み戻せる(親ディレクトリも作る)', () => {
    const file = tmpPath()
    createFileSettingsStore(file).save({ jobSettings: { returnToOriginOnComplete: true } })

    expect(createFileSettingsStore(file).load()).toEqual({ jobSettings: { returnToOriginOnComplete: true } })
    expect(fs.existsSync(`${file}.tmp`)).toBe(false)
  })

  it('壊れた JSON は既定値で続行し、通知する', () => {
    const file = tmpPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ not json')
    const onError = vi.fn()

    expect(createFileSettingsStore(file, onError).load()).toEqual(DEFAULT_SETTINGS)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('型の合わない値は既定値で続行し、通知する', () => {
    const file = tmpPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ jobSettings: { returnToOriginOnComplete: 'yes' } }))
    const onError = vi.fn()

    expect(createFileSettingsStore(file, onError).load()).toEqual(DEFAULT_SETTINGS)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('欠けたキーは既定値で埋める', () => {
    const file = tmpPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{}')

    expect(createFileSettingsStore(file).load()).toEqual(DEFAULT_SETTINGS)
  })
})
