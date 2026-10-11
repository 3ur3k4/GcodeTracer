/**
 * リモート運用のアクセスキー(設計書 §8)の受け取りと保持。
 *
 * 共有リンク `https://<host>/?key=<accessKey>` で開かれたら、キーをこの端末に保存してアドレスバーから消す
 * (画面共有・スクリーンショット・履歴からの漏洩を減らすため)。以降はリンク無しで開いても保存済みのキーで繋がる。
 * 保存できない環境(ストレージ無効)では URL にキーを残し、ページ内遷移でも引き継がれるようにする。
 *
 * localStorage を触るのはこのモジュールだけ。キーは表示設定ではなく接続資格情報だが、
 * 「保存キーとシリアライズを 1 箇所に閉じる」方針(CLAUDE.md)は同じく守る。
 */
const STORAGE_KEY = 'remote.accessKey'
const QUERY_PARAM = 'key'

/** URL のキーを取り込み(あれば保存して URL から除去)、使うべきキーを返す。無ければ null。 */
export function resolveAccessKey(): string | null {
  const url = new URL(window.location.href)
  const fromUrl = url.searchParams.get(QUERY_PARAM)
  if (fromUrl) {
    if (save(fromUrl)) {
      url.searchParams.delete(QUERY_PARAM)
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    }
    return fromUrl
  }
  return load()
}

function save(value: string): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, value)
    return true
  } catch {
    return false
  }
}

function load(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}
