# log/

## 責務

- `diagnosticLog.ts`: 不具合の原因を後から追うための診断ログ(ファイル)を書き出すのみ。AppState は持たない(`state.ts` を購読して読むだけ)。
  - **時系列**: コンソールに出た全行、接続・機械状態・ジョブの遷移、例外(スタック付き)、画面側(Renderer)から報告された例外。
  - **直前の通信**: シリアルの送受信を直近 200 件だけメモリに持ち、エラー/アラーム・予期しない GRBL 再起動・ポートの予期しない切断・例外が起きた時点で、その時の機械状態と一緒に書き出す。平常時の送受信はファイルに書かない(ポーリングの `?` と、状態の変わらないステータス報告はメモリにも残さない)。
  - 保存先はエントリポイントが注入する。Electron 版は `app.getPath('logs')`(macOS: `~/Library/Logs/Gcode Tracer/`)、リモート版は `$XDG_STATE_HOME/gcode-tracer/logs/`(未設定なら `~/.local/state/…`)。ファイル名は `gcode-tracer.log`。5MB で `.1`〜`.4` へ世代をずらす。

- **画面への案内**: 詳細を書き出すたびに `onIncident(summary)` を通知する。`app.ts` がそれを `AppState.diagnostics`(保存先・件数・最後の異常)とコンソールの案内行(10 秒に 1 回まで)へ反映する。画面は設定(ペンダントはメニュー)の「診断ログ」で保存先と最後の異常を表示し、Electron は Finder で表示、リモートは `diagnosticLog` チャンネルで末尾(`.1` と現行を連結した最大 2MB)を取得してダウンロードする。

## やってはいけないこと(不変条件)

- GRBL の生文字列をここで解釈しないこと。受信は `parser.ts` のイベント(`recordRx`)として受け取る。
- シリアルへ書き込まないこと。`tapTransport()` は `write` を記録して委譲するだけで、書き込むのは引き続き `scheduler.ts` だけ。
- `onIncident` の受け手で state へ同期的に書き込まないこと。通知は state の購読処理の最中にも来るため、再入して処理順が崩れる(`app.ts` は `queueMicrotask` で逃がしている)。
- ログの失敗でアプリを止めないこと。書けない場合は `onError` で 1 度だけ通知し、以後は捨てる。
- プロセスの既定の異常終了を変えないこと。未捕捉例外は `uncaughtExceptionMonitor` で観測だけする(素の Node で `unhandledRejection` の listener を足すと異常終了が抑止されるため、Node 版では足さない)。
