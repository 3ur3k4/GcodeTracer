# job/

## 責務

- `jobRunner.ts`: Gコードファイルの行送り・一時停止/再開/キャンセル・進捗追跡(`currentLine`/`totalLines`)を担う。
- 進捗の `currentLine` は「ok/errorが返り完了した行数」であり、「送信した行数」ではない。
- エラーなく最終行まで完了したときだけ `onComplete` を呼ぶ(cancel・エラー停止では呼ばない)。
  error 応答で止まったときだけ `onHalt` を呼ぶ(cancel では呼ばない)。完了と異常停止を外から区別するため。
  完了後の動作(例: 設定 `jobSettings.returnToOriginOnComplete` による原点復帰)は `app.ts` が決める。
- `loadedJob.ts`: 実行対象のGコード本文(lines)の単一保持者(設計書 §14.7)。
  - ジョブは「登録(`load-file`)」と「開始(`start`)」に分かれる。`start` は lines を伴わず、ここが持つものを実行する。
  - 接続(シリアル)のライフサイクルから独立。切断・再接続・ジョブ完了では失われず、破棄は次の登録による置換か
    明示的な `clear-file` のみ。これにより、ファイルを読み込んでいないクライアント(ペンダント)からも開始・再開できる。

- `jobQueue.ts`: ジョブキュー。複数のファイルを積み、1 本ごとに確認待ちで止め、確認(`queue-confirm`)で次を始める。
  - 1 本の実行は `jobRunner` / `loadedJob` のままで、キューは「何本目か」と「局面」だけを持つ状態機械。
    機械を動かす処理(登録して開始・原点復帰)とリセットの合図は `app.ts` が注入した関数を呼ぶ。
  - 局面: `ready` / `awaiting-confirm` / `stopped` →(確認)→ `resetting`(合図を送り、待つ)→ `running` →(完走)→ `returning`
    →(原点復帰の ok の後、動いてから Idle、または原点に着いて Idle)→ `awaiting-confirm`(残りあり)/ `finished`(残りなし)。
    ok の直後・動き出す前にも GRBL は Idle を返しうるので、ok の後の Idle だけでは終わったとみなさない。
  - エラー停止(`onHalt`)・アラーム・切断・ソフトリセット・手動の停止・予期しない GRBL の再起動で `stopped` になり、人の対処を待つ。
    `stopped` での確認は、ジョブの途中で止まったならそのジョブを先頭からやり直す。原点復帰の途中で止まったなら
    ジョブは完走済み(`done`)なので、原点復帰だけをやり直す。
  - 上限(`MAX_QUEUE_ITEMS`)は未完了の本数で数える。完了したジョブは本文を手放す。
  - キューのジョブは設定(`returnToOriginOnComplete`)に関わらず、完走後に原点へ戻る。

## やってはいけないこと(不変条件)

- シリアルポートへ直接書き込まないこと。送信は必ず `grbl/scheduler.ts` の `enqueue()` 経由で行う。
- `pause()` は送信済み(ok待ち中)の行を止めない。新規送信のみを止め、`scheduler.ts` 内で未送信のまま残っている行はキューから引き戻す(`clearQueue()`)。
- 進捗(`job`)の状態は `grbl/state.ts` の `setJobProgress()` 経由でのみ更新すること。`jobRunner.ts` 自身が `AppState` を保持・複製しないこと。
- ロード済みの lines を `AppState` に載せないこと。状態pushは最大10Hzの全クライアント broadcast であり、巨大配列を含めてはならない。
  `AppState` に載せるのはファイル名と行数のみで、本文は request/response(`getJobLines`)で要求時に1回だけ返す。
- キューの本文を `AppState` に載せないこと(`AppState.queue` はファイル名・行数・状態・局面だけ)。
- キューは自分が始めたジョブの完了・停止にだけ反応すること(手動で始めたジョブの `onComplete` で進めない)。
- キューのリセット待ち・実行中・原点復帰中は、手動の登録・開始・ジョグを受け付けないこと(`app.ts` が拒否する)。
- 実行中(一時停止中を含む)に登録を差し替えないこと。再開先が変わってしまうため、`app.ts` が `load-file` / `clear-file` を拒否する。
