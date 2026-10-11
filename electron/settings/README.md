# settings/

## 責務

- `settingsStore.ts`: UI から変更され、再起動後も残すべき設定(永続設定)を JSON ファイル 1 つへ読み書きするのみ。
  - 現在の対象: `jobSettings`(完了時に原点へ戻る)。
  - 保存先はエントリポイントが決めて注入する。Electron 版は `app.getPath('userData')/settings.json`、
    リモート版は `$XDG_CONFIG_HOME/gcode-tracer/settings.json`(手で編集する `config.json` とは別ファイル)。

## やってはいけないこと(不変条件)

- `AppState` を保持・複製しないこと。設定値の保持者は `grbl/state.ts` であり、ここは起動時の読み込み(`load`)と
  変更時の書き戻し(`save`)だけを行う。両者の結線は `app.ts` が担う。
- 壊れた・読めない設定ファイルでアプリを起動不能にしないこと。既定値で続行し、`onError` で通知する。
- 表示専用の設定(Renderer の `localStorage`、CLAUDE.md の Display settings)をここへ持ち込まないこと。
  ここは Main の挙動を変える設定のみを扱う。
