# 利用者シナリオ: .cube 色調整ファイル読込時の引用符内 `#` 名称保護（Issue #709）

## 対象とする利用者・場面

DaVinci Resolve や Adobe Premiere Pro などの外部ツールから書き出した `.cube` 形式の色調整ファイル（LUT）を Shitateya へ取り込み、映像や写真の色味仕上げ・`.sht` 保存・再読込・色適用を行うカラーリストおよび映像制作者。

## 一本道シナリオと期待する外部観測結果

### 1. 引用符内の `#`・日本語・末尾注釈の保持

1. 以下の `TITLE` 行を持つ有効な `.cube` データを読み込む。
   - `TITLE "Kodak 2383 #D65"`
   - `TITLE "CM Finish #2" # studio master`
   - `TITLE 'Film Print #A' # alt cut`
   - `TITLE "映画風 #1 仕上げ" # 日本語タイトル`
   - `TITLE "Say \"Hi\" #3" # escaped quote`
2. 期待結果:
   - それぞれ順に `Kodak 2383 #D65` / `CM Finish #2` / `Film Print #A` / `映画風 #1 仕上げ` / `Say "Hi" #3` として復元され、`#` 以降の欠落や閉じ忘れの引用符が残らないこと。

### 2. 引用符なし名称のアポストロフィと末尾注釈

1. `TITLE Director's Look # note` を持つ `.cube` データを読み込む。
2. 期待結果:
   - 名称中の `'` が引用符開始と誤認されず、末尾注釈 `# note` だけが除外されて `Director's Look` になること。

### 3. 空の引用符名称・未閉じ引用符・通常コメント行

1. `TITLE "" # empty` の場合は空文字としてフォールバック名称が使われること。
2. `TITLE "Unclosed #1` のように閉じ引用符がない場合でも、`#1` が誤って削られず安全に保持されること。
3. `LUT_3D_SIZE`・`DOMAIN_MIN`・`DOMAIN_MAX`・RGB エントリ行の末尾コメント（`# ...`）は従来どおり正しく除外されること。

### 4. 保存・再読込・実色適用の一貫性

1. `TITLE "Golden #D65" # master` を持つ `.cube` を `CustomLutEntry` としてプロジェクトへ保存し、`.sht` を新しいアプリインスタンスで再読込する。
2. 期待結果:
   - 検証・再読込後の解決名称が `Golden #D65` であること。
   - 同じ `.cube` の色テーブル適用結果（Preview PNG / `apply_cube_lut_rgba`）が従来と完全一致すること。

## 非対象範囲

- フロントエンド側 LUT ブラウザ UI（PR #702 の領域）。
- `src-tauri/src/headless/` の MCP ツール追加・変更（PR #708 の領域）。
- 色テーブルの 3 次元補間式自体の変更。
