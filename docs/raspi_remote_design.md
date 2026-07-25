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
  - ※ 遠隔地からの利用は、Tailscale 等の WireGuard ベース VPN で Pi と操作端末を同一 tailnet に入れれば、アプリからは「LAN 内アクセス」として区別なく成立する(設計・実装の変更は不要、ポート開放も不要)。生のポートフォワーディングによる公開は行わない。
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

現状 `createApp(deps: AppDeps)` は `win: BrowserWindow` を要求し、`IpcGateway` に直接渡している。**採用: 案A** — `AppDeps` から `win` を除き、代わりに `createGateway: (state, handlers) => Gateway` を注入する。`main.ts` は `IpcGateway` を、`server.ts` は `WsGateway` を渡す。Gateway 生成方法の注入は既存の DI 方針(`createTransport` 注入)と一貫する。

`gateway.ts` の責務(IPC 境界の単一窓口)を「Electron IPC」から「トランスポート一般」へ広げるだけで、単一チャネル原則を保てる。

> 検討したが不採用の案B: 状態 push を抽象インターフェース `StatePusher { push(state): void }` に切り出し、Electron/WS 実装を差し替える方式。push だけを抽象化しても受信(`dispatch`)側の分岐が別途必要になり、Gateway 全体を注入する案A の方が境界が 1 箇所にまとまる。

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
- Node ランタイム上で `server.ts` を起動する。起動方式は §13 参照(手動起動が基本、systemd 常駐は任意)。
- `serialport` はネイティブアドオン。**ヘッドレスサーバは素の Node で動かし、serialport は Node ABI 向けに再ビルドする(確定)**。現状 `postinstall` の `electron-rebuild -f -w serialport` は Electron パッケージ版専用として残し、ヘッドレス用は通常の node-gyp ビルド(Pi 上での `npm install` で解決)に分離する。両者を別スクリプト/別フローに切り分ける(実装時タスク)。
- シリアルアクセス権: 実行ユーザーを `dialout` グループへ(`sudo usermod -aG dialout $USER`)。
- 前ドキュメント記載の Linux ビルド対応(`package.json` の `build.linux`、PNG アイコン)は **Electron パッケージ版を Pi で動かす場合のみ**必要。ヘッドレスサーバ方式では不要。

## 8. セキュリティ / 同時接続

シリアル=実機制御をネットワークに開くため、下記の方針で運用する。

- **バインド範囲**: 既定で LAN 内のみ(`0.0.0.0` バインド時はファイアウォール/信頼ネットワーク前提)。生のポートフォワーディングによるインターネット直結は禁止。遠隔利用は Tailscale 等 VPN 経由(§1)。
- **認証: 当面なし(確定)**。LAN/tailnet 内であることを信頼境界とし、アプリ層の認証は設けない。ただし将来トークンを後付けできるよう、接続確立を 1 箇所(`WsGateway` の接続受理)に閉じておく。設定スキーマ(§13.2)にも認証項目の追加余地を残す。
- **同時接続ポリシー: 制御権は明示的に取得・解放(確定)**。制御権を保持する 1 クライアントのみが操作(`dispatch`)でき、他は状態購読(`stateChanged`)による閲覧専用。制御権はクライアントが明示的に「取得」「解放」する(UI にボタン等)。誰が制御中かは `AppState` に載せて全クライアントへ push し、単一保持者(`state.ts`)で管理する。取得・解放は新規の `dispatch` メッセージ(例 `acquire-control` / `release-control`)として `rendererToMainMessageSchema` に追加する。
- **接続喪失時の挙動: 何もしない(確定)**。制御クライアントが切断されても実行中ジョブはそのまま継続する(誤検知による意図しない停止を避けるため、自動 Feed Hold はしない)。切断後は制御権が解放され、別クライアントが取得可能になる。実機が無人になり得る点は運用でカバーする。
- **緊急停止の一貫性**: 制御権を持つクライアントからは、いつでも Feed Hold / Soft Reset が届くこと。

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

> 実装状況(2026-07-25 時点): 第1〜7段は実装済み(typecheck / test green・macOS 上で Electron 版同挙動・素の Node でサーバ起動と WS/制御権フローを確認)。第8段のうち serialport の2系統ビルド分離(`scripts/postinstall.cjs`)と起動方式・ドキュメント整備は完了。**Pi 実機での動作検証のみ未実施(要ハードウェア)**。実運用手順は [`raspi_remote_setup.md`](./raspi_remote_setup.md)。

1. **契約層の共通化**: `rendererToMainMessageSchema` 検証を Electron/WS 双方から呼べるユーティリティに整理。
2. **`createApp` の DI 拡張**: `win` 依存を除去し Gateway 生成を注入(§4.1 案A)。既存 Electron 版が同挙動で通ることを確認。
3. **`WsGateway` 実装**: `IpcGateway` と同一の push スロットル/検証を WebSocket で実装。
4. **`server.ts` 実装**: ヘッドレス配線 + 静的ファイル配信。
5. **クライアント `window.api` の WS 実装**: `useIpc.ts` から上は無改造で動くことを確認。
6. **ファイル入力のブラウザ対応**(§6)と `revealFile` no-op 化。
7. **制御権ポリシー**(§8): `acquire-control` / `release-control` メッセージ追加、制御中クライアントを `AppState` に載せる。認証は当面なし・接続喪失時は無処理(§8 確定事項)。
8. **Pi 上での `serialport` ビルド・起動方式(§13)整備・実機検証**。

各段は独立して検証可能で、既存 Electron 版を壊さずに進められる。

## 12. 確定した設計判断と残タスク

主要な設計判断は確定済み。以下に一覧する。

| 項目 | 決定 | 参照 |
|---|---|---|
| `createApp` の抽象化 | 案A(Gateway 生成を注入) | §4.1 |
| ファイル入力 | ブラウザで内容を読み `run-file` の `lines` として送信 / `revealFile` は no-op | §6 |
| 認証 | 当面なし(LAN/tailnet を信頼境界とする。後付け余地は残す) | §8 |
| 同時接続 | 制御権を明示的に取得・解放。非保持クライアントは閲覧専用 | §8 |
| 接続喪失時 | 何もしない(ジョブ継続、自動 Feed Hold しない) | §8 |
| 設定の渡し方 | 起動引数と設定ファイルの両対応(優先: 引数 > ファイル > 既定) | §13.2 |
| 機械操作/状態取得 | WS の別クライアントから `dispatch`(操作)/`stateChanged` 購読(WPos・ステータス・進捗取得) | §13.3, §13.4 |
| 起動方式 | 手動起動が基本、常駐化(systemd 等)は任意 | §13.1 |
| serialport ビルド | ヘッドレスは Node ABI 向け再ビルド。electron-rebuild は Electron 版専用として分離 | §7 |

残タスク(実装時に詰める細部。設計上の分岐ではない):

- 設定ファイルの既定パス・スキーマ項目の確定(zod スキーマの実装)。
- `list-ports` / `healthz` / 任意の `/state` を `server.ts` サブコマンドとして実装する具体形。
- serialport の 2 系統ビルドフロー(Electron 版 / ヘッドレス版)の分離手順。

## 13. サーバ起動と CLI

### 13.1 起動方式 — 手動起動が基本、常駐は任意

導入先の Pi は**他アプリケーションと同居する可能性がある汎用機**であることを前提とする。したがって本アプリのために OS を占有する常駐化は**必須としない**。

- **基本(必須)**: 手動でプロセスを起動できること。`package.json` に `"server": "node dist-electron/server.js"` を追加し、`npm run server`(または直接 `node ...`)で前景起動する。開発・単発運用はこれで足りる。
- **任意(オプション)**: 電源投入＝即稼働にしたい場合に限り、利用者が自分で `systemd` ユニットを組んで常駐・自動再起動させられる。**本アプリはこれを前提にした作りにはしない**(常駐を仮定した状態やロック等を持たない)。手順例はドキュメントで提示するに留め、導入は任意とする。
- どちらの方式でも、ログは **stdout/stderr に出す**だけとする。手動起動なら端末に、systemd 化した場合は journald に自然に流れ、アプリ側でログファイル管理を持たない。

### 13.2 設定の渡し方 — 起動引数と設定ファイルの両対応

Mac 版は GUI で設定するが、ヘッドレスの Pi にはそれがないため、ポート番号・バインドアドレス・シリアル既定値・(将来の)認証トークンをプロセス外から与える必要がある。**起動引数と設定ファイルの両方に対応する**(CNC.js の CLI オプション ⇔ `~/.cncrc` と同型)。

- **設定ファイル**: 既定パス(例 `~/.gcodetracerrc` 等、実装時に確定)から読む。項目は起動引数と等価。
- **起動引数**: 設定ファイルの各項目を個別に上書きできる。優先順位は **起動引数 > 設定ファイル > 既定値**。
- **検証**: 設定は `shared/` に置く zod スキーマで検証する(IPC 契約と同じ流儀)。不正値は起動時にエラーで停止し、黙って既定にフォールバックしない。
- 環境変数は必須としない(必要になれば同じ zod スキーマの供給源として後付け可能)。

### 13.3 機械操作は WebSocket の別クライアントから行う(単一所有の維持)

機械操作(ジョグ・ジョブ実行・ゼロ点設定等)を **CLI から直接行う経路は作らない**。`redesign_requirements.md` §3 の「シリアル書き込みは `scheduler.ts` のみ」「機械状態の単一保持者は `state.ts`」を守るため、シリアルを直接叩く第2経路は禁止する。

代わりに、**機械操作はブラウザと同じ WebSocket 経由の "別クライアント" から行えるようにする**(CNC.js の socket.io API + `cncjs-controller` ライブラリと同型。ブラウザもペンダントも CLI ツールも、すべて対等な WS クライアントであり、サーバが唯一の所有者)。具体的には:

- **操作(Main へ送る)**: クライアントは `rendererToMainMessageSchema` に準拠した `dispatch` メッセージ(`jog` / `run-file` / `pause` / `home` 等)を WebSocket で送る。ブラウザの `window.api.dispatch` と全く同じ経路。
- **状態取得(Main から受ける)**: クライアントは `stateChanged` チャネルで push される `AppState` スナップショット(`connection` / `grbl` / `job` / `osc` / `console`)を購読する。これにより **WPos/MPos などの機械位置・GRBL ステータス・ジョブ進捗を取得できる**。ブラウザの `onState` と同じもの。
- ブラウザ以外のクライアント(物理ペンダント、GPIO ボタン、外部スクリプト等)は、この操作＋購読の両方を使って実装する。専用ライブラリ化(`window.api` の WS 実装を共有パッケージに切り出す)は将来の選択肢。

CLI(および `systemctl`/`journalctl` 等の OS 標準ツール)が担うのはサーバのライフサイクルと運用のみとする。アプリ固有で有用な運用サブコマンドの候補:

- **`--list-ports`**: 接続前に見えているシリアルデバイス(`/dev/ttyUSB*` / `/dev/ttyACM*`)を確認する。
- **ヘルスチェック**(例 `GET /healthz`): サーバ稼働確認・起動監視用。

これらを `server.ts` のサブコマンドとして持たせるか別スクリプトにするかは実装時に判断する。

### 13.4 状態・機械位置の取得手段のまとめ

外部から機械位置(WPos/MPos)・GRBL ステータス・ジョブ進捗を取得する経路は、**WebSocket の `stateChanged` 購読が正となる**(§13.3)。これは単一所有を保ったまま「読み取り専用クライアント」も成立させる。補助的に、監視・スクリプト用途向けに以下を検討してよい(いずれも `state.ts` を唯一の出所とし、別途状態を持たない):

- **`GET /healthz`**: 稼働＋接続有無の軽量チェック(§13.3)。
- **スナップショット取得エンドポイント**(任意, 例 `GET /state`): 最新 `AppState` を 1 回だけ JSON で返す。WS を張らない単発監視用。既存の `AppState` をそのまま返すだけで、状態の二重管理は生じない。
