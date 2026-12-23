# タイムライン EDL（CMX 3600）・FCPXML 1.11 往復書き出し＆読み込み 利用者シナリオ (Issue #1222)

## 目的

映像編集担当者および AI エージェントが、Shitateya で組んだタイムライン構成を DaVinci Resolve・Final Cut Pro・Premiere Pro などの外部プロ向け編集ソフトと往復交換できるよう、業界標準の 2 形式（**CMX 3600 EDL** および **FCPXML 1.11**）の純粋 Rust 生成・解析コア、アプリケーション層、CLI/MCP ツール、Tauri IPC コマンドを縦通しで整備する。

> 注: 本 PR では Rust コア・CLI/MCP（`export_timeline_interchange` / `import_timeline_interchange`）・Tauri IPC コマンド・利用者シナリオテストまでを縦通し実装する。GUI ダイアログ／パネルは後続 PR で接続する。

## 変更対象の範囲

- ドメイン層（新規）: `crates/shitateya-core/src/features/timeline/domain/edl_fcpxml.rs`（`timeline/domain/mod.rs` から公開）
- アプリケーション層: `crates/shitateya-core/src/features/timeline/application/flows/mod.rs`、`crates/shitateya-core/src/app/mod.rs`
- CLI / MCP 連携: `crates/shitateya-core/src/features/agent_bridge/domain/{mod.rs,catalog_discovery.rs,batch_plan.rs}`、`src-tauri/src/headless/{mod.rs,cli.rs,interchange.rs}`（新規）
- Tauri IPC 契約・コマンド: `src-tauri/src/contracts/timeline.rs`、`src-tauri/src/commands/timeline.rs`、`src-tauri/src/lib.rs`、`src/generated/bindings.ts`（自動再生成）
- 文書・契約テスト同期: `docs/agent-guide.md`、`README.md`、`crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs`
- 利用者シナリオテスト（新規）: `crates/shitateya-core/tests/edl_fcpxml_1222_scenarios.rs`
- 制約: 新規クレート追加なし（`Cargo.toml` / `Cargo.lock` 無変更・MIT 維持）、純粋 Rust 標準ライブラリ＋既存依存のみ

## 境界条件・セキュリティ原則

1. **有理数フレームレートとタイムコード精度**: `23.976`（`24000/1001`）・`24`・`25`・`29.97`（`30000/1001` NDF/DF）・`30`・`50`・`59.94`（`60000/1001` NDF/DF）・`60` fps の相互変換を既存 `RationalFps` / `format_timecode_for_frame` と一致させ、ドロップフレーム時の欠番時刻（例: 29.97 DF の `00;01;00;00` / `00;01;00;01`）や範囲外 `MM`/`SS`/`FF` を明確なエラーで拒否する。
2. **入力上限と不正データ防御**:
   - 入力バイト数上限: **4 MiB**（ファイル指定時も読み込み前にサイズ確認＋上限読み込み）
   - XML ネスト深さ上限: **64 階層**
   - イベント／クリップ／マーカー上限: 各 **10,000 件**
   - XML DTD / ENTITY（`<!DOCTYPE`, `<!ENTITY`, `<!ELEMENT`, `<!ATTLIST` 等・XXE / Billion Laughs）の無条件拒否。Shitateya が出力する FCPXML 1.11 にも `<!DOCTYPE>` を含めず、自己出力が厳格パーサーをそのまま通過すること。
   - 制御文字（文面・属性内の ASCII 制御文字）・`U+2028`・`U+2029`・`U+FEFF` の拒否、XML 実体参照・パーセントエンコードの厳格検証（`U+0000`・サロゲート・不正 Unicode 拒否）。
   - 有理分数・タイムコード・速度倍率のゼロ除算・オーバーフロー・非有限値（`NaN` / `Infinity`）・非正値・許容外範囲（速度 `0.1..=8.0`）の拒否。
3. **決定性と往復忠実性**:
   - 出力順は `(トラック種別順, トラック順, 開始フレーム, クリップ ID)` で決定的に固定する。
   - タイムライン上の複数トラック（V1/V2・A1/A2）、開始時刻、尺、`source_in_ms`、再生速度（`EffectKind::Speed`・可変 `SpeedRampSpec`）、トランジション（`CrossDissolve` / `Fade` / `DipToBlack` / `Slide`）、マーカー（位置・種別・色・ラベル・拍/小節情報）を損失なく往復復元する。
   - 外部の素の CMX 3600 EDL（`* SHITATEYA_*` コメント無し、`BL` A-side ディゾルブ行、`M2` 速度行、`* FROM CLIP NAME:`、`* SOURCE FILE:`、`* COMMENT:` / `* LOC:` マーカー）や外部 FCPXML 1.11（`<spine>`・`<gap>`・connected `<asset-clip lane="...">`・`<transition>`・`<timeMap>`・`<marker>`）も安全に取り込める。
4. **メタデータ埋め込みの境界（改ざん・偽装防止）**:
   - EDL コメントに付加する補助メタデータの区切り文字（`|`・`%`・改行）はエスケープし、クリップ名やマーカーラベルに `|` や特殊文字を含めてもイベント構造の注入や復元崩れが起きないこと。
   - FCPXML の `src="file://..."` は日本語や空白を含むパスを正しくパーセントエンコード／デコードすること。
5. **非破壊・Undo/Redo 統合**:
   - 読み込み時は既存履歴（`record_timeline_edit`）へ記録され、Undo/Redo で復元できること。
   - `replace_existing: false`（追記／マージ）時は既存トラック・マーカーを破壊せず、重複 ID を衝突回避して取り込むこと。
   - エラー時は既存プロジェクト・タイムライン状態を部分破壊しないこと（事前解析・検証後に反映）。

## 利用者シナリオ

### シナリオ 1: 複数トラック編集タイムラインの CMX 3600 EDL 往復

- **前提**: 23.976 fps（または 29.97 fps DF）の作品に、映像 2 トラック（V1/V2）・音声 2 トラック（A1/A2）、`source_in_ms` を持つトリム済みクリップ、再生速度変更（例: 2.0x・0.5x）、クロスディゾルブ、日本語と記号（`|`, `&`, `<`）を含むマーカーが配置されている。
- **操作**:
  1. タイムラインを CMX 3600 EDL へ書き出す。
  2. 書き出しテキストに `TITLE:`、`FCM:`、イベント行（`001  AX  V ...`）、`* FROM CLIP NAME:`、`* SOURCE FILE:`、`* COMMENT:`、`M2` 速度行、ディゾルブ（`D`）が含まれることを確認する。
  3. 別の空作品へその EDL を再読み込みする。
- **期待結果**:
  - 書き出しと再読み込みが成功し、トラック数・トラック種別・カット順序・開始時刻／尺・`source_in_ms`・再生速度・ディゾルブ・マーカーがすべて一致する。
  - 再書き出しした結果が初回出力と完全一致する（決定的・冪等）。

### シナリオ 2: 複数トラック編集タイムラインの FCPXML 1.11 往復

- **前提**: シナリオ 1 と同様に映像 2 トラック・音声 2 トラック・トリム・速度変更（一定速度および複数セグメントの可変速度ランプ）・トランジション・マーカー・日本語／空白入り素材パスを持つタイムライン。
- **操作**:
  1. タイムラインを FCPXML 1.11 へ書き出す。
  2. `<fcpxml version="1.11">`、`<resources>`（`<format>`, `<asset>`）、`<library><event><project><sequence><spine>`、`<asset-clip>`、`<timeMap>`、`<transition>`、`<marker>` が含まれ、かつ `<!DOCTYPE` を含まないことを確認する。
  3. 別の空作品へその FCPXML を再読み込みする。
- **期待結果**:
  - 全映像／音声トラック（`lane` 0, +1, -1, -2...）・開始時刻・尺・素材内位置・速度（一定／可変）・トランジション種別と尺・マーカー・日本語／空白入り素材パスが一致して復元される。
  - 特殊 XML 文字（`&`, `<`, `>`, `"`, `'`）が壊れずに往復する。

### シナリオ 3: 全標準フレームレートと NDF/DF タイムコードの往復・外部形式取込

- **前提**: `23.976` / `24` / `25` / `29.97`（NDF & DF）/ `30` / `50` / `59.94`（NDF & DF）/ `60` fps の各レートと、Shitateya 独自コメントを持たない外部ソフト由来の最小 EDL（`BL` ディゾルブ・`M2` 速度行・`* LOC:` マーカー）および外部 FCPXML 1.11（`<gap>`＋connected clip＋`<timeMap>`）。
- **操作**:
  1. 各レートで代表的なフレーム番号（特に 29.97 DF の `00;00;59;29` -> `00;01;00;02` および `00;09;59;29` -> `00;10;00;00` 境界、59.94 DF の `00;00;59;59` -> `00;01;00;04` 境界）をタイムコード変換・逆変換する。
  2. 外部最小 EDL / FCPXML を読み込む。
- **期待結果**:
  - 全レートで `frame -> timecode -> frame` が厳密一致する。
  - 外部形式からもクリップ時刻・尺・素材内位置・速度・ディゾルブ・マーカーが正しく取り込まれる。

### シナリオ 4: 破損・悪意ある・極端な入力の安全な拒否と既存状態保護

- **前提**: 既にクリップが 1 本以上配置された作品。
- **操作**: 以下を順に読み込みへ渡す。
  1. 4 MiB を超える過大入力（および `input_path` 経由の過大ファイル）
  2. `<!DOCTYPE ...>` / `<!ENTITY ...>` を含む XXE 風 FCPXML
  3. 64 階層を超える深いネスト XML、閉じタグ不一致、破損 XML
  4. 制御文字・`U+2028`・`U+2029`・`U+FEFF` を含む EDL / FCPXML
  5. ゼロ分母（`1/0s`）・オーバーフロー数値・負の尺・範囲外タイムコード（`00:60:00:00`、`00;01;00;00` at 29.97 DF）・許容外速度（`0.0`・`NaN`・`999.0`）
  6. 存在しないトラック／不正 `format`／`content` と `input_path` の同時指定・両方未指定
- **期待結果**:
  - すべて異常終了（パニック）せず、原因が判別できるエラーを返す。
  - 既存作品のタイムライン内容・リビジョン・クリップ数は 1 要素も変化しない。

### シナリオ 5: CLI / MCP 往復操作・`replace_existing: false`・Undo/Redo・契約同期

- **前提**: ヘッドレス `McpSession` で新規 `.sht` 作品を作成し、映像・音声クリップ・マーカー・ディゾルブ・速度を設定した状態。
- **操作**:
  1. `export_timeline_interchange`（`format: "edl"` / `"fcpxml"`）で文字列およびファイル（`output_path`）へ書き出す。
  2. 別作品へ `import_timeline_interchange`（`content` および `input_path`）で読み込み、`replace_existing: false` での追記、および `undo_project` での取り消しを確認する。
  3. `scripts/arch-check.py` およびカタログ同期テストを実行する。
- **期待結果**:
  - 応答の `summary` と実タイムライン内容（トラック・クリップ・時刻・尺・速度・マーカー・トランジション）が一致し、追記時は既存クリップが消えず、Undo で直前の状態に戻る。
  - `export_timeline_interchange` / `import_timeline_interchange` が `default_mcp_tools()`・`headless/`・`catalog_discovery.rs`（`Timeline` カテゴリ）・`docs/agent-guide.md`・`README.md` の全箇所で完全同期（全 143 ツール / `full` 公開 146 ツール）している。

## 独立レビューで見るべきポイント（「目的を果たせていなくても成功に見える」抜け穴）

- 書き出し時に `duration_ms` や `source_in_ms` が切り捨て／丸められ、再読み込み後も「だいたい同じ」だがフレーム境界や尺がズレるケース
- `replace_existing: false` で取り込んだ際に既存トラックやマーカーが消えたり、ID 衝突で別クリップが上書きされるケース
- EDL の `M2` 速度行や FCPXML の `<timeMap>` が無視されたまま 1.0x として読み込まれるケース
- FCPXML の connected clip（`lane != 0`）の `offset` が親クリップの `start` 相対なのに絶対時刻として誤解釈されるケース
- `<!DOCTYPE>` を自己出力してしまい、自前の XXE 拒否パーサーで再読込不能になるケース
- マーカーやクリップ名に `|`, `&`, `<`, `"`, 日本語、空白を含めたときに構造が崩れるケース
- エラーで弾かれたのに既存プロジェクトのリビジョンやタイムライン状態が書き換わっているケース
- `input_path` 経由の巨大ファイルや `output_path` 書き込み失敗時に一時ファイルが残る／メモリを過消費するケース
