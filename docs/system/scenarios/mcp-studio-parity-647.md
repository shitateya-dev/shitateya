# CLI / MCP からの複合クリップ・写真マスク切替・独自 3D LUT・声の整音操作シナリオ（Issue #647）

## 目的と利用者

- **利用者**: 映像・写真制作の自動化や下準備を担う外部 AI エージェント（`shitateya mcp` / `shitateya cli apply`）および、その `.sht` 作品ファイルを受け取って仕上げる人間の編集者
- **背景と困りごと**:
  - Shitateya の Rust エンジン（`ShitateyaApp`）と GUI はすでに **複合クリップ／入れ子シーケンス（#477）**・**Photo レイヤーマスクの有効／無効と反転（#627）**・**カスタム `.cube` 3D/1D LUT**・**Fairlight Voice Cleanup（声の整音）** を備えているが、ヘッドレス CLI / MCP の操作口からはこれらを設定・確認・変更できない。
  - 自動編集から人の仕上げへ一気通貫で引き継げず、手作業での作り直しや受け渡し時の確認漏れが発生している。
- **達成したい状態**:
  - 同じ `.sht` プロジェクトに対し、CLI / MCP から GUI と同一スキーマで 4 機能を安全に操作・確認でき、保存再読込後も欠落しない。
  - 確認用静止画（`render_timeline_frame` / `export_image`）・書き出し動画（`export_video`）・書き出し音声（`export_audio_wav`）の各経路で、同一の Rust 評価・描画・音声処理による定量的に検証された変化と一致が確認できる。
  - 誤った入力・ロック中レイヤー・存在しない対象ではメモリ状態・Undo/Redo 履歴・保存済み `.sht` を一切変えずに分かりやすい日本語（必要に応じ候補 ID 付き）で理由を返して拒否する。
  - すでに同一状態となる再実行（冪等な呼び出し）では、**事前に `undo_project` を 1 回実行し `can_redo: true` の状態**でも、空の Undo 履歴を積まず、`can_redo: true` を維持し、`.sht` ファイルのバイト列も 1 バイトも変化させない。

## 対象ツール（新規 8 ツール、総数 119 → 127）

| ツール名 | 役割 |
| :--- | :--- |
| `create_compound_clip` | 選択した親タイムライン上のクリップ群（`selections`）を 1 階層の複合クリップ定義とプロキシクリップへまとめる |
| `place_compound_clip_reference` | 既存複合クリップ定義の共有参照インスタンスを別映像トラック・別時刻へ追加配置する（`usage_label` / `episode_label` 指定可） |
| `update_compound_nested_clip` | 複合クリップ内部の個別リーフクリップを部分更新し、すべての共有参照インスタンス（および未トリムのプロキシ尺）へ反映させる |
| `manage_compound_clip` | `action` により `inspect_usages`（使用箇所と影響範囲の読み取り専用確認）・`unlink`（単一インスタンスの独立化、`usage_count == 1` のときは同一定義をその場改名）・`decompose`（元のフラットなクリップへの展開）を実行する |
| `set_layer_mask_options` | Photo レイヤーのマスク有効／無効（`mask_disabled`）および反転（`mask_inverted`）を部分更新する（ロック判定を冪等判定より先に行い拒否・非ロック同一値は冪等無操作） |
| `upsert_custom_lut` | Adobe / Iridas `.cube` 形式のカスタム 3D/1D LUT を登録・更新し、任意で指定親映像クリップの `clip_advanced_color.lut` へ同時適用する（内蔵 LUT ID との衝突は拒否。`.cube` 内 `TITLE` が優先され、空なら `title` 引数、それも空なら `lut_id` を採用） |
| `delete_custom_lut` | 登録済みカスタム LUT を削除し、参照している全親クリップの `selected_lut_id` を `None` へ解除する（`spec.lut` 構造は保持。未存在 ID は候補付き拒否、複合クリップ内部クリップから参照中の場合はコア改修なしでの参照残存を防ぐため参照元 ID を列挙して削除拒否） |
| `set_track_voice_cleanup` | 音声・映像トラックまたは `"master"` バスに Fairlight Voice Cleanup（プリセット初期値＋個別パラメータ上書き／解除）を設定する（字幕トラック拒否・`is_default()` 相当での自動キー除去・冪等無操作） |

## 利用者シナリオ

### シナリオ 1: 複合クリップの作成・共有配置・編集伝播（映像＋音声）・使用箇所確認・独立化・展開（#477）

1. 制作アシスタントが色・配置が異なる映像クリップ（および**必須の音声クリップ** 1 本）を配置した `.sht` を用意し、基準状態のプレビュー PNG と書き出し WAV を出力する。
2. `create_compound_clip`（MCP）で映像＋音声クリップを 1 階層の複合クリップ（`compound_id` 明示指定）へまとめ、続けて `place_compound_clip_reference`（MCP）で同じ `compound_id` の 2 つ目の共有参照を別時刻（例: `start_ms: 2500`）へ、`usage_label: "回想"` / `episode_label: "第2話"` 付きで配置する。
3. `manage_compound_clip`（`action: "inspect_usages"`）を呼び出し、`is_shared: true`、`usage_count: 2`、配置済みトラック／クリップ ID／時刻／`usage_label: "回想"` / `episode_label: "第2話"` が返ること、および `.sht` ファイルのバイト列・`can_undo`・`can_redo` が一切変化しないことを確認する。
4. `update_compound_nested_clip`（CLI `shitateya cli apply` または MCP）で複合クリップ内部の映像クリップの `adjustment`（色調）および音声クリップの `muted: true`（または `volume_db: -24.0`）を部分更新する。
   - **伝播確認（映像）**: 1 つ目の参照時刻と 2 つ目の参照時刻の**両方**で、`render_timeline_frame`（プレビュー PNG）と `export_video`（MP4 デコードフレーム）の双方に変更が反映され、基準フレームとの明確な画素差分および PNG ↔ MP4 の一致（PSNR >= 26dB 相当）が確認できること。
   - **伝播確認（音声）**: `export_audio_wav`（および `export_video` 音声）で、1 つ目・2 つ目の両参照区間の音声レベルが減衰／消音されていること。
   - **部分更新の不変性**: 内部クリップの `adjustment` のみ更新した際に、未指定の `name` / `source_path` / `start_ms` / `duration_ms` / `source_in_ms` / `transform` / `muted` / `volume_db` / `audio_gain_db` / `fit_mode` / `scene_settings` がすべて維持されること。
   - **未トリムプロキシ尺同期**: 内部クリップの `duration_ms` を変更した際、未トリムの親プロキシクリップの `duration_ms` が追従更新されること。
5. `manage_compound_clip`（`action: "unlink"`）で 2 つ目の参照インスタンスだけを独立化する。
   - 独立化後の 2 つ目インスタンスの `compound_id` が元の `compound_id` と**異なる新しい ID** になっていること。
   - 元の `compound_id` と新 `compound_id` の両方に対する `inspect_usages` が `is_shared: false`, `usage_count: 1` を返すこと。
   - 元の `compound_id` を再編集すると、1 つ目の参照だけ変化し、独立化した 2 つ目の参照は直前の見た目を維持すること。
   - なお、`usage_count == 1` のインスタンスに `unlink`（`new_name` 指定）を実行した場合は複製せず同一定義をその場で改名すること。
6. `manage_compound_clip`（`action: "decompose"`）でプロキシクリップを元のフラットなクリップへ展開し、`restored_selections` と展開後タイムライン上の実クリップを確認する。
7. 各操作が `undo_project` / `redo_project` で正しく戻り・やり直せること、および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で複合クリップ定義・共有状態・独立状態・展開結果がすべて維持されることを確認する。

### シナリオ 2: Photo レイヤーマスクの有効／無効と反転（#627）

1. 制作アシスタントが背景レイヤー（例: 青単色 `#0044ff`）と前景レイヤー（例: 赤単色 `#ff2222`）＋**左半分のみを隠すマスクブラシストローク**（または左半分遮蔽のマスク）を持つ Photo プロジェクト `.sht` を用意し、基準状態のプレビュー・書き出し画像（PNG / JPEG）を出力する。
   - 基準状態では、マスクで隠された領域（左半分）が背景の青系、マスクで表示された領域（右半分）が前景の赤系であることを領域別平均 RGB で確認する。
2. `set_layer_mask_options`（MCP）で `mask_disabled: true`（`mask_inverted` 省略）を設定すると、マスクが無効化され**左半分・右半分の両方が前景の赤系**になり、省略した `mask_inverted` が `false` のまま維持されること。
   - `ShitateyaApp::render_project_preview` 相当の確認画像、書き出し PNG（`export_image` format `"png"`）、書き出し JPEG（format `"jpeg"`）の**3 経路すべて**で領域別期待色と一致すること。
3. `set_layer_mask_options`（CLI `shitateya cli apply`）で `mask_disabled: false, mask_inverted: true` を設定すると、マスクが反転し**左半分が前景の赤系、右半分が背景の青系**に入れ替わること（プレビュー・PNG・JPEG の**3 経路すべて**で確認）。
4. 続けて `mask_disabled` を省略して `mask_inverted: false` のみを送り、`mask_disabled: false`（または事前 `true` 時に `true` が維持されること）を確認する。
5. **マスクなしレイヤー確認**: ブラシストローク／マスク効果を持たないレイヤーに対して `set_layer_mask_options` を呼んでもエラーにならず、フラグが `.sht` に保存され、画素は変化しないこと。
6. **冪等性（MCP・CLI 双方）**: 事前に 1 回 `undo_project` して `can_redo: true` の非空 Redo スタックを作った状態で、すでに同一の `mask_disabled` / `mask_inverted` を再実行したとき、`changed: false` が返り、`can_redo: true` が維持され、`.sht` ファイルのバイト列が 1 バイトも変わらないこと。
7. **ロック中レイヤー保護**: `set_layer_locked` で対象レイヤーをロックした後の `set_layer_mask_options` は、**値を変える指定・同一値の再指定のどちらでも**（ロック判定を冪等判定より先に行う）日本語の `InvalidRequest` で拒否され、状態・Undo/Redo 履歴・`.sht` が一切変化しないこと。
8. **永続化・履歴**: 新規 `ShitateyaApp` インスタンスでの `.sht` 再読込で `mask_disabled` / `mask_inverted` が維持され、`undo_project` / `redo_project` で往復できること。

### シナリオ 3: カスタム `.cube` 3D/1D LUT の登録・適用・削除

1. 制作アシスタントが映像クリップを 2 つ以上（`clip_a`, `clip_b`）配置した `.sht` を用意し、基準時刻の `render_timeline_frame`（PNG）と `export_video`（MP4 デコードフレーム）を取得する。
2. `upsert_custom_lut`（MCP）で有効な **`.cube` 3D LUT**（`LUT_3D_SIZE 2` で赤／青チャネルを大きく入れ替える変換表）を登録しつつ、`apply_to_clip_id: "clip_a"`（＋ `intensity: 1.0`）で映像クリップへ適用する。さらに別呼び出しで `clip_b` にも同じ LUT を適用する（複数クリップ参照）。
   - **色変化と一致確認**: `render_timeline_frame`（PNG）と `export_video`（MP4 デコードフレーム）の双方で、基準フレームに対して明確な赤／青チャネル反転（大きな MAE 差）が発生し、かつ PNG ↔ MP4 の画素が符号化誤差内で一致（PSNR >= 26dB 相当）すること。
   - **intensity / bypassed 確認**: `intensity: 0.5` では基準と `intensity: 1.0` の中間値へブレンドされ、`bypassed: true` では基準フレームと画素一致すること。
   - **1D LUT 確認**: `LUT_1D_SIZE` 形式のカスタム `.cube` も登録・適用でき、明確な画素変化を起こすこと。
   - **`TITLE` 優先順契約**: `parse_cube_lut` の仕様どおり `.cube` 内 `TITLE` 行がある場合はそれを採用し、無い場合のみ `title` 引数（さらに省略・未設定時は `lut_id`）を採用する。
   - **同時指定の原子性と Undo 段数**: `apply_to_clip_id` 同時指定時は変更前に LUT と対象親映像クリップの両方を全検証し、片方でも不正なら LUT 登録もクリップ変更も Undo 履歴も `.sht` も一切変えずに拒否する。両方有効時の Undo 段数は「両方変更: 2 段／LUT のみ変更: 1 段／クリップ適用のみ変更: 1 段／両方同一: 0 段」。
3. **冪等性**: 事前に `undo_project` して `can_redo: true` の状態を作り、同一の `lut_id` / `title` / `cube_text`（および指定時のみ同一のクリップ LUT 設定）を再実行したとき、`changed: false` が返り、`can_redo: true` が維持され、`.sht` ファイルのバイト列が 1 バイトも変わらないこと。
4. `upsert_custom_lut`（CLI `shitateya cli apply`）で同じ `lut_id` の `.cube` 内容を差し替えて更新できること、および新規 `ShitateyaApp` での `.sht` 再読込後に `custom_luts` と `clip_advanced_color.lut` が保持されることを確認する。
5. `delete_custom_lut`（MCP または CLI）で削除すると、`custom_luts` から除かれると同時に**参照していた複数親クリップ（`clip_a`, `clip_b`）すべての `selected_lut_id` が `None`** へ解除され、再描画した PNG と MP4 フレームが基準の色味へ戻ること。`undo_project` / `redo_project` で復元・再削除できること。
   - **複合クリップ内参照保護**: 複合クリップ内部クリップの `clip_advanced_color.lut.selected_lut_id` から参照されている LUT の削除は、コア側の走査漏れによる参照残存を防ぐためヘッドレス層で参照元の複合クリップ ID / クリップ ID を添えた日本語 `InvalidRequest` として非破壊に拒否すること。
   - **内蔵 LUT 衝突保護**: 組み込みスタジオ LUT と同名の `lut_id` での登録・削除は、暗黙の上書き／削除後フォールバックを防ぐため日本語 `InvalidRequest` で拒否すること。

### シナリオ 4: Fairlight Voice Cleanup（声の整音）の設定・プリセット・解除

1. 制作アシスタントが**低域 60Hz・中域 2.8kHz・高域 6.8kHz の正弦波成分を含む実 WAV ファイル**を音声トラックに配置した `.sht` を用意し、基準の `export_audio_wav` を出力する。
2. `set_track_voice_cleanup`（MCP）で音声トラックにプリセット（例: `"room_hum_50hz"`）を指定しつつ、個別項目（例: `rumble_cut_hz: 120`）を**同時指定**し、プリセット値が初期値となった上で明示項目のみ上書きされることを確認する。
3. **帯域別 DSP 定量確認**（`ShitateyaApp::export_audio_wav` の FFT/DFT 各帯域振幅比較）:
   - `rumble_cut_hz: 120`: 60Hz 成分が基準より明確に減衰（`-3dB` 以上）すること（`rumble_cut_hz: 0` では HPF 無効）。
   - `hum_removal_mode: "60hz_west_jp"`: 60Hz ノッチで基準・`off` より明確に減衰すること。
   - `de_esser_reduction_db: 8.0`（`de_esser_freq_hz: 6800`）: 6.8kHz 成分が基準より明確に減衰すること。
   - `clarity_boost_db: 4.0`: 2.8kHz 付近の成分が基準より明確に増幅すること。
   - `bypassed: true`: 書き出し WAV が基準 WAV と一致（最大振幅差 <= `1e-5`）すること。
   - `"master"` バス単体設定: トラック個別設定なしでも `"master"` に整音を設定すれば書き出し WAV に明確な帯域変化が生じること。
4. `set_track_voice_cleanup`（CLI `shitateya cli apply`）で個別項目のみ部分更新し、未指定項目が維持されること、および新規 `ShitateyaApp` インスタンスでの `.sht` 再読込後も `track_voice_cleanup` が完全に保持されること、`export_video`（MP4 書き出し）で音声付き有効 MP4 が正常生成されることを確認する。
5. **冪等性と既定値自動除去（MCP・CLI 双方）**:
   - 事前に `undo_project` して `can_redo: true` の状態を作り、すでに同一の整音設定（または未設定状態での `clear: true`、あるいは全項目が既定値 `is_default()` 相当の指定）を再実行したとき、`changed: false` が返り、`can_redo: true` が維持され、`.sht` ファイルのバイト列が 1 バイトも変わらないこと。
   - 設定済みのトラックへ全項目既定値（`enabled: false`, `preset_id: "custom"`, 全数値 0 / `de_esser_freq_hz: 6800`, `hum_removal_mode: "off"`, `bypassed: false`）を指定したときは `track_voice_cleanup` のキーが自動除去されること。
6. `clear: true` で解除できること、および `undo_project` / `redo_project` で往復できることを確認する。

### シナリオ 5: 全 8 ツールの厳密日本語入力検証と非破壊拒否（MCP & CLI）

1. 全 8 ツールで未知パラメータ名・型違い（`mcp_strict_validation_scenarios` の全 127 ツール網羅スウィープ含む）が拒否され、メモリ状態・Undo 履歴・`.sht` バイト列が変化しないことを確認する。
2. 次の意味的な不正入力が **英語原文（`"SyncFailure"`, `"Invalid timeline specification"`, `"parameter '"`, `"Custom LUT"`, `"Voice cleanup"`, `"is locked"`, `"TrackNotFound"`, `"ClipNotFound"`, `"(1-level nesting only)"`, `"Compound clip"`, `"Nested clip"`, `"Proxy clip"`, `"not a compound clip"`, `"is not a subtitle track"`, `"already exists"`, `"must not be empty"`, `"voice_cleanup."`, `"must be finite"`, `"must be within"`, `"Layer '"`, `"Track not found"`, `"Clip not found"` 等）を漏らさない日本語 `InvalidRequest`** で拒否され、メモリ・Undo/Redo 履歴・`.sht` が 1 バイトも変わらないことを確認する（4 機能すべてで少なくとも 1 件ずつ、CLI `shitateya cli apply` の非ゼロ終了＋日本語エラー＋`.sht` 不変も含む）。
   - `create_compound_clip`: 空 `selections`、空白の `track_id`/`clip_id`、未存在トラック／クリップ（候補 ID 付き）、字幕トラック選択、既存複合クリップの 2 階層入れ子試行、重複 `compound_id`（既存複合 ID 衝突・既存**親クリップ ID 衝突**・`compound://` 始まり）、他クリップ重複によるホストトラック確保不能
   - `place_compound_clip_reference`: 未存在 `compound_id`（候補 ID 付き）、未存在／非映像 `target_track_id`（音声のみ複合クリップ含む）、既存クリップとの時間重複、重複 `clip_id`、`u32::MAX` 超過 `start_ms`
   - `update_compound_nested_clip`: 未存在 `compound_id`/`track_id`/`clip_id`（候補 ID 付き）、更新項目なし、`compound://` の `source_path`、`duration_ms: 0`、`u32::MAX` 超過 `start_ms`/`duration_ms`/`source_in_ms`、非有限・範囲外の `volume_db`/`audio_gain_db`/`transform`/`adjustment`、不正 `fit_mode`、未知キー
   - `manage_compound_clip`: 不正 `action`、`inspect_usages` への `track_id`/`clip_id`/`new_name` 混在、`decompose` への `compound_id`/`new_name` 混在、`unlink` への `compound_id` 混在、必須 ID 欠落、未存在 ID（候補 ID 付き）、非複合クリップへの `unlink`/`decompose`
   - `set_layer_mask_options`: 未存在 `layer_id`（候補 ID 付き）、ロック中レイヤー（**値変更あり・同一値再指定とも拒否**）、`mask_disabled` と `mask_inverted` の両方未指定
   - `upsert_custom_lut`: 空 `lut_id`/空白 `title`/空 `cube_text`、壊れた `.cube` 構文（`NaN`/`Inf`/`DOMAIN_MIN >= DOMAIN_MAX`/行数不一致）、内蔵 LUT 同名 ID 衝突、`apply_to_clip_id` なしで `intensity`/`bypassed` を指定、未存在／非映像／**複合クリップ内部クリップ** の `apply_to_clip_id`（候補 ID 付き）、非有限・範囲外 `intensity`
   - `delete_custom_lut`: 空白・未存在 `lut_id`（候補 ID 付き）、内蔵 LUT ID 指定、複合クリップ内部クリップから参照中の LUT 削除
   - `set_track_voice_cleanup`: 空白／未存在 `track_id`（候補 ID 付き）、字幕トラック指定、`clear: true` と他パラメータの同時指定、更新項目なし、不正 `preset_id`、範囲外／非有限の `voice_isolation_pct` / `rumble_cut_hz`（`1..=19`, `221..`, `u32::MAX` 超過）/ `de_esser_reduction_db` / `de_esser_freq_hz`（`1..=3999`, `10001..`, `u32::MAX` 超過）/ `clarity_boost_db`、不正 `hum_removal_mode`

### シナリオ 6: ドキュメント・件数・ディスパッチ完全同期

- `default_mcp_tools()`、`src-tauri/src/headless/` のディスパッチ、`docs/agent-guide.md` の全 127 ツール一覧・見出し、`README.md` の全 127 ツール表記、`scripts/arch-check.py`、`src/scenarios/mcp-docs-sync.test.ts` がすべて一致して通ること。
- ツール件数 `127` をアサートする既存 7 ファイル（`audio_dsp_mcp_70_scenarios.rs`, `mcp_asset_library_362_scenarios.rs`, `mcp_blend_keyframes_310_scenarios.rs`, `mcp_mograph_r2_scenarios.rs`, `mcp_scene3d_71_scenarios.rs`, `mcp_scene_presets_370_scenarios.rs`, `mcp_strict_validation_scenarios.rs`）＋新規 1 ファイル（`mcp_nested_lut_mask_scenarios.rs`）＋ `mcp_compositing_r5_scenarios.rs` の**全 9 スイート**がすべて通過すること。

## 維持すべき不変条件

- 既存 `.sht` プロジェクト（対象フィールドなし）の読込・編集・書き出し・Undo/Redo に影響しないこと。
- `crates/shitateya-core/src/app/mod.rs`・`timeline/`・`render/`・`project/`・`asset_library/`・`packaging/`・`src/features/` を変更せず、進行中の他 PR と衝突しないこと。
