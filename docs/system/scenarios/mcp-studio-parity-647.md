# CLI / MCP からの複合クリップ・写真マスク切替・独自 3D LUT・声の整音操作シナリオ（Issue #647）

## 目的と利用者

- **利用者**: 映像・写真制作の自動化や下準備を担う外部 AI エージェント（`shitateya mcp` / `shitateya cli apply`）および、その `.sht` 作品ファイルを受け取って仕上げる人間の編集者
- **背景と困りごと**:
  - Shitateya の Rust エンジン（`ShitateyaApp`）と GUI はすでに **複合クリップ／入れ子シーケンス（#477）**・**Photo レイヤーマスクの有効／無効と反転（#627）**・**カスタム `.cube` 3D/1D LUT**・**Fairlight Voice Cleanup（声の整音）** を備えているが、ヘッドレス CLI / MCP の操作口からはこれらを設定・確認・変更できない。
  - 自動編集から人の仕上げへ一気通貫で引き継げず、手作業での作り直しや受け渡し時の確認漏れが発生している。
- **達成したい状態**:
  - 同じ `.sht` プロジェクトに対し、CLI / MCP から GUI と同一スキーマで 4 機能を安全に操作・確認でき、保存再読込後も欠落しない。
  - 確認用静止画（`render_timeline_frame` / `export_image`）・書き出し動画（`export_video`）・書き出し音声（`export_audio_wav`）の各経路で、同一の Rust 評価・描画・音声処理による明確な変化と一致が確認できる。
  - 誤った入力・ロック中レイヤー・存在しない対象ではメモリ状態・Undo/Redo 履歴・保存済み `.sht` を一切変えずに分かりやすい日本語（必要に応じ候補 ID 付き）で理由を返して拒否する。
  - すでに同一状態となる再実行（冪等な呼び出し）では、空の Undo 履歴を積まず、Redo 履歴を消さず、`.sht` ファイルのバイト列も変化させない。

## 対象ツール（新規 8 ツール、総数 119 → 127）

| ツール名 | 役割 |
| :--- | :--- |
| `create_compound_clip` | 選択した親タイムライン上のクリップ群（`selections`）を 1 階層の複合クリップ定義とプロキシクリップへまとめる |
| `place_compound_clip_reference` | 既存複合クリップ定義の共有参照インスタンスを別トラック・別時刻へ追加配置する |
| `update_compound_nested_clip` | 複合クリップ内部の個別リーフクリップを部分更新し、すべての共有参照インスタンスへ反映させる |
| `manage_compound_clip` | `action` により `inspect_usages`（使用箇所と影響範囲の読み取り専用確認）・`unlink`（単一インスタンスの独立化）・`decompose`（元のフラットなクリップへの展開）を実行する |
| `set_layer_mask_options` | Photo レイヤーのマスク有効／無効（`mask_disabled`）および反転（`mask_inverted`）を部分更新する（ロック中レイヤー拒否・冪等無操作） |
| `upsert_custom_lut` | Adobe / Iridas `.cube` 形式のカスタム 3D/1D LUT を登録・更新し、任意で指定映像クリップの `clip_advanced_color.lut` へ同時適用する |
| `delete_custom_lut` | 登録済みカスタム LUT を削除し、参照している全クリップの `selected_lut_id` を安全に解除する（未存在 ID は候補付き拒否） |
| `set_track_voice_cleanup` | 音声・映像トラックまたは `"master"` バスに Fairlight Voice Cleanup（プリセット／個別パラメータ／解除）を設定する（字幕トラック拒否・冪等無操作） |

## 利用者シナリオ

### シナリオ 1: 複合クリップの作成・共有配置・編集伝播・使用箇所確認・独立化・展開（#477）

1. 制作アシスタントが色・配置が異なる 2 つの映像クリップ（または動画＋音声クリップ）を配置した `.sht` を用意し、基準状態のプレビュー PNG を出力する。
2. `create_compound_clip`（MCP）で選択クリップを 1 階層の複合クリップ（`compound_id` 指定または自動採番）へまとめ、続けて `place_compound_clip_reference`（MCP）で同じ `compound_id` の 2 つ目の共有参照を別時刻（例: `start_ms: 2000`）へ配置する。
3. `manage_compound_clip`（`action: "inspect_usages"`）を呼び出し、`is_shared: true`、`usage_count: 2`、配置済みトラック／クリップ ID／時刻／`episode_label` / `usage_label` が読み取り専用で取得できることを確認する。
4. `update_compound_nested_clip`（CLI `shitateya cli apply` または MCP）で複合クリップ内部クリップの `adjustment`（例: 色調・明るさ／彩度）または `source_path` / `transform` を更新する。
   - **伝播確認**: 1 つ目の参照時刻と 2 つ目の参照時刻の**両方**で、`render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 デコードフレーム）の双方に変更が反映され、基準フレームとの明確な画素差分および PNG ↔ MP4 の一致（PSNR >= 26dB 相当）が確認できること。
5. `manage_compound_clip`（`action: "unlink"`）で 2 つ目の参照インスタンスだけを独立化する。
   - その後、`update_compound_nested_clip` で元の `compound_id` を再編集すると、1 つ目の参照だけ変化し、独立化した 2 つ目の参照は直前の見た目を維持すること（`inspect_usages` でも `is_shared: false`, `usage_count: 1` となること）。
6. `manage_compound_clip`（`action: "decompose"`）でプロキシクリップを元のフラットなクリップへ展開し、`restored_selections` と展開後タイムライン上の実クリップを確認する。
7. 各操作が `undo_project` / `redo_project` で正しく戻り・やり直せること、および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で複合クリップ定義・共有状態・独立状態・展開結果がすべて維持されることを確認する。

### シナリオ 2: Photo レイヤーマスクの有効／無効と反転（#627）

1. 制作アシスタントが背景レイヤー（例: 青系単色）と前景レイヤー（例: 赤系単色）＋部分マスク（ブラシストロークまたはマスク領域付き）を持つ Photo プロジェクト `.sht` を用意し、基準状態のプレビュー・書き出し画像（PNG / JPEG）を出力する。
2. `set_layer_mask_options`（MCP）で `mask_disabled: true` を設定すると、マスクが効かず前景が全面表示され、`mask_inverted` を省略した値が維持されること。
   - 書き出し PNG（`export_image` format `"png"`）と JPEG（format `"jpeg"`）、および `ShitateyaApp::render_project_preview` 相当の確認画像の双方で、基準状態との明確な画素差分が確認できること。
3. `set_layer_mask_options`（CLI `shitateya cli apply`）で `mask_disabled: false, mask_inverted: true` を設定すると、マスク領域が反転した画素（元のマスク表示部と隠蔽部が入れ替わる）がプレビューと書き出し静止画の双方で確認できること。
4. **冪等性（MCP・CLI 双方）**: すでに同一の `mask_disabled` / `mask_inverted` で再実行したとき、`changed: false` が返り、新しい Undo 履歴が積まれず、既存の Redo 履歴が維持され、`.sht` ファイルのバイト列が 1 バイトも変わらないこと。
5. **ロック中レイヤー保護**: `set_layer_locked` で対象レイヤーをロックした後の `set_layer_mask_options`（値変更あり・同一値とも）は日本語の `InvalidRequest` で拒否され、状態・Undo 履歴・`.sht` が一切変化しないこと。
6. **永続化・履歴**: 新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で `mask_disabled` / `mask_inverted` が維持され、`undo_project` / `redo_project` で往復できること。

### シナリオ 3: カスタム `.cube` 3D LUT の登録・適用・削除

1. 制作アシスタントが映像クリップを 1 つ以上配置した `.sht` を用意し、基準時刻の `render_timeline_frame`（PNG）と `export_video`（MP4 デコードフレーム）を取得する。
2. `upsert_custom_lut`（MCP）で有効な `.cube` 3D LUT（例: `LUT_3D_SIZE 2` で赤／青チャネルを大きく入れ替える明確な変換表）を登録しつつ、`apply_to_clip_id`（＋ `intensity: 1.0`）で映像クリップへ適用する。
   - **色変化と一致確認**: `render_timeline_frame`（PNG）と `export_video`（MP4 デコードフレーム）の双方で、基準フレームに対して明確な色味シフト（RGB チャネル差分の反転・大きな MAE 差）が発生し、かつ PNG ↔ MP4 の画素が符号化誤差内で一致（PSNR >= 26dB 相当）すること。
   - **同時指定の契約**: `apply_to_clip_id` を同時指定したとき、ヘッドレス層は変更前に LUT データと対象映像クリップの両方を全検証し、片方でも不正なら LUT 登録もクリップ変更も Undo 履歴も `.sht` も一切変えずに拒否する。両方有効かつ両方変更ありの場合は「LUT 保存 → クリップ LUT 適用」の順で実行する（`ShitateyaApp` 公開 API を変更しないため Undo は最大 2 段、片方のみ変更時は 1 段）。
3. **冪等性**: 同一の `lut_id` / `title` / `cube_text`（および指定時のみ同一のクリップ LUT 設定）を再実行したとき、Undo 履歴を増やさず、既存の Redo 履歴を維持し、`.sht` ファイルのバイト列が変化しないこと。
4. `upsert_custom_lut`（CLI）で同じ `lut_id` の `.cube` 内容を差し替えて更新できること、および新規 `ShitateyaApp` での `.sht` 再読込後に `custom_luts` と `clip_advanced_color.lut` が保持されることを確認する。
5. `delete_custom_lut`（MCP または CLI）で削除すると、`custom_luts` から除かれると同時に適用先クリップの `selected_lut_id` が `None` へ解除され、再描画した PNG と MP4 フレームが基準の色味へ戻ること。`undo_project` / `redo_project` で復元・再削除できること。

### シナリオ 4: Fairlight Voice Cleanup（声の整音）の設定・プリセット・解除

1. 制作アシスタントが音声クリップ（実ファイル WAV、低域ハム・高域歯擦音を含む合成テスト信号）を配置した `.sht` を用意する。
2. `set_track_voice_cleanup`（MCP）で音声トラックにプリセット（例: `"room_hum_50hz"` や `"interview_indoor"`）を指定して有効化する。
3. `set_track_voice_cleanup`（CLI `shitateya cli apply`）で個別項目（例: `rumble_cut_hz: 120`, `de_esser_reduction_db: 6.0`, `de_esser_freq_hz: 6800`, `hum_removal_mode: "60hz_west_jp"`, `clarity_boost_db: 2.5`, `voice_isolation_pct: 55.0`）を部分更新し、未指定項目が維持されることを確認する。
4. `"master"` バスへの設定も受け付け、新規 `ShitateyaApp` インスタンスでの `.sht` 再読込後も `track_voice_cleanup` が完全に保持されることを確認する。
5. **音声・動画書き出し検証**:
   - `ShitateyaApp::export_audio_wav`（適用前後の WAV 出力比較）で有効な WAV が生成され、適用前後で信号エネルギー／波形が変化すること。
   - `export_video`（MP4 書き出し）で FFmpeg による音声付き有効 MP4 が正常生成されること。
6. **冪等性（MCP・CLI 双方）**: すでに同一の整音設定（または未設定状態での `clear: true`）を再実行したとき、`changed: false` が返り、Undo 履歴を増やさず、Redo 履歴を維持し、`.sht` ファイルのバイト列が 1 バイトも変わらないこと。
7. `clear: true` で解除できること、および `undo_project` / `redo_project` で往復できることを確認する。

### シナリオ 5: 全 8 ツールの厳密日本語入力検証と非破壊拒否（MCP & CLI）

1. 全 8 ツールで未知パラメータ名・型違い（`mcp_strict_validation_scenarios` の全 127 ツール網羅スウィープ含む）が拒否され、メモリ状態・Undo 履歴・`.sht` バイト列が変化しないことを確認する。
2. 次の意味的な不正入力が **英語原文（`"SyncFailure"`, `"Invalid timeline specification"`, `"parameter '"`, `"Custom LUT"`, `"Voice cleanup"`, `"is locked"`, `"TrackNotFound"`, `"ClipNotFound"` 等）を漏らさない日本語 `InvalidRequest`** で拒否され、メモリ・Undo 履歴・`.sht` が 1 バイトも変わらないことを確認する（CLI 経路の非ゼロ終了＋日本語エラー＋`.sht` 不変も含む）。
   - `create_compound_clip`: 空 `selections`、空白の `track_id`/`clip_id`、未存在トラック／クリップ（候補 ID 付き）、字幕トラック選択、既存複合クリップの 2 階層入れ子試行、重複 `compound_id`、他クリップ重複によるホストトラック確保不能
   - `place_compound_clip_reference`: 未存在 `compound_id`（候補 ID 付き）、未存在／非映像 `target_track_id`、既存クリップとの時間重複、重複 `clip_id`、`u32::MAX` 超過 `start_ms`
   - `update_compound_nested_clip`: 未存在 `compound_id`/`track_id`/`clip_id`（候補 ID 付き）、更新項目なし、`compound://` の `source_path`、`duration_ms: 0`、`u32::MAX` 超過 `start_ms`/`duration_ms`/`source_in_ms`、非有限・範囲外の `volume_db`/`audio_gain_db`/`transform`/`adjustment`、不正 `fit_mode`、未知キー
   - `manage_compound_clip`: 不正 `action`、`inspect_usages` への `track_id`/`clip_id`/`new_name` 混在、`decompose` への `compound_id`/`new_name` 混在、`unlink` への `compound_id` 混在、必須 ID 欠落、未存在 ID（候補 ID 付き）、非複合クリップへの `unlink`/`decompose`
   - `set_layer_mask_options`: 未存在 `layer_id`（候補 ID 付き）、ロック中レイヤー、`mask_disabled` と `mask_inverted` の両方未指定
   - `upsert_custom_lut`: 空 `lut_id`/空白 `title`/空 `cube_text`、壊れた `.cube` 構文、`apply_to_clip_id` なしで `intensity`/`bypassed` を指定、未存在／非映像 `apply_to_clip_id`（候補 ID 付き）、非有限・範囲外 `intensity`
   - `delete_custom_lut`: 空白・未存在 `lut_id`（候補 ID 付き）
   - `set_track_voice_cleanup`: 空白／未存在 `track_id`（候補 ID 付き）、字幕トラック指定、`clear: true` と他パラメータの同時指定、更新項目なし、不正 `preset_id`、範囲外／非有限の `voice_isolation_pct` / `rumble_cut_hz`（`1..=19`, `221..`, `u32::MAX` 超過）/ `de_esser_reduction_db` / `de_esser_freq_hz`（`u32::MAX` 超過）/ `clarity_boost_db`、不正 `hum_removal_mode`

### シナリオ 6: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 127 ツール一覧・見出し、`README.md` の全 127 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts` がすべて一致して通ること。
- ツール件数 `127` をアサートする既存 7 ファイル（`audio_dsp_mcp_70_scenarios.rs`, `mcp_asset_library_362_scenarios.rs`, `mcp_blend_keyframes_310_scenarios.rs`, `mcp_mograph_r2_scenarios.rs`, `mcp_scene3d_71_scenarios.rs`, `mcp_scene_presets_370_scenarios.rs`, `mcp_strict_validation_scenarios.rs`）＋新規 1 ファイル（`mcp_nested_lut_mask_scenarios.rs`）＋ `mcp_compositing_r5_scenarios.rs` の**全 9 スイート**がすべて通過すること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（対象フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- `crates/shitateya-core/src/app/mod.rs`・`timeline/`・`render/`・`project/`・`asset_library/`・`packaging/`・`src/features/` を変更せず、進行中の他 PR と衝突しないこと。
