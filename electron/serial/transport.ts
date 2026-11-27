/**
 * シリアルポートのlist/open/close/write/readのみを担う。GRBL構文(ok/error/ステータス報告等)を一切知らない。
 * 上位(grbl/parser.ts等)が生データをどう解釈するかには関与しない。
 */
import { SerialPort } from 'serialport'
import type { PortInfo } from '../../shared/ipcContract'

export interface Transport {
  list(): Promise<PortInfo[]>
  open(path: string, baudRate: number): Promise<void>
  close(): Promise<void>
  write(data: string): void
  isOpen(): boolean
  onData(listener: (chunk: string) => void): void
  onClose(listener: () => void): void
  /** ポートのエラー(EIO 等)。中身を上位へ渡すだけで、接続断の扱いは close 側で行う。 */
  onError(listener: (err: Error) => void): void
}

export class SerialTransport implements Transport {
  private port: SerialPort | null = null
  private dataListeners: Array<(chunk: string) => void> = []
  private closeListeners: Array<() => void> = []
  private errorListeners: Array<(err: Error) => void> = []

  async list(): Promise<PortInfo[]> {
    const ports = await SerialPort.list()
    return ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer, vendorId: p.vendorId?.toLowerCase() }))
  }

  open(path: string, baudRate: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const port = new SerialPort({ path, baudRate, autoOpen: false }, (err) => {
        if (err) reject(err)
      })
      port.open((err) => {
        if (err) {
          reject(err)
          return
        }
        port.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8')
          for (const listener of this.dataListeners) listener(text)
        })
        port.on('close', () => {
          this.port = null
          for (const listener of this.closeListeners) listener()
        })
        port.on('error', (err: Error) => {
          // 接続断は close イベント側で扱う。listener を必ず付けておくことでプロセス全体を落とさない。
          // 中身(EIO・書き込み失敗など)は原因追跡に要るため上位へ渡す。
          for (const listener of this.errorListeners) listener(err)
        })
        this.port = port
        resolve()
      })
    })
  }

  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.port) {
        resolve()
        return
      }
      this.port.close((err) => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  write(data: string): void {
    if (!this.port) throw new Error('Transport is not open')
    this.port.write(data)
  }

  isOpen(): boolean {
    return this.port !== null && this.port.isOpen
  }

  onData(listener: (chunk: string) => void): void {
    this.dataListeners.push(listener)
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener)
  }

  onError(listener: (err: Error) => void): void {
    this.errorListeners.push(listener)
  }
}
