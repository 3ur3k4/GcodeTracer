/**
 * GRBL 1.1 の設定番号(`$N`)→ 名前・単位・値の読み下しの辞書。表示専用(errors.ts と同じ扱い)。
 *
 * - 応答の解析(`$N=値` を番号と値に分ける)は electron/grbl/parser.ts だけが行う。ここは番号と
 *   値の文字列を受け取り、人が読む言葉に置き換えるだけ。
 * - Main と画面の両方から import できるよう Node/Electron に依存しない。値は状態 push に載せず、
 *   画面側でここを引く(push を設定値の数だけ太らせないため)。
 * - 出典: https://github.com/gnea/grbl/wiki/Grbl-v1.1-Configuration
 * - 辞書に無い番号(grblHAL などの拡張)は名前なしで値だけを出す。
 */

export type GrblSettingKind = 'number' | 'boolean' | 'axisMask' | 'statusMask'

export type GrblSettingGroup = 'travel' | 'axis' | 'homing' | 'stepper' | 'other'

export interface GrblSettingInfo {
  /** 表の見出しに使う短い名前 */
  name: string
  /** ホバー(title)で出す説明 */
  description: string
  unit?: string
  kind: GrblSettingKind
  group: GrblSettingGroup
  /** 軸ごとの設定なら対象の軸 */
  axis?: 'X' | 'Y' | 'Z'
}

/** まとまりの表示順と見出し。可動域を確かめる用途が主なので、可動域とリミットを先頭に置く。 */
export const GRBL_SETTING_GROUPS: ReadonlyArray<{ id: GrblSettingGroup; label: string }> = [
  { id: 'travel', label: '可動域とリミット' },
  { id: 'axis', label: '軸ごとの移動' },
  { id: 'homing', label: 'ホーミング' },
  { id: 'stepper', label: 'ステッパとピン' },
  { id: 'other', label: 'その他' },
]

const AXES = ['X', 'Y', 'Z'] as const

function perAxis(
  base: number,
  make: (axis: (typeof AXES)[number]) => Omit<GrblSettingInfo, 'axis'>,
): Record<number, GrblSettingInfo> {
  const out: Record<number, GrblSettingInfo> = {}
  AXES.forEach((axis, i) => {
    out[base + i] = { ...make(axis), axis }
  })
  return out
}

export const GRBL_SETTINGS: Readonly<Record<number, GrblSettingInfo>> = {
  0: { name: 'ステップパルス幅', description: 'ステッパドライバへ送るステップパルスの長さ', unit: 'µs', kind: 'number', group: 'stepper' },
  1: { name: 'ステップ待機時間', description: '動作が止まってからモーターを無効にするまでの時間。255 で常に有効(保持)', unit: 'ms', kind: 'number', group: 'stepper' },
  2: { name: 'ステップ信号の反転', description: 'ステップパルスの極性を軸ごとに反転する', unit: 'mask', kind: 'axisMask', group: 'stepper' },
  3: { name: '回転方向の反転', description: 'モーターの回転方向を軸ごとに反転する', unit: 'mask', kind: 'axisMask', group: 'stepper' },
  4: { name: 'イネーブル信号の反転', description: 'ステッパの Enable ピンの論理を反転する', unit: 'bool', kind: 'boolean', group: 'stepper' },
  5: { name: 'リミット信号の反転', description: 'リミットスイッチ入力の論理を反転する(NC スイッチで使う)', unit: 'bool', kind: 'boolean', group: 'travel' },
  6: { name: 'プローブ信号の反転', description: 'プローブ入力の論理を反転する', unit: 'bool', kind: 'boolean', group: 'stepper' },
  10: { name: '状態報告の内容', description: '状態報告に MPos と WPos のどちらを載せるか、バッファの状態を載せるか', unit: 'mask', kind: 'statusMask', group: 'other' },
  11: { name: 'コーナーの許容差', description: 'Junction deviation。角を曲がるときに落とす速度の目安', unit: 'mm', kind: 'number', group: 'other' },
  12: { name: '円弧の許容差', description: 'G2/G3 を直線に分割するときの許容誤差', unit: 'mm', kind: 'number', group: 'other' },
  13: { name: 'インチで報告', description: '状態報告の単位をインチにする', unit: 'bool', kind: 'boolean', group: 'other' },
  20: { name: 'ソフトリミット', description: 'ホーミング後、最大移動量($130〜$132)を超える指令をアラームで止める。ホーミングが有効であることが前提', unit: 'bool', kind: 'boolean', group: 'travel' },
  21: { name: 'ハードリミット', description: 'リミットスイッチが反応したら即座に止めてアラームにする', unit: 'bool', kind: 'boolean', group: 'travel' },
  22: { name: 'ホーミング', description: 'ホーミング($H)を有効にする。有効だと起動時はアラームでロックされる', unit: 'bool', kind: 'boolean', group: 'homing' },
  23: { name: 'ホーミング方向の反転', description: 'ホーミングで向かう方向を軸ごとに反転する(既定は正方向)', unit: 'mask', kind: 'axisMask', group: 'homing' },
  24: { name: 'ホーミングの位置決め速度', description: 'スイッチを見つけたあと、ゆっくり当て直すときの速度', unit: 'mm/min', kind: 'number', group: 'homing' },
  25: { name: 'ホーミングの探索速度', description: 'スイッチを探して動くときの速度', unit: 'mm/min', kind: 'number', group: 'homing' },
  26: { name: 'ホーミングのデバウンス', description: 'スイッチの反応を確かめるまでの待ち時間', unit: 'ms', kind: 'number', group: 'homing' },
  27: { name: 'ホーミングの引き戻し距離', description: 'ホーミング後にスイッチから離れる距離', unit: 'mm', kind: 'number', group: 'homing' },
  30: { name: '主軸の最高回転数', description: 'S 値の上限(PWM 最大に対応する値)', unit: 'RPM', kind: 'number', group: 'other' },
  31: { name: '主軸の最低回転数', description: 'S 値の下限', unit: 'RPM', kind: 'number', group: 'other' },
  32: { name: 'レーザーモード', description: '移動中も止まらずに出力を切り替えるレーザー向けの動作にする', unit: 'bool', kind: 'boolean', group: 'other' },
  ...perAxis(100, (a) => ({ name: `${a} ステップ数`, description: `${a} 軸が 1 mm 進むのに要るステップ数`, unit: 'step/mm', kind: 'number', group: 'axis' })),
  ...perAxis(110, (a) => ({ name: `${a} 最高速度`, description: `${a} 軸の最高速度(G0 の速度にもなる)`, unit: 'mm/min', kind: 'number', group: 'axis' })),
  ...perAxis(120, (a) => ({ name: `${a} 加速度`, description: `${a} 軸の加速度`, unit: 'mm/s²', kind: 'number', group: 'axis' })),
  ...perAxis(130, (a) => ({ name: `${a} 最大移動量`, description: `${a} 軸の可動範囲。ソフトリミット($20)とホーミングで使う`, unit: 'mm', kind: 'number', group: 'travel' })),
}

export function getGrblSettingInfo(id: number): GrblSettingInfo | undefined {
  return GRBL_SETTINGS[id]
}

/**
 * 値の読み下し(例: マスク 5 → 「X・Z」)。数値の設定は読み下しが要らないので undefined。
 * 値が整数として読めないときも undefined(生データだけを見せる)。
 */
export function describeGrblSettingValue(id: number, value: string): string | undefined {
  const info = GRBL_SETTINGS[id]
  if (!info || info.kind === 'number') return undefined
  if (!/^\d+$/.test(value)) return undefined
  const n = Number(value)
  switch (info.kind) {
    case 'boolean':
      return n === 0 ? '無効' : n === 1 ? '有効' : undefined
    case 'axisMask': {
      const axes = AXES.filter((_, i) => (n & (1 << i)) !== 0)
      return axes.length === 0 ? 'なし' : axes.join('・')
    }
    case 'statusMask': {
      const parts = [(n & 1) !== 0 ? 'MPos' : 'WPos']
      if ((n & 2) !== 0) parts.push('バッファ')
      return parts.join(' + ')
    }
  }
}
