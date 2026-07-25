# Gcode Tracer リモート運用(Raspberry Pi 5)設計ドキュメント

## 0. このドキュメントの位置づけ

本書は、現状 macOS 専用 Electron アプリである Gcode Tracer を、**Raspberry Pi 5 上でヘッドレスのマシン制御サーバとして常駐させ、手元の Mac(や他端末)のブラウザから同一 UI を開いて操作する**「リモート運用モード」の設計をまとめたものである。CNC.js に相当する運用形態を、既存アーキテクチャを壊さずに実現することを狙う。

- 前提ドキュメント: [`redesign_requirements.md`](./redesign_requirements.md)(アーキテクチャの根拠)、[`GcodeTracer_UI_spec.md`](./GcodeTracer_UI_spec.md)
- ステータス: **設計段階(未実装)**。本書は実装前の合意形成用ドラフトである。

## 1. 目的とゴール

- Raspberry Pi 5(Linux arm64, ヘッドレス)をペンプロッタ/CNC に常時接続し、GRBL 制御サーバとして運用する。
- 操作 UI は Mac 等のブラウザから LAN 経由で開く。Pi 側に画面・GUI・Electron を必要としない。
- **既存の単一所有モジュール構成(`redesign_requirements.md` §3)を維持する。** GRBL 知識と機械状態は引き続き Main(サーバ)側の 1 箇所に集約し、境界の一般化のみで実現する。

### 非ゴール

- インターネット公開・リモートアクセス(VPN 越え等)は本設計の対象外。**LAN 内利用を前提**とする。
- macOS Electron 版の廃止はしない。**Electron 版とリモート版を同一コードベースで両立**させる。

## 2. なぜ既存構造がリモート化に適するか

現行のクライアント⇔サーバ境界は 1 箇所に閉じており、そこだけを差し替えればよい。

| 層 | 現状 | リモート化での扱い |
|---|---|---|
| コアロジック(`parser` / `state` / `scheduler` / `jobRunner` / `oscBridge`) | Electron 非依存の純 Node/TS | **無改造で流用** |
| プロトコル定義(`shared/ipcContract.ts`) | Node/Electron 非依存の zod スキーマ | **そのままネットワークプロトコルとして流用** |
| Main 側境界(`electron/ipc/gateway.ts`) | `ipcMain.on/handle` + `win.webContents.send` | WebSocket 実装(`WsGateway`)を**兄弟として追加** |
| 配線(`electron/app.ts`) | `createApp({ win, createTransport })` に `BrowserWindow` を注入 | `win` 依存を抽象化し、ヘッドレス配線を追加 |
| Client 側境界(`electron/preload.ts` の `window.api`) | `ipcRenderer` ラッパー | WebSocket クライアント実装に差し替え |
| UI コンポーネント / `useIpc.ts` | `window.api` の薄いラッパー経由でのみ通信 | **一切変更不要** |

`app.ts` の `GatewayHandlers` に含まれる Electron 依存は `revealFile`(`shell.showItemInFolder`)のみ。それ以外のハンドラは Electron を知らない。

## 3. システム全体像

```mermaid
graph LR
    subgraph Pi["Raspberry Pi 5 (Linux arm64 / ヘッドレス / GUIなし)"]
        subgraph Server["Node サーバプロセス (server.ts)"]
            Core["Core (無改造流用)<br/>parser / state / scheduler<br/>jobRunner / oscBridge"]
            WsGw["WsGateway<br/>ipcMain → WebSocket server"]
            Http["静的ファイルサーバ<br/>dist/ の Vue を配信"]
        end
        Serial["serialport<br/>/dev/ttyUSB0 等"]
    end

    subgraph Mac["MacBook (ブラウザ)"]
        UI["同一 Vue UI<br/>window.api = WSクライアント"]
    end

    Core --- Serial
    WsGw <-->|WebSocket: dispatch / stateChanged| UI
    Http -->|HTTP: index.html, assets| UI
```

- **接続時**: ブラウザが `http://<pi-host>:<port>` にアクセス → 静的 `dist/` を取得 → WebSocket を張り、`onState` に相当する `stateChanged` を購読、`dispatch` でユーザー操作を送る。
- **状態 push**: `gateway.ts` と同じく 100ms スロットル+合体でスナップショットを全接続クライアントへ broadcast。

## 4. 実行モードの切り替え

同一コードベースで 2 モードを両立する。ビルド成果物(`dist/` の Vue、コアの JS)は共通。

| モード | エントリ | 境界実装 | 用途 |
|---|---|---|---|
| Electron(既存) | `electron/main.ts` → `createApp({ win, ... })` | `IpcGateway`(既存) | Mac ローカル利用 |
| リモート(新規) | `electron/server.ts`(新規)→ `createApp({ ... })` | `WsGateway`(新規) | Pi 常駐 + ブラウザ操作 |

### 4.1 `createApp` の抽象化方針

現状 `createApp(deps: AppDeps)` は `win: BrowserWindow` を要求し、`IpcGateway` に直接渡している。以下いずれかで `BrowserWindow` 依存を切り離す:

- **案A(推奨)**: `AppDeps` から `win` を除き、代わりに `createGateway: (state, handlers) => Gateway` を注入する。`main.ts` は `IpcGateway` を、`server.ts` は `WsGateway` を渡す。Gateway 生成方法の注入は既存の DI 方針(`createTransport` 注入)と一貫する。
- **案B**: 状態 push を抽象インターフェース `StatePusher { push(state): void }` に切り出し、Electron 実装(`win.webContents.send`)と WS 実装(broadcast)を差し替える。

案A を推奨。`gateway.ts` の責務(IPC 境界の単一窓口)を「Electron IPC」から「トランスポート一般」へ広げるだけで、単一チャネル原則を保てる。

## 5. プロトコル(既存契約の再利用)

`shared/ipcContract.ts` をネットワーク層でもそのまま用いる。追加の変換は不要。

- **Renderer→Main**: `rendererToMainMessageSchema`(zod discriminated union)で受信メッセージを検証してから dispatch。**検証ロジックは Electron 版と共通化**する。不正メッセージは破棄+ログ。
- **Main→Renderer**: `appStateSchema` のスナップショットを WebSocket テキストフレームで送る。チャネル名は `IPC_CHANNELS`(`dispatch` / `stateChanged` / `listPorts`)を論理識別子として流用し、`{ channel, payload }` 形式で多重化する。
- **`list-ports`**: 現状 invoke(request/response)。WS 上では相関 ID 付きの request/response、または「接続時に一度 push」で代替する。

## 6. Electron 依存箇所と差分

リモート版で挙動が変わる/対応が要る箇所。

| 箇所 | Electron 版 | リモート版での扱い |
|---|---|---|
| ファイル読み込み | `preload.getPathForFile` でローカル絶対パスを取得 | ブラウザはパスを渡せない。`run-file` は既に `lines: string[]` を送る設計なので、**ブラウザでファイル内容を読み `lines` を送る方式**に寄せれば契約は不変 |
| `revealFile`(Finder で開く) | `shell.showItemInFolder` | リモートでは無意味 → **リモート時は UI で無効化/非表示**。ハンドラは no-op 実装を注入 |
| `onFullscreen` / タイトルバー | Electron ウィンドウ機能(`titleBarStyle: hiddenInset` 等) | ブラウザでは不要。cosmetic のため分岐して無視 |
| `listPorts` | Electron Main で `serialport` 列挙 | **Pi 側**で列挙する。ポート名は `/dev/ttyUSB*` / `/dev/ttyACM*` |
| dock アイコン等 | `app.dock`, `.icns` | サーバでは不使用 |

## 7. 運用・環境要件(Pi 側)

- Raspberry Pi OS(64bit)。GUI 不要(Lite で可)。
- Node ランタイム上で `server.ts` を常駐(`systemd` サービス化を推奨)。
- `serialport` はネイティブアドオン。**Pi 上で `npm install`(`postinstall` の electron-rebuild は Electron 非使用なら通常の node-gyp ビルドに置換)**して arm64 バイナリを得る。※ Electron を同梱しないヘッドレス版では `electron-rebuild` ではなく素の Node ABI 向けビルドになる点に注意(依存構成の整理が実装時タスク)。
- シリアルアクセス権: 実行ユーザーを `dialout` グループへ(`sudo usermod -aG dialout $USER`)。
- 前ドキュメント記載の Linux ビルド対応(`package.json` の `build.linux`、PNG アイコン)は **Electron パッケージ版を Pi で動かす場合のみ**必要。ヘッドレスサーバ方式では不要。

## 8. セキュリティ / 同時接続(必須検討事項)

**シリアル=実機制御をネットワークに開くため、安全設計は必須。**

- **バインド範囲**: 既定で LAN 内のみ(`0.0.0.0` バインド時はファイアウォール/信頼ネットワーク前提)。インターネット直結は禁止。
- **認証**: 最低限、起動時発行トークン or 共有シークレットを WebSocket 接続時に要求する。
- **同時接続ポリシー**: 複数ブラウザが同時に制御すると操作競合で危険。**「制御権は 1 クライアントのみ、他は閲覧専用」**とする(CNC.js と同型)。制御権は明示的な取得/解放、または先着で保持。
- **緊急停止の一貫性**: どのクライアントからでも Feed Hold / Soft Reset が届くこと。切断検知時の安全側フォールバック(例: 接続喪失で自動 Feed Hold するか)は実装時に方針決定。

## 9. パフォーマンス見積り

- 常時負荷(ステータスポーリング 250ms/ACK ベース、状態 push 100ms スロットル、OSC 差分送信)は極小で、Pi 5 に十分収まる。
- **Visualizer の Canvas 全再描画は Mac のブラウザ側で行われる**ため、Pi の描画性能に依存しない(Electron を Pi で動かす場合に懸念された大ファイル再描画コストが、リモート方式では原理的に消える)。
- LAN 越しの状態 push は 10Hz スナップショット。ペイロードは小さく帯域問題は生じない。

## 10. アーキテクチャ不変条件との整合

本設計は `redesign_requirements.md` §3 の回避パターンを維持する:

- GRBL パースは引き続き `parser.ts` のみ(クライアントは生シリアルに触れない)。
- 機械状態の単一保持者は `state.ts`(サーバ側)のまま。
- シリアル書き込みは `scheduler.ts` のみ。WsGateway は `GatewayHandlers` を経由してのみコアへ届く。
- 状態は単一チャネルの throttled push(トランスポートが Electron IPC → WebSocket に替わるのみ)。

CLAUDE.md の「IPC 境界は単一窓口」原則は、`gateway.ts` を**トランスポート非依存に一般化**することで維持される。

## 11. 実装ロードマップ(段階)

1. **契約層の共通化**: `rendererToMainMessageSchema` 検証を Electron/WS 双方から呼べるユーティリティに整理。
2. **`createApp` の DI 拡張**: `win` 依存を除去し Gateway 生成を注入(§4.1 案A)。既存 Electron 版が同挙動で通ることを確認。
3. **`WsGateway` 実装**: `IpcGateway` と同一の push スロットル/検証を WebSocket で実装。
4. **`server.ts` 実装**: ヘッドレス配線 + 静的ファイル配信。
5. **クライアント `window.api` の WS 実装**: `useIpc.ts` から上は無改造で動くことを確認。
6. **ファイル入力のブラウザ対応**(§6)と `revealFile` no-op 化。
7. **認証・制御権ポリシー**(§8)。
8. **Pi 上での `serialport` ビルド・`systemd` 常駐・実機検証**。

各段は独立して検証可能で、既存 Electron 版を壊さずに進められる。

## 12. 未決事項

- ヘッドレス版の `serialport` ビルド手順(`electron-rebuild` 依存の切り離し)の具体化。
- 認証方式(トークン発行 UI / 設定ファイル)の詳細。
- 制御権の取得・解放 UX。
- 接続喪失時の安全側フォールバック(自動 Feed Hold の是非)。
