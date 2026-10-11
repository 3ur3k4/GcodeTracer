# job/

## 責務

- `jobRunner.ts`: Gコードファイルの行送り・一時停止/再開/キャンセル・進捗追跡(`currentLine`/`totalLines`)を担う。
- 進捗の `currentLine` は「ok/errorが返り完了した行数」であり、「送信した行数」ではない。
- エラーなく最終行まで完了したときだけ `onComplete` を呼ぶ(cancel・エラー停止では呼ばない)。
  完了後の動作(例: 設定 `jobSettings.returnToOriginOnComplete` による原点復帰)は `app.ts` が決める。
- `loadedJob.ts`: 実行対象のGコード本文(lines)の単一保持者(設計書 §14.7)。
  - ジョブは「登録(`load-file`)」と「開始(`start`)」に分かれる。`start` は lines を伴わず、ここが持つものを実行する。
  - 接続(シリアル)のライフサイクルから独立。切断・再接続・ジョブ完了では失われず、破棄は次の登録による置換か
    明示的な `clear-file` のみ。これにより、ファイルを読み込んでいないクライアント(ペンダント)からも開始・再開できる。

## やってはいけないこと(不変条件)

- シリアルポートへ直接書き込まないこと。送信は必ず `grbl/scheduler.ts` の `enqueue()` 経由で行う。
- `pause()` は送信済み(ok待ち中)の行を止めない。新規送信のみを止め、`scheduler.ts` 内で未送信のまま残っている行はキューから引き戻す(`clearQueue()`)。
- 進捗(`job`)の状態は `grbl/state.ts` の `setJobProgress()` 経由でのみ更新すること。`jobRunner.ts` 自身が `AppState` を保持・複製しないこと。
- ロード済みの lines を `AppState` に載せないこと。状態pushは最大10Hzの全クライアント broadcast であり、巨大配列を含めてはならない。
  `AppState` に載せるのはファイル名と行数のみで、本文は request/response(`getJobLines`)で要求時に1回だけ返す。
- 実行中(一時停止中を含む)に登録を差し替えないこと。再開先が変わってしまうため、`app.ts` が `load-file` / `clear-file` を拒否する。
