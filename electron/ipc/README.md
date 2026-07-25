# ipc/

## 責務

- `dispatcher.ts`: トランスポート非依存の Renderer→Main 契約層。
  - `GatewayHandlers`(全ユーザー操作の実処理契約)と `Gateway`(start/stop ライフサイクル)の型を定義する。
  - `parseRendererMessage`: 生データを `shared/ipcContract.ts` の zodスキーマで検証する(検証ロジックの単一実装)。
  - `dispatchRendererMessage`: 検証済みメッセージを対応するハンドラへルーティングする。
  - `ipcMain` / `BrowserWindow` / WebSocket のいずれにも依存しない。Electron 版(`gateway.ts`)とリモート版(`WsGateway`, 予定)が共有する。
- `gateway.ts`: Renderer⇄Mainの Electron IPC 境界(`Gateway` の Electron 実装)。
  - Renderer→Main: `dispatcher.ts` の検証・ルーティングを用いる。不正なメッセージは拒否する。
  - Main→Renderer: `grbl/state.ts` の状態を1本のチャンネルのみで配信する。変更があった場合のみ・間引いて(throttle)push する。

## やってはいけないこと(不変条件)

- 複数のIPCチャンネル・イベント種別をRenderer側で個別購読させる構成にしないこと(状態pushは1本に集約する)。
- zod検証(`parseRendererMessage`)を経由せずに `RendererToMainMessage` を処理しないこと。
- メッセージのルーティング(switch)を `dispatcher.ts` の外に重複させないこと。Electron/WS 版は同一の `dispatchRendererMessage` を使う。
- このモジュール以外(`electron/main.ts` 含む)から `ipcMain` を直接操作しないこと。
