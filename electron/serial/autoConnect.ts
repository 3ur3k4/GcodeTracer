/**
 * サーバ起動時の自動接続先選び。ポート一覧から Arduino と判定できるものを 1 つ選ぶだけの純粋関数。
 * USB の識別情報(Vendor ID / manufacturer)のみを見る。GRBL かどうかの判定(応答の解釈)はしない。
 */
import type { PortInfo } from '../../shared/ipcContract'

// 純正 Arduino(Arduino LLC / Arduino SRL)の USB Vendor ID。
const ARDUINO_VENDOR_IDS = new Set(['2341', '2a03'])
// 互換ボード(Arduino Nano/Uno クローン等)で定番の USB シリアル変換 IC: WCH CH340。
const CLONE_VENDOR_IDS = new Set(['1a86'])

function rank(port: PortInfo): number {
  const vendorId = port.vendorId?.toLowerCase()
  if ((vendorId && ARDUINO_VENDOR_IDS.has(vendorId)) || /arduino/i.test(port.manufacturer ?? '')) return 0
  if (vendorId && CLONE_VENDOR_IDS.has(vendorId)) return 1
  return -1
}

/**
 * 自動接続の候補を優先度順(純正 → 互換、同順位はパス順)に返す。Pi 内蔵 UART(/dev/ttyAMA* 等)は含まれない。
 * 先頭が接続先。複数ある場合の扱い(ログ出力等)は呼び出し側が決める。
 */
export function findArduinoPorts(ports: PortInfo[]): PortInfo[] {
  return ports
    .map((port) => ({ port, rank: rank(port) }))
    .filter((c) => c.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.port.path.localeCompare(b.port.path))
    .map((c) => c.port)
}
