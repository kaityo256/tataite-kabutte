# クレジット・素材配置状況

掛け声は「掛け声を聴く」から試聴できます。

## ソースコード

このプロジェクトで作成したソースコードはMIT Licenseです（Copyright (c) 2026 H. Watanabe）。ライセンス全文は配信物の `LICENSE` に含まれます。音声データと第三者ライブラリには、以下のそれぞれの規約・ライセンスが適用されます。

## 掛け声

- クレジット：**VOICEVOX:春日部つむぎ**
- 素材：ユーザー提供の `tataite.wav`（掛け声）。原音を `audio/voice/janken.wav` に移動し、同じ音声をOgg Vorbisに変換して `audio/voice/janken.ogg` に配置。
- 提供元：[VOICEVOX 春日部つむぎ](https://voicevox.hiroshiba.jp/product/kasukabe_tsumugi/)
- 利用条件：[VOICEVOX ソフトウェア利用規約](https://voicevox.hiroshiba.jp/term/)および[春日部つむぎ利用規約](https://tsumugi-official.studio.site/rule)に従う。音声の利用・再配布時にも、クレジットを表示し、両規約を遵守すること。
- 音声の権利は、ゲームコードや他ライブラリのライセンスとは別に扱う。

## 効果音（配置済み・再生への組み込みは未実施）

- 提供元：**Kenney** — [Interface Sounds](https://kenney.nl/assets/interface-sounds) / [Impact Sounds](https://kenney.nl/assets/impact-sounds)。両パックとも付属ライセンスで **CC0 1.0** を確認。
- 選択、接続完了、打撃、防御成功、反則、得点の6種類を `audio/se/` にOggとWAVで配置。勝利・敗北の専用演出音は未配置。
- [用途と元ファイルの対応・取得元・変換内容](audio/se/README.md) / [Interface Sounds付属ライセンス](audio/se/licenses/kenney-interface-sounds.txt) / [Impact Sounds付属ライセンス](audio/se/licenses/kenney-impact-sounds.txt)

## 使用ライブラリ

- QR生成：[qrcode](https://github.com/soldair/node-qrcode) — MIT
- QR読み取り：[jsQR](https://github.com/cozmo/jsQR) — Apache-2.0
- 圧縮：[pako](https://github.com/nodeca/pako) — MIT / Zlib（zlib由来部分）

各ライブラリのライセンス全文は、ビルド時に THIRD_PARTY_LICENSES.txt へ収録する。

棒人間、道具、faviconはこのプロジェクトのコードで描画している。
