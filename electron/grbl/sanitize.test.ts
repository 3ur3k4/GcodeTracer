import { describe, expect, it } from 'vitest'
import { sanitizeGcodeLine } from './sanitize'

describe('sanitizeGcodeLine', () => {
  it('括弧コメントを取り除く(行の途中・複数でも)', () => {
    expect(sanitizeGcodeLine('G1 X10 (外周) Y20 (2つ目)')).toBe('G1 X10  Y20')
  })

  it('; 以降を取り除く', () => {
    expect(sanitizeGcodeLine('G0 X0 Y0 ; 原点へ')).toBe('G0 X0 Y0')
  })

  it('; は括弧コメント内なら区切りとみなさない', () => {
    expect(sanitizeGcodeLine('G1 X1 (a;b) Y2')).toBe('G1 X1  Y2')
  })

  it('コメントだけの行は空文字になる(行は消さない)', () => {
    expect(sanitizeGcodeLine('(スケッチ: 花)')).toBe('')
    expect(sanitizeGcodeLine('; ペンを上げる')).toBe('')
  })

  it('閉じていない括弧コメントは行末までをコメントとみなす', () => {
    expect(sanitizeGcodeLine('G1 X1 (閉じ忘れ')).toBe('G1 X1')
  })

  it('コメント外に残った非ASCIIも取り除く(拡張リアルタイムコマンドの誤作動防止)', () => {
    expect(sanitizeGcodeLine('G1 X１0')).toBe('G1 X0')
  })

  it('ASCII だけの行はそのまま(前後の空白と改行のみ除く)', () => {
    expect(sanitizeGcodeLine('  $H\n')).toBe('$H')
    expect(sanitizeGcodeLine('G10 L20 P0 X0')).toBe('G10 L20 P0 X0')
  })

  it('行内の改行・制御文字は空白に置き換える(1件のキュー項目に ok が2つ返るのを防ぐ)', () => {
    expect(sanitizeGcodeLine('G0 X1\nG0 X2')).toBe('G0 X1 G0 X2')
    expect(sanitizeGcodeLine('G0\x18 X1\r')).toBe('G0  X1')
  })

  it('行内のリアルタイム文字 ? ! ~ を取り除く(専用経路以外から送らない)', () => {
    expect(sanitizeGcodeLine('G1 X1 ! Y2')).toBe('G1 X1  Y2')
    expect(sanitizeGcodeLine('?')).toBe('')
    expect(sanitizeGcodeLine('~G0 X0')).toBe('G0 X0')
  })
})
