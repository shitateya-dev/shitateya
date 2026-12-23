# 利用者シナリオ: 一括編集計画と 3D スタジオ照明リグの境界・数値/文字列安全・非退行 QA（Issue #1200）

本書は Issue #1200 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`crates/shitateya-core/tests/batch_lighting_qa_1200_scenarios.rs`）および実装前後の独立レビューの正本とする。

> 既存の検証（`agent_batch_scenarios.rs`・`agent_bridge_engine_qa_901_scenarios.rs`・`scene3d_studio_lighting_456_scenarios.rs`・`scene3d_raster_dof_qa_957_scenarios.rs`・`scene3d_engine_qa_727_scenarios.rs`）で網羅済みの観点は再定義せず、今回の全行精査で特定した実不具合・境界欠陥と `origin/main` ベースライン出力の非退行に絞る。

---

## 登場人物と目的

- **複数工程をまとめて自動編集する AI エージェント**、および **3D スタジオ照明リグ・透明背景接地影を調整する 3D 演出担当者**。
- **目的**:
  1. 一括編集計画のエンベロープ・ステップ・引数検証およびコンパクトサマリー生成において、BOM（`U+FEFF`）・行/段落区切り（`U+2028`/`U+2029`）・制御文字・非 ASCII 空白・巨大整数による丸め境界すり抜け・`-0.0`・制御文字入りエラープレビューが混入しても、誤通過・1 行サマリー破壊・ログ注入・過剰拒否を起こさず決定的に処理できること。
  2. 3D スタジオ照明プリセット解釈・環境反射/拡散・リム＆補助光・接地影ビルダーとサンプリングにおいて、制御文字/非 ASCII 空白キー、`-0.0`（`to_bits()` 検証）、非有限値、ゼロ/極端/退化ベクトル、極端な縦横比・座標オーバーフロー・大量フットプリントが混入しても、パニック・非有限 RGB・負のゼロ・退化影生成を起こさず安全な既定値または `None` に収めること。
  3. 通常の一括編集計画（複数ステップ・`dry_run`・`compact` サマリー・原子ロールバック）および通常の 3D スタジオ照明全プリセット・合成出力が、`origin/main` 変更前ベースラインと完全一致し、実在 MCP ツールの正当な複数行テキスト入力を過剰拒否しないこと。

---

## シナリオ 1: 一括編集計画の文字列衛生・過剰拒否防止・エラーサニタイズ

1. **`BatchResponseMode::parse_key` の厳格化**:
   - 空・空白のみ・制御文字（`\0`, `\n`, `\r`, `\t`, `\x1b` 等）・`U+2028`/`U+2029`/`U+FEFF`・非 ASCII 空白（`U+00A0`, `U+3000` 等）を前後または途中に含む入力（例: `"\u{feff}full"`, `"compact\n"`, `"\u{3000}compact"`, `"full\u{2028}"`）は `None` を返し、`validate_batch_edit_envelope` も `InvalidRequest` で拒否すること。
   - 正当なキー（`"full"`, `"compact"`, `" FULL "`, `" Compact "` の前後 ASCII スペース）は従来どおり受理すること。
2. **エンベロープ・計画・ステップ識別子の制御文字/不可視文字拒否とプレビュー衛生**:
   - `validate_batch_edit_envelope` および `validate_batch_plan` において、`project_path`・`steps[i].tool`・`steps[i].label` に制御文字・`U+2028`・`U+2029`・`U+FEFF` が混入した場合、`InvalidRequest` で拒否すること。
   - `project_path` が `"\u{feff}"` や `"\u{00a0}"`・`"\u{3000}"` などの空白/BOM のみの場合、`InvalidRequest` で拒否すること。ステップ側 `project_path` が `"\u{feff}"` や制御文字を含む場合も、共通 `project_path` の継承で握り潰さず `InvalidRequest` で拒否すること。
   - `steps[i].tool` の前後に非 ASCII 空白（例: `"\u{3000}inspect_project"`）がある場合も拒否すること。
   - 不明キー・不正 `response_mode`・不明ツール名に制御文字や長大文字列（例: 200 文字超）が含まれても、返されるエラーメッセージに生制御文字が出ず、エスケープ（`\u{...}`）かつ長さ上限内で安全に返ること。
   - `step.label` が空白/`U+FEFF` のみ（制御文字・`U+2028`/`U+2029` を含まない）場合は従来どおり `None` に正規化すること。
   - `validate_batch_plan` の `steps` において、同一の `tool` を複数回並べる正常な計画や `label: None` / 同名ラベルのステップは既存仕様どおり受理すること（`BatchStepSpec` には独立した `id`/`depends_on` フィールドは存在しないため、公開契約を変えず過剰拒否しない）。
3. **スキーマ駆動の文字列引数・文字列配列検証と正当な複数行入力の非過剰拒否**:
   - パス・ID・名前・色・列挙値等の単一行フィールド（例: `project_path`, `output_path`, `name`, `layer_id`, `track_id`）では、空・空白のみ・`U+FEFF` のみ・非 ASCII 空白のみ・全制御文字・`U+2028`/`U+2029`/`U+FEFF` 混入を `InvalidRequest` で拒否すること。
   - `items.type == "string"` の配列要素（例: `add_media_assets.paths`, `append_media_clips.asset_ids`, `tags` 等）でも、空・空白のみ・`U+FEFF` のみ・全制御文字・`U+2028`/`U+2029`/`U+FEFF` 混入要素をインデックス付き（例: `paths[1]`）で拒否すること。
   - **過剰拒否禁止**: 実在 MCP カタログで複数行・タブが正当に入りうる本文系 13 フィールド（`cube_text`, `description`, `new_description`, `note`, `prompt`, `quality_notes`, `raw_json`, `reason`, `script`, `srt`, `style_summary`, `text`, `xdts_text`）では、`\n`・`\r`・`\t` を含む正当値（例: 複数行テキストレイヤー、SRT 字幕、Python スクリプト、`.cube` LUT）が `validate_batch_plan` を通過すること。一方、同じフィールドでも `\0`・`\x1b`・`U+2028`・`U+2029`・`U+FEFF` の混入、および空/空白/BOM のみは拒否すること。
   - 任意フィールドの明示的 `null`（例: `outline_color_hex: null`、`fill_hex: null`、`stroke_hex: null` のクリア指定）は既存ツール仕様どおり通過すること。
4. **`summarize_step_result` の 1 行コンパクト不変条件**:
   - `label`・`tool`・`output_path`・`id` に改行・タブ・制御文字・`U+2028`・`U+2029`・`U+FEFF` が混入しても、生成された `CompactStepSummary` の `summary` / `label` / `tool` に生の制御文字・改行・`U+2028`/`U+2029`/`U+FEFF` が含まれず、`summary` は 160 文字以下に収まること。
   - `label` が `"\u{feff}"` や空白のみの場合は `None` となること。

---

## シナリオ 2: 一括編集計画の数値境界・巨大整数・`-0.0` 正規化・決定性・ベースライン一致

1. **巨大整数の `minimum` / `maximum` 厳密比較**:
   - `type: "integer"` のスキーマで `f64` 丸めが起きる領域（例: `maximum: 9007199254740992.0` = `2^53` に対し値 `9007199254740993` = `2^53 + 1`、`u64::MAX`）を与えたとき、丸め誤差で上限をすり抜けず `InvalidRequest` で拒否すること。
   - 境界ちょうど（`9007199254740992`）は通過すること。
   - 非有限な `minimum` / `maximum` や逆転レンジ（`min > max`）を含む合成スキーマでもパニックせず安全に検証エラーを返すこと。
2. **`-0.0` の正零正規化（`resolved_args`）**:
   - ステップ引数（およびネストされたオブジェクト・配列内）に `-0.0` が渡された場合、検証後の `ValidatedBatchStep.arguments` では `+0.0`（`f64::to_bits() == 0.0_f64.to_bits()`）に正規化されること。
   - 必須引数に `NaN` 由来（`serde_json` で `Null` 化された値）が渡された場合は確実に拒否されること。
   - 任意数値引数に `json!(f64::NAN)` のような `Null` 値が入るケースは、既存ツールのクリア仕様（`outline_color_hex: null` 等）と干渉しない範囲で従来契約を維持すること（必須でない `number` フィールドに `null` を渡すことは既存仕様との整合を確認し、ドキュメント化する）。
3. **順序決定性と `origin/main` ベースライン一致**:
   - 同じ入力プランを複数回検証・フォーマット・原子実行した出力が常に完全一致すること。
   - 通常の一括編集計画（`create_project` → `add_media_assets` → `add_text_layer` → `export_video` の複数ステップ検証、`compact` サマリー生成、原子実行成功・失敗ロールバック）の出力ハッシュが、実装前 `origin/main` のベースラインハッシュと完全一致すること。

---

## シナリオ 3: 3D スタジオ照明プリセット解釈・環境反射/拡散・リム＆補助光の数値安全性

1. **`StudioEnvPreset::from_str_key` の衛生**:
   - 空・空白のみ・未知キー・制御文字（`\0`, `\n`, `\r`, `\t`, `\x1b` 等）・`U+2028`/`U+2029`/`U+FEFF`・非 ASCII 空白（`U+00A0`, `U+3000` 等）を含む入力は `None` を返すこと。
   - 正当なキー（`"none"`, `"off"`, `"studio_softbox"`, `"softbox"`, `"warm_sunset"`, `"sunset"`, `"cyber_neon"`, `"neon"`, `"natural_daylight"`, `"daylight"`、大文字小文字混合、前後 ASCII スペース `' '` のみ）は既存どおり解釈されること。
2. **放射輝度・拡散・リム光の非負・有限・`-0.0` ゼロ保証（`to_bits()` 検証）**:
   - 全 5 プリセット（`None`, `StudioSoftbox`, `WarmSunset`, `CyberNeon`, `NaturalDaylight`）に対し、`dir`/`normal` に `Vec3::ZERO`・`-0.0` 成分・サブノーマル（`1e-42`）・極大（`f32::MAX`, `-f32::MAX`）・`NaN`・`±Inf`、`roughness` / `n_dot_v` / `rim_intensity` に `-0.0`・負値・`f32::MAX`・`NaN`・`±Inf` を入力しても、パニックゼロ・全成分有限・全成分 `>= 0.0`・かつ `-0.0` ビット（`(-0.0_f32).to_bits()`）が出現しないこと。
   - `StudioEnvPreset::None` における `sample_studio_environment` / `sample_studio_environment_irradiance` は常に厳密に `+0.0`（`0.0_f32.to_bits()`）の `Vec3::ZERO` を返すこと。
   - `evaluate_studio_rim_and_fill` に `rim_intensity = -0.0` / `NaN` / `±Inf` / 負値、または非有限 `normal` を渡した場合は常に厳密に `+0.0` の `Vec3::ZERO` を返すこと。
   - 通常入力における `sample_studio_environment`・`sample_studio_environment_irradiance`・`evaluate_studio_rim_and_fill` のビット出力が、`origin/main` 変更前ベースラインハッシュと完全一致すること。

---

## シナリオ 4: 接地影（`PreparedGroundShadow`）の退化カメラ・極端座標・`-0.0` 防御とベースライン一致

1. **`PreparedGroundShadow::build` の境界・退化防御**:
   - 退化カメラ（`position == target`、`up` が視線と平行な `cam_right`/`cam_up`/`cam_forward` ゼロ/極小ベクトル）では `None` を返すこと。
   - 極端なアスペクト比（`width = u32::MAX, height = 1` / `width = 1, height = u32::MAX`）で `half_w`/`half_h` が非有限・ゼロ以下に崩れる場合は `None` を返すこと。
   - `camera.position.y = f32::MAX` かつ `ground_y = -f32::MAX` のように `position.y - ground_y` が `f32::INFINITY` にオーバーフローする極端座標でもパニックせず安全に `None` を返すこと。
   - `fp.min` / `fp.max` に `-0.0` 成分や極大値（`±f32::MAX`）が混入した場合でも、パニックせず、投影座標が非有限になる場合は安全に全体バウンズまたはスキップへ倒れること。
   - 有効な影キャスターが大量（例: 5,000 件超）でもパニックや無制限メモリ予約暴走を起こさず有限時間で安全に構築・サンプリングできること。
2. **`sample_shadow_alpha` と `composite_under_transparent_rgba` の出力不変条件**:
   - `px_center`/`py_center` に `-0.0`・`NaN`・`±Inf`・極大値を与えたとき、`sample_shadow_alpha` が常に有限・`[0.0, 0.92]`・`-0.0` ビット非出現を保証すること。
   - 通常のスタジオシーン（全プリセット × 透明背景接地影あり・なし）のレンダリング／サンプリング出力ハッシュが、`origin/main` 変更前ベースラインハッシュと完全一致すること。
