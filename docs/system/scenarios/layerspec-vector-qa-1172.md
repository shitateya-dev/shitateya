# レイヤー仕様およびベクター図形レイヤーの境界・数値/文字列安全・後方互換（Issue #1172）

## 対象と目的

写真・画像編集担当者や AI エージェントがレイヤー仕様（文字・図形・変形・効果・3D モデル配置）やベクター図形レイヤー（配置・行配置・文字塗り・図形ラスタライズ）を検証・更新・保存・描画する際、制御文字・不可視書式文字・前後空白・重複識別子・非有限数値・`-0.0`・極端な座標や線幅・退化図形が混入しても、描画崩れ・全面塗りつぶし・色破綻・保存データ破損・異常終了が発生せず、既存データの後方互換を維持しながら安全な結果または明確な拒否理由が得られることを保証する。

既存シナリオ（`photoshop_layers_scenarios.rs`・`photo_compositor_psd_qa_607.md`・`photo_render_psd_qa_681.md`・`render_core_engine_qa_922.md`）で既に担保されている基本編集往復、薄い文字マスクの過大縁取り防御、負/`NaN` 角丸、`Inf`/`1e308` 線幅、`1e40` 配置回転・移動の非有限防御とは重複を避け、今回監査で特定した未カバーの文字列衛生・数値境界・`-0.0` 正規化・有限過大値オーバーフロー・ゼロ寸法退化・`serde` ラウンドトリップ互換に焦点を絞る。

## 対象モジュール

- `crates/shitateya-core/src/features/project/domain/layer_specs.rs`
- `crates/shitateya-core/src/features/render/domain/vector_layer.rs`

## シナリオ一覧

### S1: 色指定・文字・フォント・効果識別子・環境プリセットの文字列衛生と重複防止

- **利用場面**: 編集画面や AI エージェントから色コード・文字内容・フォント名・効果識別子・3D 環境プリセットキーに、制御文字や不可視の行区切り・BOM 文字、前後空白が混入した値が渡される。
- **期待する観測結果**:
  - `validate_hex_color` は、`trim()` が黙って剥がしてしまう `\n`・`\r`・`\t`・`\x0b`・`\x0c`・`\u{0085}`・`\u{2028}`・`\u{2029}` を含む制御文字および `\u{feff}` を先頭・末尾・途中のいずれに含んでいても `Err(ProjectError::InvalidSpec)` で拒否する。3 桁 `#RGB` や `#` 欠落・桁数不正・非 16 進文字も引き続き拒否し、通常の `#RRGGBB` / `#RRGGBBAA` と前後 ASCII 半角空白のみの指定は後方互換として受け入れる。
  - `TextLayerSpec::validate` は、空文字・空白のみ・`\u{feff}` のみの `text` / `font_family` を拒否する。`text` では複数行文字とタブ（`\n`・`\r\n`・`\t`）の後方互換を維持しつつ、それ以外の制御文字（`\0`・`\x01`・`\x0b`・`\x0c`・`\x1f`・`\x7f`・`\u{0085}` 等）と `\u{2028}`・`\u{2029}`・`\u{feff}` を拒否する。`font_family` では `\n`・`\r`・`\t` を含むすべての制御文字と `\u{2028}`・`\u{2029}`・`\u{feff}` を拒否する。
  - `LayerEffectEntry::validate` は、空文字・空白のみ・`\u{feff}` のみ・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` に加え、前後空白を含む識別子（例: `" fx_1 "`）を拒否し、見た目が重複する効果識別子の混在を防ぐ。
  - `Model3dLayerEnvironmentPreset::from_str_key` は、制御文字や `\u{2028}`・`\u{2029}`・`\u{feff}` を含むキー（例: `"softbox\n"`・`"\tneon"`・`"\u{feff}softbox"`・`"\u{2028}daylight"`）で `None` を返し、大文字小文字や別名および通常半角空白のみのキーは引き続き認識する。

### S2: レイヤー仕様の数値境界・`-0.0` 正規化・オーバーフロー防御・Patch 非破壊

- **利用場面**: 文字・図形・変形・効果・3D モデル配置の仕様検証や部分更新（`apply_to`）に、境界ちょうどの値、境界外値、`NaN`・`±Inf`・`-0.0`、二乗オーバーフローや `f32` 変換オーバーフローを起こす極大値が渡される。
- **期待する観測結果**:
  - `TextLayerSpec::validate` は `font_size` `[4.0, 1000.0]`・`line_height` `[0.5, 5.0]`・`outline_width` `[0.0, 100.0]` の境界値を受け入れ、境界外・`NaN`・`±Inf` を拒否する。`TextLayerPatch::apply_to` は失敗時に元仕様を変更せず、成功時に `-0.0` を `+0.0` へ正規化し、`outline_color_hex` の保持（`None`）・消去（`Some(None)`）・置換検証（`Some(Some(...))`）を正しく扱う。
  - `ShapeLayerSpec::validate` は `stroke_width` `[0.0, 500.0]`・`corner_radius` `[0.0, 4096.0]`・`width_px`/`height_px` `[1, 16_384]` の境界値を受け入れ、境界外・`NaN`・`±Inf`・塗りと線双方未指定を拒否する。`ShapeLayerSpec::effective_height` は `ShapeKind::Line` かつ `height_px: None` で未検証の `stroke_width`（`Inf`・`NaN`・負値・`1e308`）が与えられても、有限かつ `[2.0, 500.0]` の安全な高さを返す（非有限・非正値は `2.0`、上限超過は `500.0`）。`ShapeLayerPatch::apply_to` は `x`/`y` の `Some` 指定が `[-32_768.0, 32_768.0]` の有限値であることを検証し、境界外・`NaN`・`±Inf` を拒否し、`stroke_width`/`corner_radius` の `-0.0` を `+0.0` へ正規化する。
  - `LayerTransform::validate` は `offset_x`/`offset_y` `[-32_768.0, 32_768.0]`・`scale_x`/`scale_y` `[0.01, 100.0]`・`rotation_deg` `[-3600.0, 3600.0]` の境界を受け入れ、境界外・`NaN`・`±Inf` を拒否する。`is_identity` は `-0.0` で `true`、`NaN`・`±Inf`・反転・拡縮・回転ありで `false` を返す。
  - `LayerEffectKind::validate` は `Blur`・`DropShadow`・`Stroke`・`RoundedMask` の全 4 変種で境界値を受け入れ、境界外・`NaN`・`±Inf`・不正色コードを拒否する。
  - `Model3dLayerSpec::validate` は、`camera_position` と `camera_target` の距離判定を `hypot` ベースでオーバーフロー安全に行い、一致または距離 `<= 1e-5` を拒否する。また `f32` 変換安全上限（`|v| <= 1e15`）を超える `position`・`rotation_deg`・`camera_position`・`camera_target`・`camera_roll_deg`、および退化・極小・極大オーバーフローの `key_light_direction`（`[0.0, 0.0, 0.0]`・`[1e-8, 0.0, 0.0]`・`[1e200, 0.0, 0.0]`）を拒否する。`scale` `(0.0, 1000.0]`・`camera_fov_y_deg` `[1.0, 175.0]`・`ambient_intensity`/`key_light_intensity` `[0.0, 10.0]`・`metallic`/`roughness`/`ground_shadow_opacity`/`ground_shadow_softness` `[0.0, 1.0]`・`environment_intensity`/`rim_light_intensity` `[0.0, 2.0]`・`supersample` `1 | 2` の境界を厳密に守る。`Model3dLayerPatch::apply_to` は失敗時に元仕様を変更せず、全数値項目の `-0.0` を `+0.0` へ正規化する。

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
  - 文字仕様では、空文字・空白のみ・`\u{feff}` のみ・危険制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を含む `text`（`\n`・`\r\n`・`\t` は許容）、制御文字全般・`\u{2028}`・`\u{2029}`・`\u{feff}`・空白のみの `font_family`、不正または制御文字混入の `color_hex` / `outline_color_hex`、`NaN`・`±Inf`・非正／負値・`f32` 上限超の `1e308` を拒否する。色形式は `parse_hex_rgba` と整合する `#RGB` / `#RRGGBB` / `#RRGGBBAA` を受け入れる。
  - 図形仕様では、塗りと線の双方未指定、不正または制御文字混入の `fill_hex` / `stroke_hex`、`NaN`・`±Inf`・負値・`1e308` の `stroke_width` / `corner_radius`、`0` または `16_385` の `width_px` / `height_px` を拒否し、`#RGB` / `#RRGGBB` / `#RRGGBBAA` と `[1, 16_384]` 寸法を受け入れる。
  - `VectorLayerSpec` は `Text`・`Shape` の双方および省略可能項目を欠いた JSON から `serde` 往復で一致する。

### S5: ベクター配置・行配置・文字塗りの数値安全・`-0.0`・決定性・後方互換

- **利用場面**: 極端な倍率組み合わせ（`1e20` と `1e-20` 等）・`-0.0` パラメータ・極大オフセットや回転角を含む `VectorPlacement`・`plan_text_lines`・`paint_text_layer` が呼び出される。
- **期待する観測結果**:
  - `VectorPlacement::new` は `scale_x = 1e20, scale_y = 1e-20` のような相殺倍率でも `f64` 行列式により有限な `mean_scale`（`≈ 1.0`）を保ち、`scale_x = 1e20, scale_y = 1e20` やゼロ・負・`NaN`・`1e-40` 倍率、`-0.0` 移動・回転、`offset_x = -1e35` / `1e40` でもパニックや `NaN` を出さず `mean_scale` と `map` が有限かつ `-0.0` を漏らさない。
  - `split_text_lines` は空文字・`\n`・`\r\n`・末尾改行・混在改行を正しく分割する。
  - `plan_text_lines` は空スライスで空結果を返し、左・中央・右揃えの位置順序を守り、`-0.0` 入力で `+0.0` を返し、`1e200`・`NaN`・`±Inf` 入力でも全行座標が有限に保たれる。
  - `paint_text_layer` は寸法ゼロ（`0x16`・`16x0`）およびカバレッジ長不一致を `Err(RenderError::InvalidRequest)` で拒否し、`-0.0` カバレッジで `-0.0` 画素値を出力せず、同一入力に対する再実行でビット一致の決定的な結果を返す。
  - 後方互換として、芯画素（`>= 0.5`）を持つ文字マスクに過大 `outline_width`（`1e20`・`f64::MAX`）を与えた際の縁取り塗り動作（既存 `photo_render_psd_qa_681_scenarios.rs` 契約）を維持し、不正色文字列は `parse_hex_rgba` のフォールバックで有限画素を描画する。

### S6: ベクター図形ラスタライズの有限過大線幅・ゼロ寸法・退化形状・決定性

- **利用場面**: `f32` に収まる有限な過大 `stroke_width`（`1e38` 等）や仕様上限超過（`501.0`）、明示ゼロ寸法（`width_px: Some(0)` / `height_px: Some(0)`）、`-0.0` 角丸、縦横 `Line`、塗り/線双方未指定、不正色コード、極端変形を伴う `render_shape_layer` が呼び出される。
- **期待する観測結果**:
  - `Rectangle`・`RoundedRect`・`Ellipse`・`Line`（`width_px: None, height_px: None`）の 4 種すべてにおいて、有限な過大 `stroke_width`（`501.0`・`1e10`・`1e38`）でキャンバス全面が塗りつぶされず、四隅は透明（`a == 0`）のまま全画素が有限に保たれる。対照として有効な `stroke_width = 4.0` では線が描かれ、上限値 `500.0` は有効な線として扱われる。
  - 明示ゼロ寸法（`width_px: Some(0)` または `height_px: Some(0)`）では、奇数寸法キャンバス（`15x15`）上でも中央に不要な点が残らず完全に透明なキャンバスを返す。
  - `corner_radius = -0.0` は `0.0` とビット一致し、出力の全画素チャンネルは有限かつ `-0.0` を含まない。
  - `Line` の縦長（`height_px > width_px`）・横長（`width_px > height_px`）・既定寸法、塗り・線双方未指定（全透明）、不正色コード（有限フォールバック）、極端変形（`scale_x = 1e10`・反転・回転）、および再実行時のビット一致決定性を確認する。

## 非機能・実行条件

- 公開 API および既存 `crates/shitateya-core/tests/` の結合シナリオ形式のみを用いて検証し、新規単体テストは追加しない。
- 全シナリオの実行時間は 15 秒未満に収める。
