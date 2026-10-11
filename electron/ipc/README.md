# ipc/

## 責務

- `dispatcher.ts`: トランスポート非依存の Renderer→Main 契約層。
  - `GatewayHandlers`(全ユーザー操作の実処理契約)と `Gateway`(start/stop ライフサイクル)の型を定義する。
  - `parseRendererMessage`: 生データを `shared/ipcContract.ts` の zodスキーマで検証する(検証ロジックの単一実装)。
  - `dispatchRendererMessage`: 検証済みメッセージを対応するハンドラへルーティングする。
  - `ipcMain` / `BrowserWindow` / WebSocket のいずれにも依存しない。Electron 版(`gateway.ts`)とリモート版(`WsGateway`, 予定)が共有する。
- `statePush.ts`: 状態 push の「変化検知 + throttle + coalesce」ロジック(`StatePushThrottle`)。
  - flush の実体(Electron IPC send / WebSocket broadcast)は注入で受け、push セマンティクスのみを単一実装で持つ。
  - Electron 版(`gateway.ts`)とリモート版(`wsGateway.ts`)が共有する。
- `gateway.ts`: Renderer⇄Mainの Electron IPC 境界(`Gateway` の Electron 実装)。
  - Renderer→Main: `dispatcher.ts` の検証・ルーティングを用いる。不正なメッセージは拒否する。
  - Main→Renderer: `grbl/state.ts` の状態を `StatePushThrottle` 経由で1本のチャンネルのみで配信する。
- `wsGateway.ts`: リモート運用モードの Renderer⇄Main 境界(`Gateway` の WebSocket 実装)。
  - `gateway.ts` の兄弟。検証・ルーティング(`dispatcher.ts`)と push(`statePush.ts`)を共有し、トランスポートのみ WebSocket に置き換える。
  - 受信は `wsClientMessageSchema`(内部で `rendererToMainMessageSchema` を再利用)で検証。状態は全接続クライアントへ broadcast。
  - `list-ports` / `jobLines` は `requestId` 付き request/response(Electron の invoke 相当)。制御権に関わらず応答する(読み取り専用)。
    `jobLines` はロード済みジョブの本文(設計書 §14.7)。状態pushに載せない大きなデータはこの経路で運ぶ。
  - 制御権ポリシー(設計書 §8): 接続ごとに `clientId` を割当て `hello` で通知。制御権を持つ 1 クライアントのみ機械操作でき、
    他は閲覧専用(dispatch を破棄)。`acquire-control`/`release-control` は接続スコープのため Gateway が処理し、
    保持者は `state.ts` が単一管理(`setControlHolder`)。取得は先着優先、解放/切断で null に戻す(切断時ジョブは継続)。
    入口(`WsEntrance`)は複数持てる(内部用 `port` と公開用 `publicPort`)。clientId・制御権・状態 push は全入口で共通。
    `accessKey` 付きの入口では、接続 URL の `key` クエリが一致しない接続を clientId を振らずに 4401(`WS_CLOSE_UNAUTHORIZED`)で閉じる(認証はこの接続受理の 1 箇所のみ)。
    切断は close だけでなく ping/pong ハートビート(5 秒周期)でも検知する。回線断で half-open になったソケットが制御権を握り続けないよう、1 周期無応答なら terminate して解放する。
    Electron(`gateway.ts`)は単一クライアントに `LOCAL_CONTROL_ID` を自動付与し、常に操作可能。

## やってはいけないこと(不変条件)

- 複数のIPCチャンネル・イベント種別をRenderer側で個別購読させる構成にしないこと(状態pushは1本に集約する)。
- zod検証(`parseRendererMessage`)を経由せずに `RendererToMainMessage` を処理しないこと。
- メッセージのルーティング(switch)を `dispatcher.ts` の外に重複させないこと。Electron/WS 版は同一の `dispatchRendererMessage` を使う。
- このモジュール以外(`electron/main.ts` 含む)から `ipcMain` を直接操作しないこと。
