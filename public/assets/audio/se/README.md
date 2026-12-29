# 効果音

KenneyのInterface Sounds 1.0とImpact Sounds 1.0から選定。ライセンスは両パックとも **CC0 1.0**。付属ライセンスは [licenses/](licenses/) に原文のまま収録しています。

| 用途 | 配置名（Ogg / WAV） | パック | 元ファイル |
| --- | --- | --- | --- |
| 選択 | select | Interface Sounds | select_001.wav |
| 接続完了 | connected | Interface Sounds | confirmation_001.wav |
| 打撃 | hammer | Impact Sounds | impactSoft_heavy_000.ogg |
| 防御成功 | guard | Impact Sounds | impactMetal_medium_000.ogg |
| 反則 | foul | Interface Sounds | error_005.wav |
| 得点 | point | Interface Sounds | confirmation_002.wav |

打撃には柔らかい衝撃音、防御には金属の衝撃音を割り当てています。ひとりで遊ぶ・二人対戦の選択・接続完了・確定結果で再生します。音量は掛け声と共通です。Oggの読み込み・デコードに失敗するとWAVへ切り替え、両形式が利用できない場合は無音で対戦を続けます。

## 不足

- `win.ogg` / `win.wav`：対戦全体の勝利用演出音。
- `lose.ogg` / `lose.wav`：対戦全体の敗北用演出音。

今回取得した2パックからは専用の勝敗演出音を確保できていません。別の音を仮置きせず、未配置としています。

## 出典と変換

- 公式：[Interface Sounds](https://kenney.nl/assets/interface-sounds)、[Impact Sounds](https://kenney.nl/assets/impact-sounds)
- 公式ZIPの取得がHTTP 403で失敗したため、付属ライセンスを確認できる公開再配布先から取得。
- Interface Sounds：[Calinou/kenney-interface-sounds](https://github.com/Calinou/kenney-interface-sounds/tree/4596a49eaf5a533948d49a47467f606bcdea70ff)。再配布版のWAVを保持し、FFmpegでOgg Vorbis（quality 5）を作成。
- Impact Sounds：[Efe-Oral/2D-Adventure-Game内の配布ZIP](https://github.com/Efe-Oral/2D-Adventure-Game/blob/1a4164cc909cc628f1a63146f8104a29039295e4/kenney_impactsounds.zip)。元のOggを保持し、FFmpegで16-bit PCM WAVを作成。
- 音量・長さ・サンプルレートは変更していません。WAVはOggが利用できない場合の代替形式です。
- 取得URL、元ファイル名、変換内容、アーカイブと各音声のSHA-256は [manifest.json](manifest.json) に記録しています。
