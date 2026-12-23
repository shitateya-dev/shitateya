# 利用者シナリオ: プリセット・シーン構成・3次ベジェ緩急・クリップ分解の品質検証（Issue #817）

## 対象範囲・背景

- 対象 Issue: #817
- ボーイスカウト整理判断: **不要**（`crates/shitateya-core/src/features/presets/domain/` の 5 ファイルはすでに純粋ドメイン層として責務ごとに整理されており、ファイル分割・層移動などの構造変更なしで局所的な不具合修正のみで完結するため）。
- 変更対象範囲（厳守）:
  - `crates/shitateya-core/src/features/presets/domain/*.rs`
  - 本シナリオ文書および `crates/shitateya-core/tests/presets_scene_engine_qa_817_scenarios.rs`
- 非変更範囲: `timeline/`・`scene3d/`・`asset_library/`・`audio_dsp/`・`project/`・`render/`・`app/`・フロントエンド・IPC 生成型（`src/generated/bindings.ts`）・設定ファイル。
- 関連する既存シナリオ（回帰確認対象）:
  - `crates/shitateya-core/tests/presets_macros_scenarios.rs`
  - `crates/shitateya-core/tests/presets_library_qa_615_scenarios.rs`
  - `crates/shitateya-core/tests/scene_presets_370_scenarios.rs`
  - `crates/shitateya-core/tests/presets_retouch_wiring_scenarios.rs`

---

## 利用者像と目的

動画や静止画の制作者が、動きの緩急カーブ、組み込み／自作演出プリセットの調整・合成・クリップ分解、および複数素材のシーン構成を編集・適用する際、正常な設定では毎回決定的かつ高精度な結果が得られ、不正・極端な設定ではパニック・異常数値・サイレントな不整合を起こさず検証段階で明確に止められるようにする。

---

## シナリオ 1: 3次ベジェ緩急評価の変曲点精度・非有限／範囲外制御点防御・サンプリング上限（S1）

### 状況と操作の流れ
1. 制作者が急峻な S 字曲線（変曲点 `t = 0.5` で傾き `dx/du = 0` となる `x1 = 1.0, x2 = 0.0`）を以下の `y` 制御点で定義し、変曲点近傍で `evaluate(t)` を呼ぶ:
   - `(1.0, -4.0, 0.0, 4.0)`（極端なアンチシペーション／オーバーシュート付き）
   - `(1.0, 0.0, 0.0, 1.0)`（単調 S 字）
   - 評価時刻: `t = 0.5 - 1e-8, 0.5 - 0.9e-10, 0.5 - 1e-12, 0.5, 0.5 + 1e-12, 0.5 + 0.9e-10, 0.5 + 1e-8`
   - これらでは $x(u) = 0.5 + 4(u - 0.5)^3$ なので厳密解 $u = 0.5 + \sqrt[3]{(t - 0.5) / 4}$ と比較できる。
2. 未検証のまま非有限値（`NaN`, `+Inf`, `-Inf`）を `x1`/`y1`/`x2`/`y2` に持つ曲線や極端な有限 `y`（例: `(0.5, 1e308, 0.5, 1.0)`）、`x1`/`x2` が `[0.0, 1.0]` 外の非単調曲線（`(1.5, 0.0, -0.5, 1.0)`, `(-0.8, 0.2, 1.8, 0.9)`, さらにクランプ前の線形ショートカットに一致する `(1.5, 1.5, -0.5, -0.5)`）に対して `validate()` と `evaluate(t)`（`t = -0.5, 0.0, 0.25, 0.5, 0.75, 1.0, 1.5, NaN, +Inf, -Inf`）を呼ぶ。
3. 通常のオーバーシュート曲線（`OVERSHOOT_POP`, `(0.5, -4.0, 0.5, 4.0)`）の評価値を確認する。
4. `sample_points(0)`、`sample_points(16)`、`sample_points(usize::MAX)` を呼ぶ。

### 期待する結果
- 変曲点近傍の全サンプルで `evaluate(t)` と解析解の誤差が `1e-5` 未満（現行の早期打ち切りによる `~0.019` の誤差が解消されている）。
- 非有限制御点を持つ曲線:
  - `validate()` は `Err(PresetError::InvalidSpec(_))` を返す。
  - `evaluate(t)` は `t <= 0.0` または `!t.is_finite()` で `0.0`、`t >= 1.0` で `1.0`、`(0.0, 1.0)` 内では有限な線形フォールバック `t` を返し、`NaN`/`±Inf` を絶対に出さない。
- `x1`/`x2` が `[0.0, 1.0]` 外の曲線:
  - `validate()` は `Err(PresetError::InvalidSpec(_))` を返す。
  - `evaluate(t)` は線形ショートカット判定より**前に**制御点 `x1`/`x2` を `[0.0, 1.0]` にクランプし、`CubicBezierCurve::new(x1.clamp(0.0, 1.0), y1, x2.clamp(0.0, 1.0), y2).evaluate(t)` と全内部時刻 `t` で一致する（`(1.5, 1.5, -0.5, -0.5)` は `(1.0, 1.5, 0.0, -0.5)` と一致し、単なる線形 `t` にはならない）。端点保証（`0.0`/`1.0`）と有限値を維持し、発散・ゼロ除算・`NaN` を起こさない。
- 極端な有限 `y`（例: `(0.5, 1e308, 0.5, 1.0)`）でも `evaluate(t)` は非有限値（`NaN`/`±Inf`）を返さず線形フォールバック `t` を返す。
- 有効なオーバーシュート曲線は `validate() == Ok(())` を維持し、`0.0` 未満 / `1.0` 超の有限値を正しく保持する。
- `sample_points(0)` は 2 点、`sample_points(16)` は 17 点、`sample_points(usize::MAX)` はパニック・OOM せず上限 `10_001` 点（`10_000` ステップ）に収まり、全点が有限かつ先頭 `(0.0, 0.0)`・末尾 `(1.0, 1.0)` である。
- 既存の平坦立ち上がり・平坦終端・単調性・境界値（`#615` S4）をすべて維持する。

---

## シナリオ 2: 組み込みカタログ整合性・検索・全件クリップ分解（S2）

### 状況と操作の流れ
1. `builtin_presets()` と `builtin_scene_composition_presets()` を全件走査する。
2. `PresetLibraryFlows::search` に空クエリ、前後空白付きクエリ、大文字小文字混在クエリ、日本語名／日本語タグクエリ、未知 ID 検索（`get_preset`）を与える。
3. 全 35 件の組み込みプリセットに `decompose_for_clip()` を実行する。

### 期待する結果
- `builtin_presets()` は 35 件（トランジション 11・アニメーション 7・色調整 3・効果 3・切り抜き／マスク 5・字幕 4・音声 2）、重複 ID なし、全件 `is_builtin == true`、非空の `name`・`description`・`tags`、全件 `validate() == Ok(())`。
- `builtin_scene_composition_presets()` は 4 件、重複 ID なし、全件 `is_builtin == true`、非空の `name`・`description`・`tags`、全件 `validate() == Ok(())`。
- 検索は空白トリム・大文字小文字非区別・日本語部分一致で期待通りに絞り込み、未知 ID は `Err(PresetError::NotFound(_))` を返す。
- `decompose_for_clip()` は:
  - トランジション 11 件すべてで対応する 11 種の正規スタイルへ分解され、期間・強度は有限かつ規定範囲内。
  - アニメーション／色調整／効果／切り抜き・マスクの計 18 件が成功し、出力される切り抜き座標・キーフレーム値・効果強度はすべて有限値（非矩形／反転マスクは `skipped` に記録）。
  - 字幕 4 件・音声 2 件は `Err(PresetError::InvalidSpec(_))` で明確に拒否される。

---

## シナリオ 3: 上書き・合成・切り抜き・字幕・トランジション分解の不正値拒否（S3）

### 状況と操作の流れ
1. 制作者が以下の不正・境界パラメータで検証・上書き・合成・分解を呼び出す:
   - パラメータキー: `" peak_zoom "`（前後空白）・`"a\0b"`（ヌル文字）。
   - `PresetParamValue::apply_override`:
     - 不正なベース（`Range { value: 1.0, min: NaN, max: 10.0, .. }` を有効な **`Range`** で上書き、および `ColorHex("bad")` を有効な `ColorHex` で上書き）。
     - 有効なベース（`Range { value: 1.0, min: 0.0, max: 10.0, step: Some(0.5), unit: Some("EV") }`）に `Range { value: 2.0, min: 0.0, max: 10.0, step: None, unit: None }` を上書き。
   - `tune_preset` / `create_custom_macro`:
     - `duration_ms = Some(0)`、`color_grade` に `NaN`、または不正な `parameters` を持つベースプリセットに対し、当該項目を正常値で上書きして呼び出す。
   - `PresetMaskTemplate::validate`:
     - `x = 1.0, width = 0.00005` / `y = 1.0, height = 0.00005`（クランプ後に幅／高さが 0 になる）。
     - 不正な `aspect_ratio`（`"   "`, `"abc"`, `"0:1"`, `"16:0"`, `"-1:1"`, `"-0:1"`, `"16:9:1"`, `"16:NaN"`, `"16:Inf"`）および有効な `aspect_ratio`（`"9:16"`, `"2.35:1"`, `"1:1"`）。
     - 丸め許容範囲内の境界矩形（`x = 0.5, width = 0.50005, y = 0.2, height = 0.80005`）を `decompose_for_clip()` で分解する。
   - `PresetSubtitleTemplate::validate`:
     - ヌル文字を含む `font_family`。
     - 未対応 `animation`（`"bounce"` 等）と有効値（`""`, `"none"`, `"fade"`, `"slide_up"`, `"pop"`, `"typewriter"`, `" Fade "`）。
   - トランジションプリセットの `decompose_for_clip()`:
     - `parameters["flash_color"] = PresetParamValue::text("not-a-color")`。
     - `parameters["angle_deg"]` と `parameters["spin_angle_deg"]` の範囲外値（`-721.0`, `721.0`, `1e100`）および境界有効値（`-720.0`, `720.0`）。
     - `effects` に無効化済み効果（`enabled: false, kind: "flash", color_hex: Some("#ff0000")`）のみがある場合（スタイル未解決で拒否）。
     - スタイルが解決できる状態（例: `parameters["transition_style"] = "cross_dissolve"` または `enabled: true, kind: " FLASH ", color_hex: None`）に無効化済み効果（`enabled: false, kind: "flash", color_hex: Some("#ff0000")`）が同居する場合（無効化済み効果の色が借用されないことを検証）。
   - 切り抜き／トランジション以外の正当なマクロ合成（異なる `Range` 範囲を持つ組み込み 2 種の合成など）を回帰確認する。

### 期待する結果
- 空白付き／ヌル文字キー、`apply_override` の不正ベース、`tune_preset`・`create_custom_macro` の不正ベースはすべて `Err(PresetError::InvalidSpec(_))` で拒否される。
- 有効な `Range` ベースに対する `step: None, unit: None` の `Range` 上書きは、ベースの `step = Some(0.5)` および `unit = Some("EV")` を保持する。
- ゼロ幅／ゼロ高になる `x = 1.0` / `y = 1.0` マスク、不正な `aspect_ratio` は `Err(PresetError::InvalidSpec(_))` で拒否され、有効な `aspect_ratio` は受理される。
- 丸め許容範囲内の境界矩形を分解した `DecomposedClipCrop` は `x + width <= 1.0` かつ `y + height <= 1.0` かつ `width > 0.0` かつ `height > 0.0` を厳密に満たす。
- ヌル文字 `font_family`・未対応 `animation` は拒否され、有効 `animation`（大文字・空白揺れ含む）は受理される。
- 不正な `Text` 色指定・`[-720, 720]` 外の `angle_deg` / `spin_angle_deg` は `Err(PresetError::InvalidSpec(_))` で拒否され、`-720.0` / `720.0` は受理される。
- 無効化済み効果（`enabled: false`）はトランジションスタイル解決から除外されるとともに、スタイル解決可能なプリセットに同居していても色借用されず `color_hex == None` となる。大文字・空白付きの有効効果 `" FLASH "` は `PresetTransitionStyleKey::WhiteFlash` に解決される。
- 異なる `Range` 範囲を持つ正常な組み込みプリセット同士の `create_custom_macro` は従来どおり成功する。

---

## シナリオ 4: 汎用 N スロット・シーン構成の重複枠名・過剰件数・長尺・異常値防御（S4）

### 状況と操作の流れ
1. 組み込み 4 シーン構成（縦 3 段左右時間差・映画フィルム枠上下 2 分割・4 枚重ねコラージュ・シネマスコープ 2.35:1）に対し、通常（4,000ms）・短縮（1,000ms / 750ms）・極短（1ms）・長尺（600,000ms）および `scene_duration_ms = 0` / `u32::MAX` での `needs_proportional_time_scaling` と `resolve_timing`（`scale_timing = true / false`）を実行する。
2. 空白だけが異なる重複 `slot_key`（`"row_top"` と `" row_top "`）、前後空白付き `slot_key`、ヌル文字を含む `slot_key` / `label` / `name` で `validate()` を呼ぶ。
3. 過剰件数と上限境界で `validate()` を呼ぶ:
   - `slots`: 256 件（境界正常）と 257 件（拒否）
   - `overlays`: 64 件（境界正常）と 65 件（拒否）
   - `SplitDivider.positions`: 64 件（境界正常）と 65 件（拒否）
4. 異常な装飾・配置値で `validate()` を呼ぶ:
   - `FilmStripFrame` の `bar_ratio = 0.50` / `NaN`、`hole_count = 0` / `65`、`border_px = 65`
   - `CinemaLetterbox` の `aspect_ratio = 0.1` / `11.0` / `NaN` / `+Inf`、`opacity = -0.1` / `1.2`
   - `SplitDivider` の空配列、`0.0`、`1.0`、`NaN`、`thickness_px = 0` / `129`
   - `SceneSlotSpec` の負／非有限 `scale`、`opacity`、`pos_x`、`pos_y`、`rotation`、未対応の `accepted_kinds`/`fit_mode`/`blend_mode`/`transition_in`、および `start_offset_ms >= default_duration_ms`

### 期待する結果
- 全 4 組み込みシーン構成で、すべての時間尺度（`0`, `1`, `750`, `1_000`, `4_000`, `600_000`, `u32::MAX`）と `scale_timing` の組み合わせがパニック・オーバーフローなく完了し、`start < scene_duration_ms.max(1)`、`duration >= 1`、`start.saturating_add(duration) <= scene_duration_ms.max(1)`（`scene_duration_ms >= 1` なら `start + duration <= scene_duration_ms`）を厳密に満たす。
- `needs_proportional_time_scaling` の返り値について具体的な真偽値を検証する:
  - `builtin_scene_staggered_3row_gallery`（`default_duration_ms = 4_000`, オフセット `0 / 350 / 700`）: `1ms -> true`, `750ms -> true`, `1_000ms -> false`, `4_000ms -> false`, `600_000ms -> false`。
  - `builtin_scene_cinemascope_dramatic`（`default_duration_ms = 5_000`, オフセット `0`）: `1ms -> false`, `5_000ms -> false`。
- 空白違いの重複 `slot_key`・前後空白付き `slot_key`・ヌル文字入り文字列はすべて `Err(PresetError::InvalidSpec(_))` で拒否される。
- `slots` 256 件・`overlays` 64 件・`SplitDivider.positions` 64 件は受理され、上限 +1 件（257 / 65 / 65）はすべて `Err(PresetError::InvalidSpec(_))` で拒否される。
- 不正な装飾・配置値はすべて `Err(PresetError::InvalidSpec(_))` で拒否される。
