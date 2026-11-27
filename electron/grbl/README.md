# grbl/

## 責務

- `parser.ts`: 受信した生データ(改行区切り)を構造化イベント(ok/error/status/alarm/feedback/welcome)へ変換する唯一の箇所。ステートレス(改行フレーミングのバッファのみ内部に持つ)。
- `state.ts`: `parser.ts` のイベントを集約し `AppState` を保持する唯一の場所(Single Source of Truth)。WCO(ワーク座標オフセット)のキャッシュなど、複数レポートをまたぐ記憶はここが担う。
- `scheduler.ts`: Character-Counting方式のコマンドキュー + リアルタイムコマンド(`?`/`~`/`!`/0x18)の優先送信 + ACKベースのステータスポーリング。
- `sanitize.ts`: 送信直前の 1 行からコメント(`( ... )` / `;` 以降)、非ASCII文字、制御文字(改行・0x18 等)、リアルタイム文字(`?`/`!`/`~`)を取り除く。`scheduler.ts` の `enqueue()` だけが呼ぶ。
  行は消さずに空行として残す(GRBL は空行にも ok を返すため、ジョブの行番号と ACK の対応が崩れない)。
- `errors.ts`: `error:N`/`ALARM:N` を人間可読な説明文に変換する辞書(表示専用)。

## やってはいけないこと(不変条件)

- GRBL応答のパースをこのディレクトリ以外(Renderer側コンポーネント含む)で行わないこと。
- `state.ts` 以外のモジュールが `AppState` を直接保持・複製しないこと。各モジュールは `state.ts` の公開メソッド経由でのみ読み書きする。
- シリアルポートへの書き込みは `scheduler.ts` 以外から行わないこと(Jog/コンソール/ジョブ実行いずれも例外なし)。
- `parser.ts` に状態(WCOキャッシュ等)を持たせないこと。複数レポートをまたぐ記憶は `state.ts` の責務。
- 通常行(`enqueue()`)にリアルタイムコマンドを混ぜて送らないこと。`?`/`!`/`~`/0x18 は `requestStatusReport()`/`feedHold()`/`cycleStartResume()`/`softReset()` からのみ送る(`sanitize.ts` が行内の混入を取り除く)。
- コンソールへの ok/error の表示を `state.applyGrblEvent` で生イベントから行わないこと。どの送信への応答かは `scheduler.ts` の FIFO(`enqueue()` の完了コールバック)しか知らないため、送信元が `resolveConsoleAck()`(tx 行の `ack`)/ `appendAckError()` で表示する。
