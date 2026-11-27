/**
 * GRBL へ送る直前の 1 行を整形する(送信経路は scheduler.ts の enqueue のみのため、そこから呼ばれる)。
 *
 * - コメント `( ... )` と `;` 以降を取り除く。GRBL 自身もコメントは読み飛ばすが、コメント内の
 *   非ASCII(日本語等の UTF-8 マルチバイト)はそのままバイト列として届いてしまう。
 * - 残った非ASCII文字も取り除く。GRBL 1.1 は 0x80 以上の 1 バイトを拡張リアルタイムコマンド
 *   (Safety Door・Jog Cancel・各種オーバーライド等)として行の途中でも即時解釈するため、
 *   G-code として意味を持たない非ASCIIを送ると誤作動しうる。
 * - 制御文字(改行・0x18 等)と GRBL のリアルタイム文字 `? ! ~` を取り除く。GRBL はこれらを行の途中でも
 *   即時に解釈するため、混入すると 1 件のキュー項目に ok が 2 つ返って ACK の対応付けが崩れたり
 *   (改行)、スケジューラの状態を戻さないままソフトリセットが起きたり(0x18)、意図しない Feed Hold /
 *   Cycle Start が起きる。リアルタイムコマンドは scheduler の専用メソッドからのみ送る。
 * - 行そのものは消さない(空行になっても返す)。GRBL は空行にも ok を返すため、ジョブの
 *   行番号・ACK の対応付けを崩さずに済む。
 */
export function sanitizeGcodeLine(line: string): string {
  let out = ''
  let inParenComment = false
  for (const ch of line) {
    if (inParenComment) {
      if (ch === ')') inParenComment = false
      continue
    }
    if (ch === '(') {
      inParenComment = true
      continue
    }
    if (ch === ';') break
    out += ch
  }
  return out
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[?!~]/g, '')
    .trim()
}
