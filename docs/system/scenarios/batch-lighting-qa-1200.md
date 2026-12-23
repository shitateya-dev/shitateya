# 利用者シナリオ: 一括編集計画と 3D スタジオ照明リグの境界・数値/文字列安全・非退行 QA（Issue #1200）

本書は Issue #1200 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`crates/shitateya-core/tests/batch_lighting_qa_1200_scenarios.rs`）および実装前後の独立レビューの正本とする。

> 既存の検証（`agent_batch_scenarios.rs`・`agent_bridge_engine_qa_901_scenarios.rs`・`scene3d_studio_lighting_456_scenarios.rs`・`scene3d_raster_dof_qa_957_scenarios.rs`・`scene3d_engine_qa_727_scenarios.rs`）で網羅済みの観点は再定義せず、今回の全行精査で特定した実不具合・境界欠陥と `origin/main` ベースライン出力の非退行に絞る。

---

## 共通の文字列衛生基準

- すべての文字列検証は **`trim()` を呼ぶ前に生文字列に対して実行する**（Rust の `str::trim()` は `\n`/`\r`/`\t`/`U+00A0`/`U+2028`/`U+2029`/`U+3000` を先に剥がしてしまうため）。
- 禁止文字は既存 `catalog_discovery.rs` と統一し、`char::is_control()`（C0・`\x7f`・C1 を含む）および `U+2028` / `U+2029` / `U+FEFF` とする（`U+200B..=U+200F` 等のゼロ幅・双方向書式文字は既存 `catalog_discovery.rs` と整合する範囲外として今回対象外）。
- エラープレビューのサニタイズは上限 `80` Unicode スカラ文字（超過時は `…` を付与）とし、禁止文字は `\u{...}` にエスケープする（`serde_json::Value` の `Display` が素通しする `U+2028`/`U+2029`/`U+FEFF`/`\x7f` も含め、不明キー・不正 `response_mode`・不明ツール名・型/列挙/範囲エラー全般に適用する）。

---

## 登場人物と目的

- **複数工程をまとめて自動編集する AI エージェント**、および **3D スタジオ照明リグ・透明背景接地影を調整する 3D 演出担当者**。
- **目的**:
  1. 一括編集計画のエンベロープ・ステップ・引数検証およびコンパクトサマリー生成において、BOM（`U+FEFF`）・行/段落区切り（`U+2028`/`U+2029`）・制御文字・非 ASCII 空白・巨大整数による丸め境界すり抜け・`-0.0`・制御文字入りエラープレビューが混入しても、誤通過・1 行サマリー破壊・ログ注入・過剰拒否を起こさず決定的に処理できること。
  2. 3D スタジオ照明プリセット解釈・環境反射/拡散・リム＆補助光・接地影ビルダーとサンプリングにおいて、制御文字/非 ASCII 空白キー、`-0.0`（`to_bits()` 検証）、非有限値、退化カメラ・極端座標・投影オーバーフローが混入しても、パニック・非有限 RGB・負のゼロ・破綻した影生成を起こさず安全な既定値または `None` に収めること。
  3. 通常の一括編集計画（複数ステップ・`dry_run`・`compact` サマリー・原子ロールバック）および通常の 3D スタジオ照明全プリセット・合成出力が、実装前 `origin/main` の固定ベースラインハッシュと完全一致し、実在 MCP ツールの正当な複数行テキスト入力や既存 `#901` 契約を過剰拒否しないこと。

---

## シナリオ 1: 一括編集計画の文字列衛生・過剰拒否防止・エラーサニタイズ

1. **`BatchResponseMode::parse_key` の厳格化**:
   - trim 前検査により、空・空白のみ・制御文字（`\0`, `\n`, `\r`, `\t`, `\x1b`, `\x7f` 等）・`U+2028`/`U+2029`/`U+FEFF`・非 ASCII 空白（`U+00A0`, `U+3000` 等）を前後または途中に含む入力（例: `"\u{feff}full"`, `"compact\n"`, `"\u{3000}compact"`, `"full\u{2028}"`）は `None` を返し、`validate_batch_edit_envelope` も `InvalidRequest` で拒否すること。
   - 正当なキー（`"full"`, `"compact"`, `" FULL "`, `" Compact "` の前後 ASCII スペース `' '` のみ）は従来どおり受理すること。
2. **エンベロープ・計画・ステップ識別子の禁止文字拒否と `#901` 互換整理**:
   - `validate_batch_edit_envelope` および `validate_batch_plan` において、トップレベル `project_path`・`steps[i].tool`・`steps[i].label` に禁止文字（制御文字・`U+2028`・`U+2029`・`U+FEFF`）が混入した場合（`"\u{feff}"` 単体を含む）は一意に **`InvalidRequest` で拒否**すること。
   - トップレベル `plan.project_path` が空・ASCII 空白のみ・非 ASCII 空白のみの場合は `InvalidRequest` で拒否し、前後 ASCII スペース `' '` の付いた有効パスは trim して受理、前後非 ASCII 空白付きパスは拒否すること。
   - ステップ側 `arguments.project_path` について、**既存 `#901` 契約を維持**する: `shared_project_path` がある場合に省略 / `null` / **ASCII スペース `' '` のみで構成された空・空白文字列**（`""` / `"   "`）が渡されたときは `shared_project_path` を継承する。一方、禁止文字（制御文字・`U+2028`・`U+2029`・`U+FEFF`）や非 ASCII 空白（`U+00A0` / `U+3000`）が混入した場合、継承で握り潰さず `InvalidRequest` で拒否する。
   - `steps[i].tool` の前後に非 ASCII 空白（例: `"\u{3000}inspect_project"`）がある場合も拒否すること。
   - `step.label` が**禁止文字を含まない空または ASCII 空白のみ**の場合は従来どおり `None` に正規化すること。
   - 不明キー・不正 `response_mode`・不明ツール名・型/列挙/範囲エラー全般において、生制御文字や `U+2028`/`U+2029`/`U+FEFF` がエラー文に素通しされず、`\u{...}` へエスケープかつプレビュー部 80 文字上限内で安全に返ること（200 文字超の入力で確認）。
   - `validate_batch_plan` の `steps` において、同一 `tool` を複数回並べる正常な計画や `label: None` / 同名ラベルは既存仕様どおり受理すること（`BatchStepSpec` に独立した `id`/`depends_on` は存在しないため、公開契約を変えず過剰拒否しない）。
3. **スキーマ駆動の文字列引数・文字列配列検証・`curve` 特例・正当な複数行入力の非過剰拒否**:
   - 単一行フィールド（パス・ID・名前・色・列挙値等、`add_timeline_marker.label` のようにスキーマ上 `"default": ""` でも既存空拒否方針を維持）では、空・ASCII 空白のみ（`shared_project_path` 継承対象のステップ側 `project_path` を除く）・非 ASCII 空白のみ・禁止文字混入を `InvalidRequest` で拒否すること。
   - `curve` の文字列特例（`type: "object"` だが文字列許容）でも同様に、空・空白のみ・禁止文字混入を拒否し、正当なプリセット文字列は通過すること。
   - `items.type == "string"` の配列要素（例: `add_media_assets.paths`, `append_media_clips.asset_ids`, `tags` 等）でも、空・空白のみ・禁止文字混入要素をインデックス付き（例: `paths[1]`）で拒否すること。
   - **過剰拒否禁止**: 実在 MCP カタログで複数行・タブが正当に入りうる本文系 13 フィールド（`cube_text`, `description`, `new_description`, `note`, `prompt`, `quality_notes`, `raw_json`, `reason`, `script`, `srt`, `style_summary`, `text`, `xdts_text`）では、`\n`・`\r`・`\t` を含む正当値が通過すること。一方、同じフィールドでも `\0`・`\x1b`・`\x7f`・`U+2028`・`U+2029`・`U+FEFF` の混入、および空/空白のみは拒否すること。
   - 任意フィールドの明示的 `null`（例: `outline_color_hex: null`、`fill_hex: null`、`stroke_hex: null` のクリア指定）は既存仕様どおり通過すること。
4. **`summarize_step_result` の 1 行コンパクト不変条件**:
   - `label`・`tool`・`output_path`・`id` に改行・タブ・制御文字・`U+2028`・`U+2029`・`U+FEFF` が混入しても、生成された `CompactStepSummary` の `summary` / `label` / `tool` に生の禁止文字が含まれず、`summary` は 160 文字以下に収まること。
   - `label` が禁止文字や空白のみ（例: `"\u{feff}"` や `"   "`）の場合は `None` となること。

---

## シナリオ 2: 一括編集計画の数値境界・巨大整数・`-0.0` 正規化・決定性・ベースライン一致

1. **巨大整数の `minimum` / `maximum` 厳密比較と正確なエラー表示**:
   - `type: "integer"` のスキーマで `f64` 丸めが起きる領域について、整数 JSON 境界および小数 JSON 境界の双方で厳密比較を行うこと:
     - `maximum` 違反: `maximum: 9007199254740992`（および `9007199254740992.0`）に対し値 `9007199254740993`、`u64::MAX` を拒否し、`9007199254740992` ちょうどは通過すること。
     - `minimum` 違反（対称）: `minimum: 9007199254740993` に対し値 `9007199254740992` を拒否し、`9007199254740993` ちょうどは通過すること。
     - 負整数 JSON（`i64`、例: `-9007199254740993`）の `type: "integer"` 拒否および `type: "number"` での厳密境界比較（`minimum: -9007199254740992` に対し `-9007199254740993` を拒否）を確認すること。
   - 巨大整数の範囲外エラーメッセージでは、`f64` 丸めによる自己矛盾表示（例: 「値 9007199254740992 は範囲外 [0, 9007199254740992]」）にならず、実際の整数値 `9007199254740993` がそのまま含まれること。
   - 非有限な `minimum` / `maximum` や逆転レンジ（`min > max`）を含む合成スキーマでもパニックせず安全に検証エラーを返すこと。
2. **`-0.0` の正零正規化（整数型非変質）**:
   - ステップ引数（ネストされたオブジェクト・配列内を含む）に浮動小数 `-0.0` が渡された場合、検証後の `ValidatedBatchStep.arguments` では `+0.0`（`f64::to_bits() == 0.0_f64.to_bits()`）に正規化されること。
   - **整数 `0`（`is_u64() == true`）は絶対に浮動小数 `0.0` へ変質させないこと**（`type: "integer"` や `enum` 互換を維持）。
   - 必須引数に `NaN` 由来（`serde_json` で `Null` 化された値）が渡された場合は確実に拒否されること。
3. **順序決定性と `origin/main` 固定ベースライン一致**:
   - 同じ入力プランを複数回検証・フォーマット・原子実行した出力が常に完全一致すること。
   - 通常の一括編集計画（`create_project` → `add_media_assets` → `add_text_layer` → `export_video` の複数ステップ検証、`compact` サマリー生成、原子実行成功・失敗ロールバック）の出力から計算した固定 FNV-1a ハッシュが、実装前 `origin/main` で事前取得した固定値と完全一致し、出力が非空・非ゼロであること。

---

## シナリオ 3: 3D スタジオ照明プリセット解釈・環境反射/拡散・リム＆補助光の数値安全性

1. **`StudioEnvPreset::from_str_key` の衛生**:
   - trim 前検査により、空・空白のみ・未知キー・禁止文字（制御文字 `\0`, `\n`, `\r`, `\t`, `\x1b`, `\x7f` 等・`U+2028`/`U+2029`/`U+FEFF`）・非 ASCII 空白（`U+00A0`, `U+3000` 等）を含む入力は `None` を返すこと。
   - 正当なキー（`"none"`, `"off"`, `"studio_softbox"`, `"softbox"`, `"warm_sunset"`, `"sunset"`, `"cyber_neon"`, `"neon"`, `"natural_daylight"`, `"daylight"`、大文字小文字混合、前後 ASCII スペース `' '` のみ）は既存どおり解釈されること。
2. **放射輝度・拡散・リム光の非負・有限・`-0.0` ゼロ保証（`to_bits()` 検証）**:
   - 全 5 プリセットに対し、`dir`/`normal` に `Vec3::ZERO`・`-0.0` 成分・サブノーマル（`1e-42`）・極大（`f32::MAX`, `-f32::MAX`）・`NaN`・`±Inf`、`roughness` / `n_dot_v` / `rim_intensity` に `-0.0`・負値・`f32::MAX`・`NaN`・`±Inf` を入力しても、パニックゼロ・全成分有限・全成分 `>= 0.0`・かつ `-0.0` ビット（`(-0.0_f32).to_bits()`）が出現しないこと。
   - `StudioEnvPreset::None` における `sample_studio_environment` / `sample_studio_environment_irradiance` は常に厳密に `+0.0`（`0.0_f32.to_bits()`）の `Vec3::ZERO` を返すこと。
   - `evaluate_studio_rim_and_fill` に `rim_intensity = -0.0` / `NaN` / `±Inf` / 負値、または非有限 `normal` を渡した場合は常に厳密に `+0.0` の `Vec3::ZERO` を返すこと（なお `StudioEnvPreset::None` が `StudioSoftbox` と合流する既存契約は維持する）。
   - 通常入力（非ゼロ輝度確認付き）における全 5 プリセットの `sample_studio_environment`・`sample_studio_environment_irradiance`・`evaluate_studio_rim_and_fill` の `to_bits()` ベース FNV-1a ハッシュが、実装前 `origin/main`（macOS arm64 基準）で事前取得した固定値と完全一致すること。

---

## シナリオ 4: 接地影（`PreparedGroundShadow`）の退化カメラ・極端座標・`-0.0` 防御とベースライン一致

1. **`PreparedGroundShadow::build` の境界・退化防御**:
   - `position == target`（または `(position - target).length_sq() <= 1e-12`）の視線未定義な退化カメラでは明示的に `None` を返すこと。
   - `up` が視線と平行なカメラ（例: 真上見下ろし＋デフォルト `UNIT_Y`）は既存 `Mat4::look_at_rh_with_roll` 契約を壊さず正規直交基底フォールバックで扱い、パニックゼロかつ `sample_shadow_alpha` が有限・`[0.0, 0.92]`・`-0.0` 非出現であること。
   - 極端な縦横比（`width = u32::MAX, height = 1` / `1, u32::MAX` × FOV 境界 `1.0°` / `175.0°`）でパニック・ゼロ除算・非有限値が出ず、`None` または有限かつ安全な `sample_shadow_alpha` になること。
   - `camera.position.y = f32::MAX` かつ `ground_y = -f32::MAX` のように `position.y - ground_y` が `f32::INFINITY` にオーバーフローする極端座標では安全に `None` を返すこと。
   - `clip` 投影座標が有限でも `clip.x * inv_w` で `sx`/`sy` が `±Inf` に溢れる入力（例: `clip.x = 3e38, clip.w = 0.1` 相当の `view_proj`）でパニック・不正範囲にならず安全に `behind_near` フォールバックすること。
   - `fp.min` / `fp.max` に `-0.0` 成分や極大値（`±f32::MAX`）が混入してもパニックしないこと。
   - 大量フットプリント（5,000 件）に対するスモーク確認でパニックなく構築・サンプリング完了すること（既存契約を維持するためハード件数上限は設けず、初期予約容量のみ抑える）。
2. **`sample_shadow_alpha`・`composite_under_transparent_rgba` の固有安全性とベースライン一致**:
   - `px_center`/`py_center` に `-0.0`・`NaN`・`±Inf`・極大値を与えたとき、`sample_shadow_alpha` が常に有限・`[0.0, 0.92]`・`-0.0` ビット非出現であること。
   - `composite_under_transparent_rgba` で `width = u32::MAX`（`checked_mul(4)` オーバーフロー）・極短バッファ・非 4 倍数長バッファを与えてもパニックやバッファ破壊が起きないこと。
   - 通常のスタジオシーンにおける `PreparedGroundShadow::sample_shadow_alpha` グリッド（非ゼロ影確認付き）の `to_bits()` ベース FNV-1a ハッシュが、実装前 `origin/main`（macOS arm64 基準）で事前取得した固定値と完全一致すること。
