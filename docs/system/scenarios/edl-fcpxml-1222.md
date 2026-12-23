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
- 制約:
  - 新規クレート追加なし（`Cargo.toml` / `Cargo.lock` 無変更・MIT 維持）、純粋 Rust 標準ライブラリ＋既存依存のみ。
  - 新 2 ツールは `Timeline` カテゴリのみへ追加し、`CORE_RESIDENT_TOOL_NAMES`（7 件固定）・`COMPACT_TOOLS_LIST_MAX_BYTES`（12,000 B）は変更しない。

## 境界条件・セキュリティ原則

1. **有理数フレームレート・フレーム／ms 精度・DF/NDF 厳密検証**:
   - 対応標準レート: `23.976`（`24000/1001`）・`24`・`25`・`29.97`（`30000/1001` NDF/DF）・`30`・`50`・`59.94`（`60000/1001` NDF/DF）・`60` fps（既存 `RationalFps` / `format_timecode_for_frame` を唯一の正本として使用）。
   - フレーム精度クリップ（`start_frame` / `duration_frames` / `source_in_frame` 保持）は往復後に **フレーム値・ms 値の双方で 0 誤差一致**（`sync_ms_from_frames_rational` と同一の `end_ms - start_ms` 規則で算出）。
   - レガシー ms クリップ（`start_frame == None`）および非フレーム境界マーカーは、書き出し時に最近傍フレームへ量子化（尺 0 以下・極短尺で `rec_out <= rec_in` となるものは明確なエラーまたは `warnings` 記録で黙殺しない）。Shitateya 補助メタデータ付きマーカー（`* SHITATEYA_MARKER:` / FCPXML `note`）は元の `time_ms` を 0 誤差で保持する。
   - **DF/NDF 整合**:
     - `29.97 DF` の欠番フレーム（10 の倍数以外の毎分 `;00` / `;01`）および `59.94 DF` の欠番フレーム（`;00`〜`;03`）をすべて拒否。
     - `FCM: DROP FRAME` と非対応レート（23.976 / 24 / 25 / 30 / 50 / 60 等）の組み合わせは黙って NDF へフォールバックせず拒否。
     - `FCM`（または FCPXML `tcFormat`）と区切り文字（`:` / `;`）の矛盾を拒否。
     - 1 時間超（`01;00;00;00` 等）および 10 分境界（`00;09;59;29` -> `00;10;00;00`）の往復一致を保証。
2. **入力上限と不正データ防御**:
   - 入力バイト数上限: **4 MiB**（`input_path` は通常ファイルのみ、読み込み前にサイズ検査＋`take(MAX_INTERCHANGE_BYTES + 1)` で有界読み込み）。
   - XML ネスト深さ上限: **64 階層**、ノード総数上限: **100,000**、1 要素あたり属性数上限: **64**、属性値／テキスト長上限: **4,096 文字**。
   - イベント／クリップ／マーカー上限: 各 **10,000 件**。
   - `<fcpxml version="1.11">` の `version` 不一致（`1.11` 以外）、重複 `id`、未定義 `format`/`asset` 参照を拒否。
   - XML DTD / ENTITY（`<!DOCTYPE`, `<!ENTITY`, `<!ELEMENT`, `<!ATTLIST` 等・XXE / Billion Laughs）を無条件拒否。自己出力 FCPXML 1.11 にも `<!DOCTYPE>` を含めず、厳格パーサーをそのまま通過させる。
   - 制御文字（テキスト・属性内の ASCII 制御文字）・`U+2028`・`U+2029`・`U+FEFF` を拒否し、XML 実体参照（`&amp;` / `&lt;` / `&gt;` / `&quot;` / `&apos;` / 数値参照）で `U+0000`・サロゲート・不正 Unicode・制御文字を拒否。
   - `u32` オーバーフロー（`start_ms + duration_ms`）・有理分数ゼロ分母・巨大分子/分母オーバーフロー・非有限値（`NaN` / `Infinity`）・非正尺・`rec_out <= rec_in`・負の配置時刻（`saturating_sub(0)` で先頭へ寄せない）を拒否。
3. **トランジション・トラック種別・速度（`M2` / `<timeMap>`）の厳密契約**:
   - **トランジション**: `TransitionKind` 4 種すべて（`CrossDissolve`, `Fade`, `DipToBlack`, `Slide`）の種別と尺を往復保持する。外部 EDL の `BL`（黒）→クリップのディゾルブ行は `DipToBlack` として取り込み、通常ディゾルブは `CrossDissolve` と区別する。`duration_ms == 0` または `duration_ms > 10_000` は `TransitionSpec::validate` と同様に拒否する。
   - **トラック種別**: 映像は `TrackKind::Video`。音声は `TrackKind::AudioBgm` / `AudioAmbient` / `AudioSfx` を補助メタデータ（EDL `* SHITATEYA_TRACK:`、FCPXML `role`）で厳密復元し、外部ソフト由来の素の音声トラック（`A` / `lane < 0`）は既定で `AudioAmbient`（2 本目以降 `AudioSfx` または連番）へ決定的にマッピングする。
   - **再生速度**:
     - EDL `M2` 速度行は名目整数レートではなく**厳密な `RationalFps::as_f64()`** 基準で換算する（例: 23.976fps の 2.0x = `47.952` fps、29.97fps の 2.0x = `59.94` fps）。孤立 `M2`（直前イベントなし）・負速度（逆再生）・非有限値・許容範囲外（`0.1..=8.0` 外）を拒否する。
     - FCPXML `<timeMap>` は 2 点なら一定速度（`EffectKind::Speed`）、3 点以上なら各区間の出力タイムライン基準 `SpeedRampSpec { segments: [(start_ms, end_ms, speed), ...] }` を復元し、各セグメント境界と速度を厳密一致させる。非単調・重複・負の `<timept>` および範囲外速度（`0.1..=8.0` 外）を拒否する。
     - `SpeedRampSpec` と `EffectKind::Speed` が同一クリップに併存する場合は **`SpeedRampSpec` を優先**して書き出し・復元する。
4. **メタデータ埋め込み・`file://` URI・マーカー検証**:
   - EDL 補助コメント（`* SHITATEYA_*`）の区切り文字（`|`・`%`・改行）はパーセントエスケープし、クリップ名・`source_path`・マーカーラベルに `|`・`%`・`&`・`<`・`>`・`"`・`'`・空白・日本語を含めてもイベント偽装や復元崩れが起きないこと。
   - FCPXML の `src` は `file://` スキーム（ホストなしまたは空ホスト）のローカルパスのみをパーセントエンコード／デコードして受け入れ、非 `file://` スキーム（`http://`, `https://`, `javascript:` 等）・ホスト付き（`file://evil.example/...`）・デコード後制御文字（`%0D%0A`, `%00` 等）を拒否する（`shitateya://` や相対パスは安全に保持／拒否規則を一貫適用）。
   - `TimelineMarker` は `validate()`（`id` 非空/trim/制御文字禁止、`color_hex` 厳格 `#RRGGBB`、`beat_in_bar != Some(0)`、`!(bar_number == Some(0) && beat_in_bar == Some(1))`）を必須適用し、外部 `* LOC:` は位置・色（既定色マップ＋不明色は `#38bdf8`）・ラベルを正規化し、重複 ID を決定的に付番して衝突させない。
5. **非破壊・`replace_existing`・波及 ID 付替・原子的書込**:
   - `import_timeline_interchange` の `replace_existing` 既定値は **`false`（既存保護・追記）**（全置換は明示的に `replace_existing: true` を指定したときのみ）。
   - `replace_existing: false` で fps または DF 設定が既存シーケンスと一致しない場合はエラー拒否する（黙って混在・変換しない）。
   - `replace_existing: false` でクリップ ID が既存と衝突した場合は新 ID へ付け替え、**同一バッチ内の `speed_ramps`・`styled_transitions`・`audio_split_edits` 等の `clip_id` 参照もすべて追従して付け替える**。既存トラック・既存クリップ・既存マーカー・既存 `speed_ramps` は 1 要素も変化しない。
   - 0 イベント／0 クリップの有効ファイルは、エラーではなく空タイムライン（または追記時は無変更）として安全に扱い、`warnings` で知らせる。
   - 読み込み成功時は `record_timeline_edit` により Undo/Redo 履歴へ記録され、`undo_project` → `redo_project` が往復成立する。
   - エラー時は、タイムライン本体だけでなく **リビジョン・Undo/Redo 履歴長・`markers`・`speed_ramps`・ディスク上 `.sht` ファイル** が 1 バイト／1 要素も変化しない。
   - `output_path` 指定時は同一ディレクトリの一時ファイルへ書いてから原子的に置換し、書き込み失敗時に一時残骸を残さず既存ファイルを無傷に保つ。
6. **出力決定性と `format` 厳格契約**:
   - 出力順は `(トラック種別順, トラック順, 開始フレーム, クリップ ID)` で決定的に固定する。
   - MCP / CLI / Tauri IPC の `format` 引数は小文字 `"edl"` または `"fcpxml"` のみを厳格に受け付け、省略・大文字・未知値を拒否する。

## 利用者シナリオ

### シナリオ 1: 複数トラック編集タイムラインの CMX 3600 EDL 往復

- **前提**: `23.976` fps（および `29.97` fps DF・`01;00;00;00` 開始超）の作品に、映像 2 トラック（V1/V2）・音声 2 トラック（`AudioBgm` / `AudioSfx`）、フレーム精度クリップ（非 0 開始＋`source_in_frame`）、再生速度変更（2.0x・0.5x）、`TransitionKind` 全 4 種（`CrossDissolve`, `Fade`, `DipToBlack`, `Slide`）、およびクリップ名・`source_path`・マーカーラベルに日本語・空白・`|`・`%`・`&`・`<`・`>`・`"`・`'` を含むデータ。
- **操作**:
  1. タイムラインを CMX 3600 EDL へ書き出す。
  2. `TITLE:`、`FCM:`、`001  AX  V ...`、`* FROM CLIP NAME:`、`* SOURCE FILE:`、`* COMMENT:`、`M2`（`47.952` 等、分数レート基準）、ディゾルブ（`D`）が含まれることを確認する。
  3. 別の空作品へその EDL を再読み込みし、さらに再書き出しする。
- **期待結果**:
  - トラック数・各 `TrackKind`・カット順序・フレーム値および ms 値（0 誤差一致）・`source_in_frame`/`source_in_ms`・再生速度・全 4 種のトランジション種別と尺・マーカー全項目（特殊文字含む）が完全一致する。
  - 再書き出し結果が初回出力と完全一致する（決定的・冪等）。

### シナリオ 2: 複数トラック編集タイムラインの FCPXML 1.11 往復

- **前提**: シナリオ 1 と同様に映像 2 トラック・音声 2 トラック（`AudioBgm` / `AudioSfx`）、非 0 開始かつ `start != offset` の親クリップ／`<gap>` にぶら下がる connected `<asset-clip lane="+1|-1|-2">`、一定速度クリップおよび 3 点以上の可変 `SpeedRampSpec` クリップ、`TransitionKind` 全 4 種、特殊文字＋日本語／空白入り `source_path`・クリップ名・マーカーラベル。
- **操作**:
  1. タイムラインを FCPXML 1.11 へ書き出す。
  2. `<fcpxml version="1.11">`、`<resources>`（`<format>`, `<asset>`）、`<library><event><project><sequence><spine>`、`<asset-clip>`、`<timeMap>`、`<transition>`、`<marker>` が含まれ、かつ `<!DOCTYPE` を含まないことを確認する。
  3. 別の空作品へ再読み込みする。
- **期待結果**:
  - 全映像／音声トラック（`lane` 0, +1, -1, -2）と `TrackKind`、親 `start` 相対 `offset` から復元した開始時刻・尺・`source_in` が 0 誤差一致する。
  - 一定速度は `EffectKind::Speed`、可変速度ランプは `<timeMap>` の各セグメント `(start_ms, end_ms, speed)` ごとに一致し、`SpeedRampSpec` 優先規則が保たれる。
  - 全 4 種のトランジション・マーカー・特殊文字・日本語/空白入り `file://` パスが壊れずに往復する。

### シナリオ 3: 全標準レート NDF/DF タイムコード往復・外部形式取込

- **前提**: `23.976` / `24` / `25` / `29.97`（NDF & DF）/ `30` / `50` / `59.94`（NDF & DF）/ `60` fps、外部最小 EDL（`* SHITATEYA_*` 無し、`BL` ディゾルブ行、通常ディゾルブ、`M2` 速度行、`* LOC:` マーカー重複あり）、および外部 FCPXML 1.11（`<gap>`＋非 0 `start != offset` 親＋connected `<asset-clip>`＋`<timeMap>`）。
- **操作**:
  1. 各レートで境界フレーム（29.97 DF: `00;00;59;29` -> `00;01;00;02`, `00;09;59;29` -> `00;10;00;00`, `01;00;00;00` 超、59.94 DF: `00;00;59;59` -> `00;01;00;04`）を相互変換する。
  2. 外部最小 EDL / FCPXML を読み込む。
- **期待結果**:
  - 全レートで `frame -> timecode -> frame` が厳密一致する。
  - 外部 EDL の `BL` は `DipToBlack`、通常 `D` は `CrossDissolve` として取り込まれ、`M2` 速度・`* LOC:` 重複回避・外部 FCPXML の `<gap>`／親相対 `offset`／`<timeMap>` も正しく取り込まれる。

### シナリオ 4: 破損・悪意ある・極端な入力の安全な拒否と完全無破壊

- **前提**: クリップ・マーカー・`speed_ramps` を持ち Undo 履歴が積まれた保存済み `.sht` 作品。
- **操作**: 以下を順に読み込み／書き出しへ渡す。
  1. 4 MiB 超の過大入力（および `input_path` 経由の過大ファイル）
  2. `<!DOCTYPE ...>` / `<!ENTITY ...>` を含む XXE 風 FCPXML、`<fcpxml version="1.9">` 不一致、重複/未定義 `id`/`ref`
  3. 64 階層超ネスト、属性数上限超過、閉じタグ不一致、破損 XML
  4. 制御文字・`U+2028`・`U+2029`・`U+FEFF`、非 `file://`／ホスト付き `src`、`%0D%0A` デコード後制御文字、不正 `TimelineMarker`（`color_hex` 不正、`beat_in_bar=0`、`bar_number=0 && beat_in_bar=1`）
  5. ゼロ分母（`1/0s`）・巨大有理数/`u32` オーバーフロー・負の配置時刻・`rec_out <= rec_in`・`> 10_000 ms` トランジション
  6. 29.97 DF 欠番（`00;01;00;00`, `00;01;00;01`）・59.94 DF 欠番（`00;01;00;00`〜`03`）・非 DF レートへの `FCM: DROP FRAME`・`FCM` と `;`/`:` 矛盾
  7. 孤立 `M2`・負速度・範囲外速度（`0.0`, `NaN`, `999.0`）・非単調／重複 `<timept>`
  8. 不正 `format`（省略・大文字 `"EDL"`・未知値）、`content` と `input_path` の同時指定／両方未指定、書き込み不能な `output_path`（および既存ファイル上書き失敗）
- **期待結果**:
  - すべて異常終了（パニック）せず明確なエラーを返す。
  - エラー前後で、作品のクリップ・マーカー・`speed_ramps`・リビジョン・Undo/Redo 履歴長・ディスク上 `.sht` バイト列が完全不変である。
  - `output_path` 書込失敗時に一時ファイルの残骸がなく、既存出力ファイルも破壊されない。

### シナリオ 5: CLI / MCP / Tauri IPC 往復・`replace_existing: false` 波及付替・Undo/Redo・契約同期

- **前提**: ヘッドレス `McpSession` と CLI で操作可能な新規 `.sht` 作品（既存クリップ・マーカー・`speed_ramps` あり）。
- **操作**:
  1. `export_timeline_interchange`（`format: "edl"` / `"fcpxml"`）を MCP および `shitateya cli apply` で文字列・`output_path` へ書き出す。
  2. 同一 ID を含む EDL/FCPXML を `replace_existing` 省略（既定 `false`）で別作品へ取り込み、ID 衝突時の `speed_ramps` / クリップ追従付替と既存要素の無変化を確認する。さらに別 fps 作品への追記拒否を確認する。
  3. `undo_project` → `redo_project` を往復実行する。
  4. 不正引数で `shitateya cli apply` を実行し、非 0 終了コードかつ半端な出力ファイルが生成されないことを確認する。
  5. `scripts/arch-check.py`、カタログ同期テスト、および `just gen-types`（`src/generated/bindings.ts` 同期）を検証する。
- **期待結果**:
  - `summary` と実タイムライン内容が一致し、`replace_existing: false` で既存要素が保たれつつ衝突 ID の付随データも正しく追従する。
  - `undo_project` / `redo_project` が往復成立する。
  - `export_timeline_interchange` / `import_timeline_interchange` が `default_mcp_tools()`・`headless/`・`catalog_discovery.rs`（`Timeline` カテゴリのみ、`CORE_RESIDENT_TOOL_NAMES` 7 件維持）・`docs/agent-guide.md`・`README.md`・`bindings.ts` の全箇所で完全同期（全 143 ツール / `full` 公開 146 ツール）している。
