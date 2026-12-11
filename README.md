# psf2youtube

Final Fantasy Tactics の PSF を [PSF Channel Player](https://apoplexy-yyyy.github.io/spcWebPlayer/psf.html) と同じ条件で再生した動画を作り、YouTube と X に毎日1曲ずつ自動投稿する仕組みです。

## 動画の内容

PSF Channel Player をヘッドレスブラウザで実際に動かして録画します。設定は：

- ループ: ゲームと同じループ
- 切替: 順番に / パターン: 1 楽器ごと（楽器ごと表示）
- 表示: ピアノロール・曲全体・楽器ごと・重ねて表示
- OFF の楽器は小さく鳴らす（20%）

1周目は全楽器で演奏し、ループ境界ごとに次の楽器がソロになります。全楽器が1回ずつソロを終えた時点で録画を止めます（曲により10〜40分程度）。

## 構成

- `scripts/analyze.js` — spcWebPlayer の JS を Node で動かし、ループ位置と楽器グループを解析（`cache/*.json`）
- `scripts/render-video.js` — Playwright + CDP スクリーンキャストで画面収録し、MediaRecorder で実際の音声を取得して MP4 化
- `scripts/render-audio.js` — Node 側で同条件の WAV をレンダリングする予備実装（現在は未使用）
- `scripts/upload-youtube.js` — YouTube Data API v3 でアップロード
- `scripts/post-x.js` — X API v2 で動画投稿（長すぎて拒否された場合はテキストのみで再投稿）
- `scripts/daily.js` — 次の未投稿曲を処理するオーケストレーション
- `data/priority.txt` — 人気順の優先曲リスト（残りはトラック番号順）
- `state.json` — 投稿済み履歴（GitHub Actions でコミットして永続化）

## GitHub Actions での自動実行

`.github/workflows/daily.yml` が毎日 09:00 JST に `scripts/daily.js` を実行します。

### 必要な Secrets

**YouTube（okcysk@gmail.com）**

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成し、YouTube Data API v3 を有効化
2. OAuth 同意画面を設定（External / アプリ名は任意）。テストモードだとリフレッシュトークンが7日で切れるので、可能なら「本番」にする
3. 認証情報 → OAuth クライアント ID（種類: デスクトップアプリ）を作成
4. `YT_CLIENT_ID` / `YT_CLIENT_SECRET` を Secrets に登録
5. リフレッシュトークン取得:

   ```
   YT_CLIENT_ID=... YT_CLIENT_SECRET=... node scripts/get-yt-token.js
   ```

   ブラウザで okcysk@gmail.com を選んで認可するとトークンが表示されるので `YT_REFRESH_TOKEN` に登録

**X（okcysk@gmail.com）**

1. [X Developer Portal](https://developer.x.com/) でアプリを作成（Read and Write 権限）
2. Keys and tokens から以下を Secrets に登録:
   - `X_API_KEY`（API Key / consumer key）
   - `X_API_SECRET`（API Secret / consumer secret）
   - `X_ACCESS_TOKEN`（Access Token）
   - `X_ACCESS_SECRET`（Access Token Secret）

注意: 無料アカウントは動画が 140 秒までの制限がある場合があります。その場合は自動的に「YouTube リンク付きテキスト」で投稿されます。

### リポジトリ

このフォルダを GitHub リポジトリとして push してください（`psf/` の PSF ファイル約1.5MBを含む。private 推奨）。ワークフローは `spcWebPlayer` を public リポジトリから clone します（private の場合は PAT が必要）。

## ローカルでの実行

```bash
npm install
npx playwright install chromium

# 1曲だけ解析
node scripts/analyze.js "psf/Final Fantasy Tactics (EMU).zophar/137 Apoplexy (OST extended version).psf"

# 動画生成（テストは --cap 秒数）
node scripts/render-video.js "cache/137 Apoplexy (OST extended version).json" --cap 300 --out out/test.mp4

# 投稿テスト
node scripts/upload-youtube.js out/test.mp4 "テスト"
node scripts/post-x.js out/test.mp4 <(echo "テスト投稿")

# 1日分の処理（投稿は環境変数が必要）
node scripts/daily.js --dry-run
```
