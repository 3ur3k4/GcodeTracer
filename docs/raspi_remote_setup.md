# Gcode Tracer リモート運用(Raspberry Pi 5)セットアップ手順

Raspberry Pi 5 をヘッドレスの GRBL 制御サーバとして常駐させ、手元の Mac 等のブラウザから同一 UI を開いて操作するための手順書です。設計の背景は [`raspi_remote_design.md`](./raspi_remote_design.md) を参照してください。

> このモードは既存の macOS Electron 版を置き換えるものではなく、**同一コードベースの追加モード**です。Electron 版はこれまで通り `npm run dev` / `npm run package` で動きます。

---

## 1. 前提

- Raspberry Pi OS(64bit)。GUI 不要(**Lite で可**)。
- Node.js 20 以降 / npm。
- ペンプロッタ/CNC を USB シリアルで接続(`/dev/ttyUSB*` または `/dev/ttyACM*`)。
- 操作端末(Mac 等)と Pi が**同一 LAN**にあること(遠隔地からは Tailscale 等の VPN 経由。§6 参照)。

---

## 2. インストールとビルド

```bash
git clone <このリポジトリ> gcode-tracer
cd gcode-tracer

# 依存インストール。electron が無い環境では serialport の Electron 向け再ビルドは自動スキップされ、
# Node ABI 向けのプリビルドがそのまま使われる(設計書 §7)。
npm install

# レンダラ(dist/)+ サーバ(dist-electron/server.js)をビルド
npm run build
```

`npm run build` は typecheck → Vite build(Vue の `dist/`)→ `build:server`(esbuild で `dist-electron/server.js` に単一バンドル)を順に実行します。

### シリアルアクセス権

実行ユーザーを `dialout` グループに追加します(追加後に再ログイン)。

```bash
sudo usermod -aG dialout $USER
```

接続前に見えているシリアルデバイスの確認:

```bash
npm run server -- --list-ports
# または: node dist-electron/server.js --list-ports
```

---

## 3. 起動

### 手動起動(基本)

```bash
npm run server
# または: node dist-electron/server.js
```

起動すると `http://<host>:<port>`(既定 `0.0.0.0:8080`)で待ち受けます。ログは stdout/stderr にのみ出力します(アプリ側でログファイル管理は持ちません)。

### 起動オプション

| 引数 | 説明 | 既定 |
|---|---|---|
| `--host <addr>` | バインドアドレス | `0.0.0.0` |
| `--port <n>` | 待受ポート | `8080` |
| `--config <path>` | 設定ファイルパスの上書き | 下記の既定パス |
| `--list-ports` | シリアルデバイスを列挙して終了 | — |

優先順位は **起動引数 > 設定ファイル > 既定値** です。

```bash
node dist-electron/server.js --host 0.0.0.0 --port 8080
```

---

## 4. 設定ファイル

既定パス: `~/.config/gcode-tracer/config.json`(`$XDG_CONFIG_HOME` があればそちら)。存在しなければ全て既定値で起動します。**不正な値・不正 JSON はエラーで起動を止めます**(黙って既定にフォールバックしません)。

```json
{
  "host": "0.0.0.0",
  "port": 8080,
  "osc": {
    "ip": "127.0.0.1",
    "port": 9000,
    "enabled": false
  }
}
```

| キー | 説明 | 既定 |
|---|---|---|
| `host` | バインドアドレス | `0.0.0.0` |
| `port` | 待受ポート(HTTP + WebSocket 共用) | `8080` |
| `osc.ip` / `osc.port` / `osc.enabled` | OSC 送信設定の初期値 | `127.0.0.1` / `9000` / `false` |

シリアルポート/ボーレートは起動時に自動接続せず、ブラウザ UI の接続欄から選択します。

---

## 5. ブラウザからの操作

操作端末のブラウザで `http://<pi-host>:8080` を開くと、Electron 版と同一の UI が表示されます。ページは WebSocket を張り、状態購読(`stateChanged`)と操作(`dispatch`)を行います。

### 制御権(同時接続)

シリアル=実機制御をネットワークに開くため、**制御権を持つ 1 クライアントのみが操作でき、他は閲覧専用**です(設計書 §8)。

- ツールバー右の制御チップから「制御権を取得」/「解放」を行います。
- 取得は**先着優先**(他者保持中は奪えません)。保持者が解放するか切断すると空きます。
- 制御クライアントが切断されても**実行中ジョブはそのまま継続**します(自動 Feed Hold はしません)。切断後は制御権が自動解放され、別クライアントが取得可能になります。
- サーバとの WebSocket が切れている間は、同じチップに「サーバ未接続(再接続中…)」と表示されます。この間の操作はサーバに届きません(1秒間隔で自動再接続します)。
- 認証は当面ありません。LAN / tailnet 内であることを信頼境界とします。**生のポートフォワーディングによるインターネット直結は行わないでください。**

### スマートフォンから使う(ペンダント)

スマートフォンで `http://<pi-host>:8080` を開くと、手元操作に絞ったペンダント UI へ自動的に切り替わります
(仕様は [`GcodeTracer_pendant_UI_spec.md`](./GcodeTracer_pendant_UI_spec.md))。直接 `/pendant` を開いても同じです。

- 切り替わるのは**タッチ操作 かつ 画面の短辺が 600px 以下**の端末のみです。タブレットと PC はフル UI のままです。
- スマホでフル UI を見たいときは `http://<pi-host>:8080/?desktop=1` を開きます(ペンダントのメニューにも
  「PC 用 UI を開く」があります)。

- ジョグ・原点設定・ジョブの開始/一時停止/停止・ホーミング・アンロックが行えます。
- **ファイルの読み込みと接続操作は載せていません。** 据置き端末から行ってください。
- 操作には制御権が要ります。**画面を消す・アプリを切り替えると制御権は自動的に解放されます**
  (ポケットの中での誤タッチを防ぐため)。復帰後は再度「制御権を取得」を押してください。実行中のジョブは
  制御権を手放しても止まりません。

### ファイルの読み込みと実行

読み込んだ G コードは**サーバに登録**され、全クライアントで共有されます(設計書 §14.7)。

- 別のブラウザ/端末から開いても、同じファイル名・同じ軌跡が表示されます(本文はサーバから取得されます)。
- 実行の開始は登録とは別操作です。ファイルを読み込んでいない端末からでも実行・再開できます。
- **ジョブ実行中(一時停止中を含む)は新しいファイルを読み込めません。** 再開先が変わってしまうためで、
  読み込むには先に停止します(UI は「停止して読み込む」確認を出します)。
- 完了・停止後も登録は残ります。同じファイルの再実行では再送は起きません。

### ヘルスチェック

```bash
curl http://<pi-host>:8080/healthz
# {"ok":true,"connected":<シリアル接続中か>}
```

---

## 6. 遠隔地からの利用(任意)

インターネット公開は本設計の対象外です。遠隔利用は [Tailscale](https://tailscale.com/) 等の WireGuard ベース VPN で Pi と操作端末を同一 tailnet に入れれば、アプリからは「LAN 内アクセス」として区別なく成立します(アプリ・実装の変更不要、ポート開放不要)。

---

## 7. 常駐化(任意 · systemd)

電源投入で即稼働させたい場合のみ、利用者が systemd ユニットを組めます。**本アプリはこれを前提にした作りにはしていません**(常駐を仮定した状態やロックを持ちません)。

`/etc/systemd/system/gcode-tracer.service` の例:

```ini
[Unit]
Description=Gcode Tracer remote server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=pi
WorkingDirectory=/home/pi/gcode-tracer
ExecStart=/usr/bin/node dist-electron/server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now gcode-tracer
journalctl -u gcode-tracer -f   # ログ(stdout/stderr は journald に流れる)
```

---

## 8. 開発(HMR・即時反映)

Pi 上でブラウザ UI を反復開発する場合、`dev:server` を使うと Vite の HMR(保存で即時反映)が効きます。VS Code / Cursor の **Remote-SSH** で Mac から Pi に入って編集すると快適です。

```bash
npm run dev:server
```

これは 2 プロセスを同時起動します:

- **Vite dev サーバ**(`vite --mode server --host`): レンダラを HMR 付きで配信(既定 `5173`)。この `--mode server` では Electron を起動しません(ヘッドレス向け)。
- **`server.ts`**(`tsx watch`): WS バックエンド(シリアル/状態/制御権)。`electron/`・`shared/`・`server.ts` を変更すると自動再起動します。

ブラウザで `http://<pi-host>:5173` を開きます。ページは Vite(5173)から、WebSocket は `server.ts`(既定 `8080`)へ繋ぎます。この接続先ポートは [`.env.server`](../.env.server) の `VITE_WS_PORT` で指定します(`server.ts` の `--port` と一致させること)。

補足:

- HMR が効くのはレンダラ(`src/`)のみ。バックエンドの変更は `tsx watch` による**プロセス再起動**で反映されます(ブラウザは再接続)。
- dev では `server.ts` の静的配信・SPA フォールバック・(将来の)HTTPS 経路は通りません。**デプロイ前に一度は本番の `npm run build` + `npm run server` で確認**してください。
- 本番ビルドでは `VITE_WS_PORT` は読み込まれず、ページと同一オリジンへ WebSocket 接続します(挙動は従来どおり)。

---

## 9. トラブルシューティング

| 症状 | 対処 |
|---|---|
| `/dev/ttyUSB0` にアクセスできない | `dialout` グループに追加して再ログイン(§2)。`--list-ports` で認識を確認。 |
| serialport の ABI エラー(`NODE_MODULE_VERSION`) | ヘッドレスは素の Node で動かす。electron を混在インストールした場合は `npm rebuild serialport` で Node ABI に戻す(設計書 §7)。 |
| ブラウザで UI が出るが接続できない | 制御チップが「サーバ未接続」表示なら WS が繋がっていない。ファイアウォール/バインドアドレスを確認(`--host 0.0.0.0`)、`/healthz` で稼働確認。`dev:server` の場合は `.env.server` の `VITE_WS_PORT` と `server.ts` の `--port` が一致しているかも確認。 |
| 「閲覧のみ」から操作できない | 制御権を取得する。他者が保持中の場合は解放・切断を待つ(§5)。 |
