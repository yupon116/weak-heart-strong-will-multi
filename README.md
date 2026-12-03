# 『Weak heart, Strong will』マルチプレイ版

シングル版（`~/workspace/weak-heart-game-full/`、v125）には一切手を入れず、別ビルドとして構築した
オンライン協力プレイ版。シングルプレイもそのまま遊べる1ファイル＋ビルド用ソース。

## 構成
- `index.html` — 完成品（これを公開・配布する）。土台はシングル版マスターv125のコピー。
- `build.js` — `src/mp.html` と `src/section19.js` を index.html の MP マーカー間へ差し込むビルド。
  実行： `cd ~/workspace/weak-heart-multi && node build.js`
- `src/section19.js` — マルチプレイ実装本体（SECTION 19：Mp / MpBattle / MpFlow）。
- `src/mp.html` — マルチプレイ用モーダル・パネルのHTML。
- `tests/` — jsdom＋ループバック疑似トランスポートによるヘッドレス検証。
  - `mp1.js` 接続基盤（27項目）／ `mp2.js` 戦闘同期（21項目）／ `mp3.js` 物語・作戦タイム・セーブ（26項目）／ `mp4.js` 仕上げ（11項目）／ `smoke_sp.js` シングルプレイ回帰（3項目）
  - 実行： `cd tests && node mp1.js` など（jsdom は単体版 parity_test の node_modules を参照）

## 通信
- 既定は PeerJS Cloud（CDN: peerjs@1.5.5、部屋ID接頭辞 `whmp1-`）。トランスポートは抽象化済みで、
  テスト用ループバック実装と差し替え可能（`whMpPrefs.transport` / `window.__MP_TRANSPORT__`）。
- バージョン定数 `MP_VERSION = "mp-1.0.0"` を参加時に照合（不一致は更新案内を表示して拒否）。

## 仕様
`~/workspace/weak-heart-game-full/MULTIPLAYER_PLAN.md` の決定事項（階段1〜6＋追加決定1〜3）に準拠。
未実装・解釈事項は同計画書と引き継ぎ報告を参照（ゲスト自身のEPショップ操作の中継、実ネットワークでの
PeerJS/TURN検証などが残課題）。
