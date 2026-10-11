import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadServerConfig, parseCliArgs } from './serverConfig'

const tmpFiles: string[] = []

function writeTmpConfig(content: string): string {
  const file = path.join(os.tmpdir(), `gt-config-${Math.random().toString(36).slice(2)}.json`)
  fs.writeFileSync(file, content)
  tmpFiles.push(file)
  return file
}

afterEach(() => {
  for (const f of tmpFiles.splice(0)) fs.rmSync(f, { force: true })
})

describe('parseCliArgs', () => {
  it('host / port / config / list-ports を解釈する', () => {
    const args = parseCliArgs(['--host', '0.0.0.0', '--port', '9000', '--config', '/tmp/x.json', '--list-ports'])
    expect(args).toEqual({ host: '0.0.0.0', port: 9000, configPath: '/tmp/x.json', listPorts: true })
  })

  it('不明な引数はエラーにする', () => {
    expect(() => parseCliArgs(['--bogus'])).toThrow(/不明な起動引数/)
  })

  it('--port に非整数を渡すとエラーにする', () => {
    expect(() => parseCliArgs(['--port', 'abc'])).toThrow(/整数/)
  })

  it('値のないフラグはエラーにする', () => {
    expect(() => parseCliArgs(['--host'])).toThrow(/値が必要/)
  })
})

describe('loadServerConfig', () => {
  it('ファイルが無ければ全て既定値', () => {
    const cfg = loadServerConfig({ configPath: '/nonexistent/does-not-exist.json', listPorts: false })
    expect(cfg).toEqual({
      host: '0.0.0.0',
      port: 8080,
      osc: { ip: '127.0.0.1', port: 9000, enabled: false },
      serial: { autoConnect: true, baudRate: 115200 },
    })
  })

  it('ファイルの値を読み、既定を上書きする(osc は部分指定でも他は既定)', () => {
    const file = writeTmpConfig(JSON.stringify({ port: 3000, osc: { enabled: true } }))
    const cfg = loadServerConfig({ configPath: file, listPorts: false })
    expect(cfg.port).toBe(3000)
    expect(cfg.osc).toEqual({ ip: '127.0.0.1', port: 9000, enabled: true })
  })

  it('起動引数はファイルより優先される', () => {
    const file = writeTmpConfig(JSON.stringify({ host: '127.0.0.1', port: 3000 }))
    const cfg = loadServerConfig({ configPath: file, host: '0.0.0.0', port: 8888, listPorts: false })
    expect(cfg.host).toBe('0.0.0.0')
    expect(cfg.port).toBe(8888)
  })

  it('スキーマ違反(範囲外ポート)は起動エラーにする', () => {
    const file = writeTmpConfig(JSON.stringify({ port: 70000 }))
    expect(() => loadServerConfig({ configPath: file, listPorts: false })).toThrow(/設定が不正/)
  })

  it('publicPort は accessKey と組で使える', () => {
    const file = writeTmpConfig(JSON.stringify({ port: 8080, publicPort: 8081, accessKey: 'k'.repeat(16) }))
    const cfg = loadServerConfig({ configPath: file, listPorts: false })
    expect(cfg.publicPort).toBe(8081)
  })

  it('accessKey 無しの publicPort は起動エラーにする(キー無しの公開入口を作らない)', () => {
    const file = writeTmpConfig(JSON.stringify({ publicPort: 8081 }))
    expect(() => loadServerConfig({ configPath: file, listPorts: false })).toThrow(/accessKey が必要/)
  })

  it('publicPort が port と同じなら起動エラーにする', () => {
    const file = writeTmpConfig(JSON.stringify({ port: 8080, publicPort: 8080, accessKey: 'k'.repeat(16) }))
    expect(() => loadServerConfig({ configPath: file, listPorts: false })).toThrow(/別の番号/)
  })

  it('不正 JSON は起動エラーにする', () => {
    const file = writeTmpConfig('{ not json')
    expect(() => loadServerConfig({ configPath: file, listPorts: false })).toThrow(/JSON 解析/)
  })

  it('オブジェクト以外のトップレベルは起動エラーにする', () => {
    const file = writeTmpConfig('[1,2,3]')
    expect(() => loadServerConfig({ configPath: file, listPorts: false })).toThrow(/オブジェクト/)
  })
})
