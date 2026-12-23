# レイヤー仕様およびベクター図形レイヤーの境界・数値/文字列安全・後方互換（Issue #1172）

## 対象と目的

写真・画像編集担当者や AI エージェントがレイヤー仕様（文字・図形・変形・効果・3D モデル配置）やベクター図形レイヤー（配置・行配置・文字塗り・図形ラスタライズ）を検証・更新・保存・描画する際、制御文字・不可視書式文字・前後空白・重複識別子・非有限数値・`-0.0`・極端な座標や線幅・退化図形が混入しても、描画崩れ・全面塗りつぶし・色破綻・保存データ破損・異常終了が発生せず、既存データの後方互換を維持しながら安全な結果または明確な拒否理由が得られることを保証する。

既存シナリオ（`photoshop_layers_scenarios.rs`・`photo_compositor_psd_qa_607.md`・`photo_render_psd_qa_681.md`・`render_core_engine_qa_922.md`）で既に担保されている基本編集往復、薄い文字マスクの過大縁取り防御、負/`NaN` 角丸、`Inf`/`1e308` 線幅、`1e40` 配置回転・移動の非有限防御とは重複を避け、今回監査で特定した未カバーの文字列衛生・数値境界・`-0.0` 正規化・有限過大値オーバーフロー・ゼロ寸法退化・`serde` ラウンドトリップ互換に焦点を絞る。

## 対象モジュール（スコープ外注記を含む）

- `crates/shitateya-core/src/features/project/domain/layer_specs.rs`
- `crates/shitateya-core/src/features/render/domain/vector_layer.rs`
- **スコープ外（本 PR では未変更）**:
  - `project/domain/mod.rs`（`add_solid_fill_layer` / `update_canvas_settings`）および `project/application/flows/mod.rs`（`add_solid_fill_layer`）は `validate_hex_color` 呼び出し前に `raw.trim()` を行っている（ただし `\u{feff}` は `trim()` で剥がれないため引き続き拒否される）。
  - `timeline/domain/model3d.rs` の `Model3dEnvironmentPreset::from_str_key` および `timeline/domain/pro_edits.rs` の `validate_hex_color` は別実装であり本課題の対象外とする。

## シナリオ一覧

### S1: 色指定・文字・フォント・効果識別子・環境プリセットの文字列衛生と重複防止

- **利用場面**: 編集画面や AI エージェントから色コード・文字内容・フォント名・効果識別子・3D 環境プリセットキーに、制御文字や不可視の行区切り・BOM 文字、前後空白が混入した値が渡される。
- **期待する観測結果**:
  - `validate_hex_color` は、`trim()` が剥がしてしまう `\n`・`\r`・`\t`・`\x0b`・`\x0c`・`\u{0085}`・`\u{2028}`・`\u{2029}` を含む制御文字および `\u{feff}`、さらに非 ASCII 空白（`\u{00a0}`・`\u{3000}` 等）を先頭・末尾・途中のいずれに含んでいても `Err(ProjectError::InvalidSpec)` で拒否する。3 桁 `#RGB` や `#` 欠落・桁数不正・非 16 進文字も引き続き拒否し、通常の `#RRGGBB` / `#RRGGBBAA` と前後の通常 ASCII 半角空白（`' '`）のみの指定（例: `" #12abEF "`）は後方互換として受け入れる。
  - `TextLayerSpec::validate` は、空文字・空白のみ・`\u{feff}` のみの `text` / `font_family` を拒否する。`text` では複数行文字とタブ（`\n`・`\r\n`・`\t`）の後方互換を維持しつつ、それ以外の制御文字（`\0`・`\x01`・`\x0b`・`\x0c`・`\x1f`・`\x7f`・`\u{0085}` 等）と `\u{2028}`・`\u{2029}`・`\u{feff}` を拒否する。`font_family` では `\n`・`\r`・`\t` を含むすべての制御文字と `\u{2028}`・`\u{2029}`・`\u{feff}` を拒否する。
  - `LayerEffectEntry::validate` は、空文字・空白のみ・`\u{feff}` のみ・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` に加え、前後空白を含む識別子（例: `" fx_1 "`）を拒否し、見た目が重複する効果識別子の混在を防ぐ。
  - `Model3dLayerEnvironmentPreset::from_str_key` は、制御文字や `\u{2028}`・`\u{2029}`・`\u{feff}` を含むキー（例: `"softbox\n"`・`"\tneon"`・`"\u{feff}softbox"`・`"\u{2028}daylight"`）および空・空白のみで `None` を返し、大文字小文字や別名および前後に通常 ASCII 半角空白のみを含む有効キー（例: `" Studio_Softbox "`）は引き続き認識する。

### S2: レイヤー仕様の数値境界・`-0.0` 正規化・オーバーフロー防御・Patch 非破壊

- **利用場面**: 文字・図形・変形・効果・3D モデル配置の仕様検証や部分更新（`apply_to`）に、境界ちょうどの値、境界外値、`NaN`・`±Inf`・`-0.0`、二乗オーバーフローや `f32` 変換オーバーフローを起こす極大値が渡される。
- **期待する観測結果**:
  - `TextLayerSpec::validate` は `font_size` `[4.0, 1000.0]`・`line_height` `[0.5, 5.0]`・`outline_width` `[0.0, 100.0]` の境界値を受け入れ、境界外・`NaN`・`±Inf` を拒否する。`TextLayerPatch::apply_to` は失敗時に元仕様を変更せず、成功時に `-0.0` を `+0.0` へ正規化し（`!v.is_sign_negative()` / `to_bits()` で検証）、`outline_color_hex` の保持（`None`）・消去（`Some(None)`）・置換検証（`Some(Some(...))`）を正しく扱う。
  - `ShapeLayerSpec::validate` は `stroke_width` `[0.0, 500.0]`・`corner_radius` `[0.0, 4096.0]`・`width_px`/`height_px` `[1, 16_384]` の境界値を受け入れ、境界外・`NaN`・`±Inf`・塗りと線双方未指定を拒否する。`ShapeLayerSpec::effective_height` は `ShapeKind::Line` かつ `height_px: None` の場合、有効範囲 `(0.0, 500.0]`（例: `1.0`）はそのまま返し、非有限・`<= 0.0`（`-0.0` を含む）は `2.0`、`> 500.0`（`1e308` 等）は `500.0` を返す。`ShapeLayerPatch::apply_to` は `x`/`y` の `Some` 指定が `[-32_768.0, 32_768.0]` の有限値であることを検証し、境界外・`NaN`・`±Inf` を拒否し、`stroke_width`/`corner_radius` の `-0.0` を `+0.0` へ正規化する（`!v.is_sign_negative()` / `to_bits()` で検証）。
  - `LayerTransform::validate` は `offset_x`/`offset_y` `[-32_768.0, 32_768.0]`・`scale_x`/`scale_y` `[0.01, 100.0]`・`rotation_deg` `[-3600.0, 3600.0]` の境界を受け入れ、境界外・`NaN`・`±Inf` を拒否する。`is_identity` は `-0.0` で `true`、`NaN`・`±Inf`・反転・拡縮・回転ありで `false` を返す。
  - `LayerEffectKind::validate` は `Blur`・`DropShadow`・`Stroke`・`RoundedMask` の全 4 変種で境界値を受け入れ、境界外・`NaN`・`±Inf`・不正色コードを拒否する。
  - `Model3dLayerSpec::validate` の各境界は以下のとおり厳密に判定する:
    - `position`・`rotation_deg`・`camera_position`・`camera_target`・`camera_roll_deg` は有限かつ `|v| <= 1e15`（`1e15` 受理、`1e16` / `f64::MAX` / `NaN` / `±Inf` 拒否）。
    - `camera_position` と `camera_target` の距離判定は `hypot` ベースで `!dist.is_finite() || dist <= 1e-5` を拒否する（境界ペア: 距離 `1e-5` 拒否・`2e-5` 受理。あわせて `camera_position = [1e15, 0.0, 0.0]` / `camera_target = [-1e15, 0.0, 0.0]` の遠距離ペアが上限・距離ともに受理されることを確認する）。
    - `key_light_direction` は有限かつ長さ `len = x.hypot(y).hypot(z)` が `len.is_finite() && len > 1e-6 && len <= 1e15` であることを検証する（境界ペア: `[0.0, 0.0, 0.0]`・`[1e-6, 0.0, 0.0]`・`[1e-8, 0.0, 0.0]`・`[1e16, 0.0, 0.0]`・`[1e200, 0.0, 0.0]` 拒否、`[2e-6, 0.0, 0.0]` および既定値受理）。
    - `scale` `(0.0, 1000.0]`・`camera_fov_y_deg` `[1.0, 175.0]`・`ambient_intensity`/`key_light_intensity` `[0.0, 10.0]`・`metallic`/`roughness`/`ground_shadow_opacity`/`ground_shadow_softness` `[0.0, 1.0]`・`environment_intensity`/`rim_light_intensity` `[0.0, 2.0]`・`supersample` `1 | 2` の境界を厳密に守る。
    - `Model3dLayerPatch::apply_to` は失敗時に元仕様を変更せず、全数値項目の `-0.0` を `+0.0` へ正規化する（`!v.is_sign_negative()` / `to_bits()` で検証）。

### S3: レイヤー仕様の `serde` ラウンドトリップ・レガシー互換・実操作での重複識別子防御

- **利用場面**: 保存済み `.sht` プロジェクトから旧版形式（任意項目欠落）や各仕様型を往復読み込みし、`ShitateyaApp` の通常操作で効果の更新・重複防止・不正更新拒否・複数行文字登録を行う。
- **期待する観測結果**:
  - `TextLayerSpec`・`ShapeLayerSpec`・`LayerTransform`・`LayerEffectEntry`（全 4 変種）・`Model3dLayerSpec`・`Model3dLayerEnvironmentPreset` は JSON の `serde` 往復で同値性を保ち、省略可能な項目を欠いた旧 JSON も既定値で読み込める。
  - `ShitateyaApp` を通じた通常操作において、既存効果 `"fx_a"` に対する `" fx_a "` や制御文字・BOM 入り識別子の追加はリビジョンを進めず拒否され、同一識別子 `"fx_a"` の再登録は重複を増やさず上書き更新される（既存契約互換）。
  - `\n`・`\r\n`・`\t` を含む複数行文字レイヤーの追加・保存読込互換、および不正 `TextLayerPatch` / `ShapeLayerPatch`（`x: Some(NaN)`）/ `Model3dLayerPatch` 拒否時にドキュメントのリビジョンと既存仕様が変化しないことを確認する。

### S4: ベクター仕様検証の文字列衛生・色・数値・寸法・`serde` ラウンドトリップ

- **利用場面**: レンダリング入口へ渡される `VectorLayerSpec` に対し、レイアウト寸法境界・文字列衛生・色形式・`f32` 変換オーバーフロー級の有限値・`serde` 往復を行う。
- **期待する観測結果**:
  - `VectorLayerSpec::validate` は `layout_width` / `layout_height` が `0` または `16_384` 超のとき `Err(RenderError::InvalidRequest)` を返す。
  - 色形式の検査は `parse_hex_rgba` と整合する `#RGB` / `#RRGGBB` / `#RRGGBBAA` と前後の通常 ASCII 半角空白（`' '`）のみを受け入れ、制御文字全般・`\u{2028}`・`\u{2029}`・`\u{feff}` および非 ASCII 空白（`\u{00a0}`・`\u{3000}` 等）を含む文字列、不正長・非 16 進文字列を拒否する。
  - 文字仕様では、空文字・空白のみ・`\u{feff}` のみ・危険制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含む `text`（`\n`・`\r\n`・`\t` は許容）、制御文字全般・`\u{2028}`・`\u{2029}`・`\u{feff}`・空白のみの `font_family`、不正または衛生違反の `color_hex` / `outline_color_hex`、`NaN`・`±Inf`・非正／負値・`f32` 上限超の `1e308` を拒否する。
  - 図形仕様では、塗りと線の双方未指定、不正または衛生違反の `fill_hex` / `stroke_hex`、`NaN`・`±Inf`・負値・`1e308` の `stroke_width` / `corner_radius`、`0` または `16_385` の `width_px` / `height_px` を拒否し、`#RGB` / `#RRGGBB` / `#RRGGBBAA`（例: `"  #f0A  "`）と `[1, 16_384]` 寸法を受け入れる。
  - `VectorLayerSpec` は `Text`・`Shape` の双方および省略可能項目を欠いた JSON から `serde` 往復で一致する。

### S5: ベクター配置・行配置・文字塗りの数値安全・`-0.0`・決定性・後方互換

- **利用場面**: 極端な倍率組み合わせ（`1e20` と `1e-20` 等）・`-0.0` パラメータ・極大オフセットや回転角を含む `VectorPlacement`・`plan_text_lines`・`paint_text_layer` が呼び出される。
- **期待する観測結果**:
  - `VectorPlacement::new` の境界挙動を以下のとおり確認する:
    - 相殺倍率（`scale_x = 1e20, scale_y = 1e-20`）でも `f64` 行列式により有限な `mean_scale`（`≈ 1.0`）を保つ。
    - 大倍率（`scale_x = 1e20, scale_y = 1e20`）では `mean_scale` が有限（`≈ 1e20`）かつレイアウト中心の `map` が有限で、描画関数はパニック・`NaN` を起こさない。
    - 退化／非有限化配置（`scale = 0.0 / NaN / 1e-40`、`offset_x = 1e40`、`rotation_deg = NaN`）では `mean_scale` が有限かつ非負（`0.0` の場合 `!is_sign_negative()`）に保たれ、`offset_x = 1e40` のような `f32` 非有限化移動では `map` を誤って中央座標へ丸めず（`canvas_bounds` が範囲外として弾く契約を維持）、`render_shape_layer` と `paint_text_layer` はともに完全透明かつ全画素有限のキャンバスを返す（中央誤描画ゼロ）。負倍率（`scale_x = -1.0, scale_y = 1.0`）は鏡映として `mean_scale = 1.0`（有限・非負）となり、`flip_x = true` と一致する有限・安全な描画結果を返す。
    - `offset_x = -0.0, offset_y = -0.0, rotation_deg = -0.0` のときは `map` 座標と `mean_scale` の双方でゼロ値が `+0.0`（`!is_sign_negative()`）になる。
  - `split_text_lines` は空文字・`\n`・`\r\n`・末尾改行・混在改行を正しく分割する。
  - `plan_text_lines` は空スライスで空結果を返し、左・中央・右揃えの位置順序を守り、`-0.0` 入力で `+0.0`（`!is_sign_negative()`）を返し、`1e200`・`NaN`・`±Inf` 入力でも全行座標が有限に保たれる。
  - `paint_text_layer` は寸法ゼロ（`0x16`・`16x0`、空 `coverage`）およびカバレッジ長不一致を `Err(RenderError::InvalidRequest)` で拒否する。`-0.0` カバレッジ（縁取り有無の双方）では、公開 API 上で `all_pixels_finite()` および `+0.0` 入力との `to_rgba8()` 一致を確認し（内部線形 `f32` の `-0.0` 排除は `clamp_unit` / `with_alpha` / `over` の不変条件として担保）、同一入力に対する再実行でビット一致の決定的な結果を返す。
  - 後方互換として、芯画素（`>= 0.5`）を持つ文字マスクに過大 `outline_width`（`1e20`・`f64::MAX`）を与えた際の縁取り塗り動作（既存 `photo_render_psd_qa_681_scenarios.rs` 契約）を維持し、不正色文字列は `parse_hex_rgba` のフォールバックで有限画素を描画する。

### S6: ベクター図形ラスタライズの有限過大線幅・ゼロ寸法・退化形状・決定性

- **利用場面**: `f32` に収まる有限な過大 `stroke_width`（`1e38` 等）や仕様上限超過（`501.0`）、明示ゼロ寸法（`width_px: Some(0)` / `height_px: Some(0)`）、`-0.0` 角丸、縦横 `Line`、塗り/線双方未指定、不正色コード、極端変形を伴う `render_shape_layer` が呼び出される。
- **期待する観測結果**:
  - `stroke_width > 500.0` は `500.0` へのクランプではなく**無効扱い**とし、`32x32` キャンバス上で上限 `500.0` と上限超過 `501.0` / `1e10` / `1e38` を明確に識別する:
    - `Rectangle`・`RoundedRect`・`Ellipse`（`fill_hex: None, stroke_hex: Some("#ff0000")`）では、`stroke_width = 500.0` が四隅まで描画される一方、`501.0`・`1e10`・`1e38` は無効扱い（線なし）として全画素 `a == 0` となる。
    - `Line`（`width_px: None, height_px: None, fill_hex: None, stroke_hex: Some("#ff0000")`）では、`stroke_width = 500.0` が四隅まで描画される一方、`501.0`・`1e10`・`1e38` は既定幅 `DEFAULT_LINE_WIDTH = 2.0` と完全一致する（四隅は `a == 0`、中央は不透明）。
    - 対照として全 4 種とも `stroke_width = 4.0` では四隅が透明（`a == 0`）のまま図形輪郭が描かれる。
  - 明示ゼロ寸法では、`fill_hex` 指定・`stroke_hex` + `stroke_width: 4.0` 指定の双方、さらに `Line` の `(Some(0), Some(10))`・`(Some(10), Some(0))`・`(Some(0), Some(0))` の全組み合わせにおいて、奇数寸法キャンバス（`15x15`）上でも中央に不要な点が残らず完全に透明なキャンバスを返す。
  - `corner_radius = -0.0` は公開 API 上で `0.0` と `to_rgba8()` 一致し、`all_pixels_finite()` を満たす（内部線形 `f32` の `-0.0` 排除は `ShapeGeometry` / `with_alpha` / `over` の不変条件として担保）。
  - `Line` の縦長（`height_px > width_px`）・横長（`width_px > height_px`）・既定寸法、塗り・線双方未指定（全透明）、不正色コード（有限フォールバック）、極端変形（`scale_x = 1e10`・反転・回転）、および再実行時のビット一致決定性を確認する。

## 非機能・実行条件

- 公開 API および既存 `crates/shitateya-core/tests/` の結合シナリオ形式のみを用いて検証し、新規単体テストは追加しない。
- 全シナリオの実行時間は 15 秒未満に収める。
