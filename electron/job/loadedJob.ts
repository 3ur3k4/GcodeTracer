/**
 * 「ロード済みジョブ」(実行対象のGコード本文)の単一保持者(設計書 §14.7)。
 *
 * ジョブは「登録(load-file)」と「開始(start)」に分かれ、lines を持つのはここだけになる。
 * これにより、ファイルを読み込んでいないクライアント(ペンダント等)からも開始・再開でき、
 * 制御クライアントが切断してもジョブの再開手段が失われない。
 *
 * 不変条件:
 * - lines は AppState に載せない。載せるのはファイル名と行数のみ(状態pushは最大10Hzの全クライアント
 *   broadcast であり、巨大配列を含めてはならない)。本文の取得は request/response で1回だけ行う。
 * - 接続(シリアル)のライフサイクルからは独立している。切断・再接続では失われず、破棄は
 *   次の load による置換 / 明示的な clear / プロセス終了のいずれか。
 * - 実行中の差し替え可否(拒否)は呼び出し側(app.ts)が判断する。ここは保持のみを担う。
 */
import type { JobLines } from '../../shared/ipcContract'

export class LoadedJob {
  private fileName: string | null = null
  private lines: readonly string[] = []

  load(fileName: string, lines: readonly string[]): void {
    this.fileName = fileName
    this.lines = [...lines]
  }

  clear(): void {
    this.fileName = null
    this.lines = []
  }

  isEmpty(): boolean {
    return this.lines.length === 0
  }

  getLineCount(): number {
    return this.lines.length
  }

  getFileName(): string | null {
    return this.fileName
  }

  /** JobRunner へ渡すための参照。読み取り専用として扱う(送信側は書き換えない)。 */
  getLines(): readonly string[] {
    return this.lines
  }

  /** クライアントへ返す本文のスナップショット(request/response の応答)。 */
  snapshot(): JobLines {
    return { fileName: this.fileName, lines: [...this.lines] }
  }
}
