/**
 * リモート運用モードの設定ローダ(Node 依存)。設計書 §13.2。
 * 優先順位: 起動引数 > 設定ファイル > 既定値。検証は shared/serverConfig.ts の zod スキーマで行う。
 * 不正値は起動時にエラーで停止し、黙って既定にフォールバックしない。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serverConfigSchema, type ServerConfig } from '../shared/serverConfig'

export interface CliArgs {
  /** --config <path>: 設定ファイルパスの上書き。 */
  configPath?: string
  /** --host <host> */
  host?: string
  /** --port <port> */
  port?: number
  /** --list-ports: シリアルデバイスを列挙して終了するサブコマンド。 */
  listPorts: boolean
}

/** 起動引数を解釈する。未知のオプションはエラーにして起動を止める(黙殺しない)。 */
export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = { listPorts: false }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    switch (token) {
      case '--list-ports':
        args.listPorts = true
        break
      case '--config':
        args.configPath = requireValue(argv, ++i, token)
        break
      case '--host':
        args.host = requireValue(argv, ++i, token)
        break
      case '--port': {
        const raw = requireValue(argv, ++i, token)
        const port = Number(raw)
        if (!Number.isInteger(port)) throw new Error(`--port には整数を指定してください: ${raw}`)
        args.port = port
        break
      }
      default:
        throw new Error(`不明な起動引数です: ${token}`)
    }
  }
  return args
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index]
  if (value === undefined) throw new Error(`${flag} には値が必要です`)
  return value
}

function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(base, 'gcode-tracer')
}

/** XDG 準拠の既定設定パス: $XDG_CONFIG_HOME/gcode-tracer/config.json(未設定なら ~/.config)。 */
export function defaultConfigPath(): string {
  return path.join(configDir(), 'config.json')
}

/**
 * 診断ログ(log/diagnosticLog.ts)の保存先。XDG ではログは状態データ扱いのため $XDG_STATE_HOME
 * (未設定なら ~/.local/state)の下に置く。設定ディレクトリには混ぜない。
 */
export function defaultLogDir(): string {
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state')
  return path.join(base, 'gcode-tracer', 'logs')
}

/**
 * ジョブキューの保存先(job/queueStore.ts)。設定ではなく実行の状態なので、診断ログと同じ XDG_STATE_HOME の下に置く。
 */
export function defaultQueuePath(): string {
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state')
  return path.join(base, 'gcode-tracer', 'queue.json')
}

/**
 * UI から変更された永続設定(settings/settingsStore.ts)の保存先。config.json と同じディレクトリの別ファイル。
 * config.json は人が編集するファイルのため、アプリからは書き換えない。
 */
export function defaultSettingsPath(): string {
  return path.join(configDir(), 'settings.json')
}

/**
 * 設定ファイル(存在すれば)と起動引数をマージし、スキーマで検証した設定を返す。
 * - ファイルが存在しない: 全て既定値で続行(エラーにしない)。
 * - ファイルが不正 JSON / 非オブジェクト / スキーマ違反: Error を投げて起動を止める。
 */
export function loadServerConfig(args: CliArgs): ServerConfig {
  const filePath = args.configPath ?? defaultConfigPath()
  const fromFile = readConfigFile(filePath)

  const fromArgs: Record<string, unknown> = {}
  if (args.host !== undefined) fromArgs.host = args.host
  if (args.port !== undefined) fromArgs.port = args.port

  const merged = { ...fromFile, ...fromArgs }
  const parsed = serverConfigSchema.safeParse(merged)
  if (!parsed.success) {
    throw new Error(`設定が不正です(${filePath}): ${parsed.error.message}`)
  }
  return parsed.data
}

function readConfigFile(filePath: string): Record<string, unknown> {
  let text: string
  try {
    text = fs.readFileSync(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(`設定ファイルの読み込みに失敗しました(${filePath}): ${String(err)}`)
  }

  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (err) {
    throw new Error(`設定ファイルの JSON 解析に失敗しました(${filePath}): ${String(err)}`)
  }

  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error(`設定ファイルはオブジェクトである必要があります(${filePath})`)
  }
  return json as Record<string, unknown>
}
