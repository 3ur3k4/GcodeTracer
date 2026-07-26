/**
 * ペンダントのレンダラ限定の永続値(ペンダントUI仕様 §5.3)。
 *
 * いずれも CLAUDE.md の「表示設定」の条件を満たす(Main の挙動に影響しない / AppState に含まれない /
 * レンダラ内でのみ使う)。**コンポーネントから localStorage を直接触らず、必ずここを経由する。**
 */
import { ref, watch } from 'vue'

const JOG_STEP_KEY = 'pendant.jogStep'
const CENTER_TAB_KEY = 'pendant.centerTab'

/** ジョグのステップサイズ(mm)。デスクトップの JogSection と同じ選択肢。 */
export const JOG_STEPS = [0.1, 1, 10, 100] as const

export type CenterTab = 'path' | 'lines'

function loadJogStep(): number {
  const raw = localStorage.getItem(JOG_STEP_KEY)
  const n = raw !== null ? Number.parseFloat(raw) : Number.NaN
  // 保存値が選択肢から外れていたら既定へ戻す(手で書き換えられた場合の保険)
  return (JOG_STEPS as readonly number[]).includes(n) ? n : 1
}

function loadCenterTab(): CenterTab {
  return localStorage.getItem(CENTER_TAB_KEY) === 'lines' ? 'lines' : 'path'
}

// モジュールレベルの singleton。全コンポーネントが同じ ref を共有する。
const jogStep = ref<number>(loadJogStep())
const centerTab = ref<CenterTab>(loadCenterTab())

watch(jogStep, (value) => localStorage.setItem(JOG_STEP_KEY, String(value)))
watch(centerTab, (value) => localStorage.setItem(CENTER_TAB_KEY, value))

export function usePendantSettings() {
  return { jogStep, centerTab }
}
