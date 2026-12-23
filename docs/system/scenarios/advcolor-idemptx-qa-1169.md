# 利用者シナリオ: 高度な色調補正と一括編集トランザクション保護の境界・数値/文字列安全・後方互換 QA（Issue #1169）

本書は Issue #1169 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`crates/shitateya-core/tests/advcolor_idemptx_qa_1169_scenarios.rs`）および実装前後の独立レビューの正本とする。

> 既存の検証（`color_science_engine_qa_784_scenarios.rs`・`dsp_color_domain_qa_1050_scenarios.rs`・`idempotent_auto_edit_481_scenarios.rs`・`idempotent_tx_side_table_hash_749_scenarios.rs`・`timeline_pro_engine_qa_841_scenarios.rs`）で網羅済みの観点は再定義せず、今回の全行精査で新たに特定した実不具合・境界欠陥と既存正常動作・後方互換の非退行に絞る。

---

## 登場人物と目的

- **動画の最終仕上げ（高度な色調補正）を行う制作者**、および **一括自動編集を安全に再送・取り消ししたい AI エージェント／制作者**。
- **目的**:
  1. 高度な色調補正仕様（フィルムルック・ノードグラフ・HSL クオリファイアー・選択色カーブ・パワーウィンドウ・カスタム `.cube` LUT）に、`-0.0`・`NaN`・`±Inf`・範囲外値・制御文字・`\u{2028}`/`\u{2029}`/`\u{feff}`・重複/不正ノード・不正レンジが混入しても、正規化・有効判定・検証・評価の間で矛盾やすり抜けを起こさず安全に扱えること。
  2. 一括編集トランザクション保護（冪等再送・競合停止・状態ハッシュ・一括取り消し・履歴管理）に、非有限値を含むクリップ／リクエスト・制御文字や不可視文字を含むキーや識別子・`u64::MAX` 級履歴番号・ハッシュ欠損の破損履歴が混入しても、ハッシュ/ダイジェスト衝突・整数溢れパニック・原子的ロールバック破綻・人手修正の無断上書きを起こさないこと。
  3. 通常の有効範囲における色調評価・ノードサマリ・状態ハッシュの後方互換（ビット一致）・冪等重複抑止・一括取り消し・serde ラウンドトリップを退行させないこと。

---

## シナリオ 1: 高度な色調補正の数値 `-0.0` 正規化・制御文字衛生・LUT 検証強化

1. **`-0.0` の正零 `+0.0` 正規化（`FilmLookSpec::normalized` / `SerialCustomGradeDelta::normalized` / `evaluate_effective_grade_with_node_graph`）**:
   - 各数値フィールドに `-0.0` を入力して `normalized()` や `evaluate_effective_grade_with_node_graph()` を通した結果がすべて `+0.0`（`to_bits() == 0.0_f64.to_bits()`）となること。
   - `base = -0.0` と `SerialCustomGradeDelta = -0.0` の合算結果（`-0.0 + -0.0`）も `+0.0` に正規化されること。
   - `FilmLookSpec::normalized()` では非有限値（`NaN`・`±Inf`）が既定値（`cinema_2383` の非有限 `split_tone` は `0.68`）にフォールバックし、有限値（例: `cinema_2383` で有限 `split_tone = 0.0`）は既存契約どおり保持されること。
2. **識別子・プリセット ID の制御文字／不可視文字除去と拒否（`FilmLookSpec::normalized` / `ClipLutSpec::is_active` / `CustomLutEntry::validate`）**:
   - `FilmLookSpec.preset_id` に前後または途中の制御文字・`\u{feff}`・`\u{2028}`・`\u{2029}` が混入した場合（例: `"\u{feff} silver_bw \u{2028}"` および `"sil\0ver_bw"`）、`normalized().preset_id` がともに `"silver_bw"` に正規化され `monochrome == true` となること。制御文字・空白・BOM のみ（例: `"\0\n\u{feff}"`）は `None` に正規化されること。
   - `ClipLutSpec.selected_lut_id` が空白・制御文字・`\u{feff}`・`\u{2028}`・`\u{2029}` のみの場合、`is_active()` が `false` を返すこと。
   - `CustomLutEntry::validate()` が、空・空白のみ・前後空白・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含む `id` および制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含む `title` を `Err` で拒否すること。正常な `id` / `title` / `.cube` 本文（改行・先頭 BOM を含む正当な `.cube` を含む）は `Ok(())` のまま維持されること。

---

## シナリオ 2: ノードグラフ既定判定・重複 `Primary` 整合・`ClipAdvancedColorSpec::validate` の網羅強化

1. **既定 4 ノード判定の厳密化（`ColorNodeGraphSpec::is_default_graph`）**:
   - `active_template_id == Some("standard_4node")` かつ `nodes.len() == 4` であっても、4 種別（`Primary`・`HslQualifier`・`PowerWindow`・`LutFilm`）が各 1 件ずつ揃っていない構成（例: `Primary` 4 個重複）は `is_default_graph() == false` となること。
   - `ColorNodeGraphSpec::default()` は引き続き `is_default_graph() == true` かつ `has_active_effect() == false` であること。
2. **重複 `Primary` ノード時の `summarize()` と `evaluate_effective_grade_with_node_graph()` の整合、および非有限ベース値保護**:
   - 未検証グラフに `Primary` ノードが 2 件あり先頭が有効・2 件目がバイパス済みの場合でも、`summarize().primary_bypassed == true` と整合して `evaluate_effective_grade_with_node_graph()` はベース色調（プライマリ分）を適用せず `0.0` とし、有効な `SerialCustom` 差分のみ加算すること。
   - `graph` が `None` または空ノード配列のときに `base` に `NaN`・`±Inf`・`-0.0` が混入しても、非有限値や `-0.0` を返さず有限な基準範囲（`exposure` は `[-5.0, 5.0]`、その他は `[-1.0, 1.0]`、非有限は `0.0`、`-0.0` は `+0.0`）へ収めること。
   - 有限な `base.exposure = 4.0` に対し、`graph == None` および `graph == Some(empty)` では `4.0` を維持し、既定 4 ノードグラフ適用時は既存契約どおり `3.0` にクランプされること。
3. **`ClipAdvancedColorSpec::validate()` の構造・範囲・制御文字検証（ヘッドレス契約との 1 対 1 整合）**:
   - 以下の不正仕様をすべて `Err` で拒否すること（既存の最大 8 ノード制限を含む）:
     - `node_graph`: `version == 0`、`nodes.len() > MAX_COLOR_PIPELINE_NODES`、空/前後空白/制御文字/`\u{2028}`/`\u{2029}`/`\u{feff}` を含むノード `id`、重複ノード `id`、非空 `nodes` での `Primary` 欠落、重複 `Primary` 種別、制御文字等を含む `label`/`role_hint`/`active_template_id`（`role_hint`/`active_template_id` は空/空白のみも拒否）、存在しないまたは空/制御文字等を含む `selected_node_id`、非有限または範囲外（`exposure` は `[-2.0, 2.0]`、他 4 項目は `[-1.0, 1.0]`）の `grade_delta`。
     - `film_look`: 空/空白のみ/制御文字等を含む `preset_id`、非有限または範囲外の各数値項目（`halation_strength`/`bloom_strength`/`grain_amount`/`vignette` は `[0.0, 1.0]`、`halation_threshold` は `[MIN_HALATION_THRESHOLD, MAX_HALATION_THRESHOLD]`、`halation_spread` は `[MIN_HALATION_SPREAD, MAX_HALATION_SPREAD]`、`halation_hue_shift` は `[MIN_HALATION_HUE_SHIFT, MAX_HALATION_HUE_SHIFT]`、`bloom_radius` は `[MIN_BLOOM_RADIUS, MAX_BLOOM_RADIUS]`、`warmth`/`split_tone` は `[-1.0, 1.0]`、`shadow_fade` は `[0.0, MAX_SHADOW_FADE]`）。
     - `hsl_qualifier`: 非有限または範囲外の各数値項目（`hue_center_deg` は `[0.0, 360.0]`、`hue_width_deg` は `[MIN_HSL_HUE_WIDTH_DEG, MAX_HSL_HUE_WIDTH_DEG]`、`hue_softness_deg` は `[MIN_HSL_HUE_SOFTNESS_DEG, MAX_HSL_HUE_SOFTNESS_DEG]`、`sat_min`/`sat_max`/`sat_softness`/`lum_min`/`lum_max`/`lum_softness` は `[0.0, 1.0]`、`grade.hue_shift_deg` は `[MIN_HSL_GRADE_HUE_SHIFT_DEG, MAX_HSL_GRADE_HUE_SHIFT_DEG]`、`grade.exposure` は `[MIN_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_EXPOSURE]`、`grade.saturation`/`grade.temperature` は `[-1.0, 1.0]`）、および `sat_min > sat_max`、`lum_min > lum_max`。
     - `color_curves`: 空/空白のみ/制御文字等を含む `preset_id`、非有限・`x` が `[0.0, 1.0]` 外・`y` が `[-1.0, 1.0]` 外の制御点。
     - `power_window`: 非有限または範囲外の各数値項目（`center_x`/`center_y` は `[0.0, 1.0]`、`radius_x`/`radius_y` は `[MIN_POWER_WINDOW_RADIUS, MAX_POWER_WINDOW_RADIUS]`、`rotation_deg` は `[-180.0, 180.0]`、`feather` は `[MIN_POWER_WINDOW_FEATHER, MAX_POWER_WINDOW_FEATHER]`、`grade.exposure` は `[-2.0, 2.0]`、`grade.contrast`/`grade.saturation`/`grade.temperature` は `[-1.0, 1.0]`）。
     - `lut`: 空/空白のみ/制御文字等を含む `selected_lut_id`、非有限または `[0.0, 1.0]` 外の `intensity`。
   - 境界上の正当な仕様（`ClipAdvancedColorSpec::default()`、各最小・最大境界値、既定 4 ノードグラフ、有効な 6 ステージ全部入り仕様）が `validate().is_ok()` かつ JSON serde ラウンドトリップで完全一致すること。
   - 既存の非検証系 API（`FilmLookSpec::normalized()`、`is_active()`、`has_active_effect()`）が非有限入力でもパニックせず安全に `false` / 既定値へ倒れる既存契約を退行させないこと。

---

## シナリオ 3: 一括編集トランザクションの非有限値ハッシュ/ダイジェスト衝突防止と制御文字衛生

1. **非有限値を含むクリップ・付帯テーブル・複合クリップ・リクエストのハッシュ/ダイジェスト衝突防止（`compute_clip_state_hash` / `compute_compound_state_hash` / `compute_request_digest`）**:
   - 正当な JSON と衝突しないタグ付き決定表現（例: `__unserializable__:...`）へ非有限時のみフォールバックする。
   - クリップ本体または付帯テーブル（例: `clip_advanced_color`）に `f64::NAN`・`f64::INFINITY` を含む状態でも、`clip.name` や `clip.duration_ms`、または `film_look.warmth` の変更前後で `compute_clip_state_hash` が必ず変化し、競合停止・取り消し保護が機能すること。
   - `compound_definitions` 内に非有限値を含む場合も、変更前後で `compute_compound_state_hash` が必ず変化すること。
   - **偽グリーン防止付きの非有限 `request_digest` 衝突検証**: `UpdateClipAdjustment` の `exposure: f64::NAN` を含む 1 回目のリクエストを古い `expected_target_hashes` 付きで実行して `Conflicted` 履歴（ステップ検証前）へ `request_digest` を記録させ、2 回目は同一 `idempotency_key` で別内容（例: `RenameClip` や別 `exposure`）を送信したとき、単なる `Err` ではなく **「同じ依頼識別子で異なる操作内容」のダイジェスト不一致固有エラー**で拒否されること。さらに 1 回目履歴の `status` を `Applied` に置いた場合でも 2 回目が `deduplicated == true` にならないことを確認すること。
   - 通常の有限値のみのクリップ・複合クリップ・リクエストについては、`compute_clip_state_hash` / `compute_compound_state_hash` / `request_digest` が従来とビット完全一致（後方互換、`label: ""` はダイジェスト上で `""` のまま保持）であること。
2. **制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含む識別子・名前・ラベル・キーの衛生（`execute_idempotent_transaction`）**:
   - 以下の入力検証は、重複抑止および `expected_target_hashes` 競合記録（履歴への `Conflicted` 追加）よりも**前**に実行すること:
     - `idempotency_key`、`expected_project_id`、`UpdateClipSceneSettings.expected_project_id`、`UpdateClipSceneSettings.scene_settings` 内の全文字列項目（`character_ids` 各要素・`location_id`・`costume_id`・`setting_version`・`costume_override`）、`expected_target_hashes` のキー、`target_clip_id`、`target_name_hint`、`RenameClip.new_name`、`RenameCompoundClip.compound_id`、`RenameCompoundClip.new_name`、`EnsureClipOnTrack.track_id`、`EnsureClipOnTrack.clip.id`、`EnsureClipOnTrack.clip.name`、`EnsureClipOnTrack.clip.source_path` のいずれかに制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` が含まれる場合、状態と履歴（`Conflicted` を含む）を変更せずに `Err` で拒否されること。
   - `RenameClip.new_name` / `RenameCompoundClip.new_name` / `RenameCompoundClip.compound_id` が空または空白のみ・BOM のみの場合も `Err` で拒否されること。
   - `idempotency_key` が `Some("")` または `Some("   ")`（制御文字を含まない）場合は既存契約どおり `idem_<request_digest>` へフォールバックすること。
   - `label` / `source_label` に制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` が混入した場合は除去・トリムされ、除去後に空なら記録時の表示ラベルのみ既定値（`"自動編集"` / `"CLI / MCP"`）へフォールバックすること（`compute_request_digest` 上の `label` は除去・トリム後の値をそのまま使用し、`""` を `"自動編集"` へ置換しない）。

---

## シナリオ 4: `tx_id` オーバーフロー原子的防御・ハッシュ欠損破損履歴の取り消し保護・非退行

1. **`tx_id` が `u64::MAX` に達した場合のオーバーフロー防止と原子性（`execute_idempotent_transaction`）**:
   - 履歴に `tx_id: "tx_18446744073709551615"` が存在するシーケンスに対して新規トランザクション（適用経路・競合記録経路の双方）を実行したとき、**状態変更前**に `next_tx_id(seq)?` を検査してパニックや `tx_0` へのラップアラウンドを起こさず `Err` を返し、シーケンス内のクリップ・複合クリップ・設定・履歴を一切変更しないこと。
2. **破損履歴（`target_ids` に対して `after_target_hashes` 欠損）の通常取り消し拒否（`undo_edit_transaction`）**:
   - `status == Applied` かつ `target_ids` が非空でありながら対応する `after_target_hashes` エントリが欠損している破損履歴に対し、`force == false` の `undo_edit_transaction()` は検証をスキップして人手編集を上書きせず `Err` で停止すること（ステータスは `Applied` のまま不変）。なお `after_target_hashes` 側の全エントリ照合も引き続き維持すること。
   - 明示的な `force == true` であればスナップショットから復旧し `Undone` へ遷移できること。
   - `before_snapshot == None` の破損 `Applied` 履歴では `force == true` でも `Err` で停止し、ステータスが `Applied` のまま維持されること。
3. **既存契約の非退行・serde ラウンドトリップ・決定性**:
   - 複数ステップ（`RenameClip`・`UpdateClipAdjustment`・`UpdateClipTransform`・`UpdateClipSceneSettings`・`RenameCompoundClip`・`EnsureClipOnTrack`）を含む正常トランザクションの適用→再送重複抑止→同一キー異内容拒否→`force == false` 取り消し→二重取り消し拒否が一貫して動作し、JSON serde ラウンドトリップ後も `TimelineSequence` の状態・`edit_transactions`・`clip_advanced_color` が完全一致すること。
   - 履歴上限 `MAX_EDIT_TRANSACTION_RECORDS` 超過時の切り詰め後も決定的順序（FIFO 破棄）と単調増加 `tx_id` が保たれ、最新トランザクションを通常取り消しできること。
