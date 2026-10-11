import { describe, expect, it } from 'vitest'
import { findArduinoPorts } from './autoConnect'

describe('findArduinoPorts', () => {
  it('Arduino の Vendor ID を持つポートを選び、内蔵 UART は除外する', () => {
    const ports = [
      { path: '/dev/ttyAMA10' },
      { path: '/dev/ttyACM0', manufacturer: 'Arduino (www.arduino.cc)', vendorId: '2341' },
    ]
    expect(findArduinoPorts(ports).map((p) => p.path)).toEqual(['/dev/ttyACM0'])
  })

  it('Vendor ID が無くても manufacturer に Arduino を含めば候補にする', () => {
    expect(findArduinoPorts([{ path: '/dev/ttyACM1', manufacturer: 'Arduino LLC' }])).toHaveLength(1)
  })

  it('純正を互換(CH340)より優先し、同順位はパス順に並べる', () => {
    const ports = [
      { path: '/dev/ttyUSB0', vendorId: '1a86' },
      { path: '/dev/ttyACM1', vendorId: '2A03' },
      { path: '/dev/ttyACM0', vendorId: '2341' },
    ]
    expect(findArduinoPorts(ports).map((p) => p.path)).toEqual(['/dev/ttyACM0', '/dev/ttyACM1', '/dev/ttyUSB0'])
  })

  it('該当が無ければ空配列', () => {
    expect(findArduinoPorts([{ path: '/dev/ttyS0' }, { path: '/dev/ttyUSB0', vendorId: '0403' }])).toEqual([])
  })
})
