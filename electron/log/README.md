# log/

## 責務

- `diagnosticLog.ts`: 不具合の原因を後から追うための診断ログ(ファイル)を書き出すのみ。AppState は持たない(`state.ts` を購読して読むだけ)。
  - **時系列**: コンソールに出た全行、接続・機械状態・ジョブの遷移、例外(スタック付き)、画面側(Renderer)から報告された例外。
  - **直前の通信**: シリアルの送受信を直近 200 件だけメモリに持ち、エラー/アラーム・予期しない GRBL 再起動・ポートの予期しない切断・例外が起きた時点で、その時の機械状態と一緒に書き出す。平常時の送受信はファイルに書かない(ポーリングの `?` と、状態の変わらないステータス報告はメモリにも残さない)。
  - 保存先はエントリポイントが注入する。Electron 版は `app.getPath('logs')`(macOS: `~/Library/Logs/Gcode Tracer/`)、リモート版は `$XDG_STATE_HOME/gcode-tracer/logs/`(未設定なら `~/.local/state/…`)。ファイル名は `gcode-tracer.log`。5MB で `.1`〜`.4` へ世代をずらす。

## やってはいけないこと(不変条件)

- GRBL の生文字列をここで解釈しないこと。受信は `parser.ts` のイベント(`recordRx`)として受け取る。
- シリアルへ書き込まないこと。`tapTransport()` は `write` を記録して委譲するだけで、書き込むのは引き続き `scheduler.ts` だけ。
- ログの失敗でアプリを止めないこと。書けない場合は `onError` で 1 度だけ通知し、以後は捨てる。
- プロセスの既定の異常終了を変えないこと。未捕捉例外は `uncaughtExceptionMonitor` で観測だけする(素の Node で `unhandledRejection` の listener を足すと異常終了が抑止されるため、Node 版では足さない)。
