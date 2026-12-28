# たたいてかぶってジャンケンポン！

**[GitHub Pagesで遊ぶ](https://kaityo256.github.io/tataite-kabutte/)**

<a href="https://kaityo256.github.io/tataite-kabutte/"><img src="qrcode.png" alt="GitHub Pagesを開くQRコード" width="256" /></a>

スマートフォン2台をQRコードで接続して遊ぶブラウザゲームです。1台でランダムな相手と遊ぶ「テストプレイ」もあります。

## ローカルでのテスト

Node.js 22.12以降（または24系）とnpmを使用します。

```sh
npm ci
npm run play
```

ブラウザで `http://127.0.0.1:5173/` が開きます。使用中なら空いているポートへ自動で切り替わるので、ターミナルの `Local:` に表示されたURLを開いてください。タイトルの「テストプレイ」から1台で遊べます。終了は `Ctrl+C` です。

自動テスト・型チェック・本番ビルドをまとめて実行：

```sh
npm run check
```

Google Chromeで、実際のWebRTCを使う2画面のブラウザテストを実行：

```sh
npm run build
npm run test:browser
```

`google-chrome` がPATH上にない場合は、環境変数 `CHROME_BIN` に実行ファイルのパスを指定してください。カメラ入力はQR画像の動画で代替し、結果画面の画像は `test-results/` に保存します。

スマートフォンのカメラ利用にはHTTPSが必要です。2台で遊ぶ場合は公開サイトなどのHTTPS環境を使ってください。同じWi-Fiでも端末間通信が禁止されている場合は接続できません。詳しい仕様は [PLAN.md](PLAN.md) を参照してください。

## ライセンス

### ソースコード

このプロジェクトで作成したソースコードには **[MIT License](LICENSE)** を適用します。

Copyright (c) 2026 H. Watanabe

### 音声

掛け声には **VOICEVOX:春日部つむぎ** を使用しています。

音声データ（`public/assets/audio/voice/`）はMIT Licenseの適用対象に含みません。音声の利用・再配布には、クレジット表示と以下の規約が適用されます。

- [VOICEVOX ソフトウェア利用規約](https://voicevox.hiroshiba.jp/term/)
- [春日部つむぎ利用規約](https://tsumugi-official.studio.site/rule)

効果音（`public/assets/audio/se/`）は **Kenney / CC0 1.0** です。素材の対応表・取得元・付属ライセンスは [効果音の配置情報](public/assets/audio/se/README.md) を参照してください。効果音はテストプレイ・二人対戦で再生され、画面の音量スライダーで掛け声と一緒に調整できます。勝利・敗北専用の音は未配置です。

### 第三者ライブラリ

依存ライブラリには、それぞれのライセンスが適用されます。出典・クレジットは [CREDITS.md](public/assets/CREDITS.md) を参照してください。ビルド時には、プロジェクトの `LICENSE` と第三者ライブラリのライセンス全文を配信物に含めます。
