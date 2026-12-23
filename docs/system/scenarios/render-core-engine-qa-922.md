# 描画・変形・効果・文字と図形・PSD 書き出しコアの境界値・異常値耐性（Issue #922）

## 対象と目的

制作者が静止画の編集・合成・色調調整・効果・変形・文字と図形の配置・レイヤー付き PSD 書き出しを行う際、極端な数値（`NaN`・`±Inf`・負値・`f32` 上限超過の有限 `f64`）・ゼロ寸法や寸法不一致・透明画素への不正 RGB 混入・薄い輪郭のみの文字マスクといった境界条件を与えても、色崩れ・意図しない全面塗りつぶし・透明部分の汚染・パニックが発生せず、受け入れられない指定は明確に拒否されることを保証する。

既存シナリオ（`photo-compositor-psd-qa-607.md` / `photo-render-psd-qa-681.md`）で既に担保されているマスク復元・透過縁・18種通常ブレンド往復・長大日本語＋絵文字レイヤー名の Pascal/`luni` 往復・0 レイヤー奇数寸法・大座標ブラシ等は重複させず、今回監査で特定した未カバーの不具合・境界条件へ焦点を絞る。

## 対象モジュール

- `crates/shitateya-core/src/features/render/domain/blend_modes.rs`
- `crates/shitateya-core/src/features/render/domain/compositor.rs`
- `crates/shitateya-core/src/features/render/domain/effects.rs`
- `crates/shitateya-core/src/features/render/domain/vector_layer.rs`
- `crates/shitateya-core/src/features/render/domain/psd_writer.rs`
- `crates/shitateya-core/src/features/render/domain/transform.rs`

## シナリオ一覧

### S1: 全18種ブレンドモードの非有限値（`NaN`・`±Inf`・負値）耐性

- **利用場面**: 合成・色調処理の途中で非有限値や負値を含む色チャンネルが全18種（分離型14種・非分離型4種・通常合成）のブレンド関数へ渡る。
- **期待する観測結果**:
  - `(NaN, 0.5)`・`(0.5, NaN)`・`(NaN, NaN)`・`(+Inf, -Inf)`・`(-Inf, +Inf)`・`(-2.0, 2.0)` といった両引数の組み合わせを全18種へ与えても、`blend_separable_channel` と `blend_non_separable_srgb`（非分離4種）は常に有限かつ `[0.0, 1.0]` に収まる。
  - `blend_linear_rgb` は同じ極端入力の組み合わせで全18種が有限かつ非負値に収まる（`Normal` は有限 HDR 値 `>= 0.0` を維持しつつ `NaN`・`-Inf` を `0.0`、`+Inf` を `1.0` へ正規化する）。

### S2: 合成・色調調整・マスク合成の寸法ゼロ・不一致・非有限値防御

- **利用場面**: ゼロ寸法キャンバス、非有限不透明度（`visible: false` を含む）、非有限または極大調整値（黒画素・透明 `NaN` RGB 隣接画素を含む）、寸法不一致の重ね合わせや調整マスク、`u32::MAX` 付近の切り抜き範囲が合成エンジンへ渡る。
- **期待する観測結果**:
  - `LinearCanvas::solid` / `from_decoded` / `from_pixels` / `color_card` / `fit_to_canvas` は幅または高さが `0` のときパニックせず `Err(RenderError::InvalidRequest)` を返す。
  - `composite_scene` と `composite_retouch_layers` はレイヤー不透明度が `NaN`・`+Inf`・`-Inf` のとき、`visible: false` の場合も含め `Err(RenderError::InvalidRequest)` を返す（不透明度チェックを `visible` / `<= 0.0` 早期スキップより先に行う）。
  - `apply_adjustment`（露出・コントラスト・ハイライト・シャドウ・彩度・色温度・ティント・シャープネス・ビネット）に `NaN`・`+Inf`・`-Inf` や極大値（例: `exposure = 200.0` / `vignette = 100.0`）を **黒画素 `(0.0, 0.0, 0.0, 1.0)`** および不透明画素へ与えても `0.0 * Inf = NaN` 等を起こさず全画素が有限に保たれ、`sharpness > 0` 時に透明画素（`a == 0.0`）へ混入した `NaN` / `Inf` RGB が隣接する不透明画素へ伝播しない（隣接不透明画素は有限かつ非ゼロアルファを維持する）。通常値では従来どおり色調が変化する。
  - `blend_over` と `blend_adjustment_over` はキャンバス間またはマスク間の寸法が食い違っていてもパニックせず誤った行整列も行わず（元キャンバスを変更しない）、`NaN` 不透明度や `NaN` マスクアルファでも既存画素を壊さない。
  - `crop` は `x + width` または `y + height` が `u32::MAX` を超える境界で `Err(RenderError::InvalidRequest)` を返す（`checked_add` 化の回帰確認）。

### S3: レイヤー効果の透明画素汚染・非有限アルファ・退化寸法防御

- **利用場面**: 透明画素（`a == 0.0`）に `NaN` や `±Inf` の RGB が混入した画像、または `NaN` アルファ画素を含む画像に対し、ガウスぼかし・ドロップシャドウ・境界線・角丸切り抜き・アルファマスクを適用する。
- **期待する観測結果**:
  - `apply_gaussian_blur` を掛けても透明画素の `NaN` / `Inf` が隣接する不透明画素へ伝播せず、全画素が有限かつ隣接不透明画素は非ゼロアルファを維持する。
  - `apply_drop_shadow` が `NaN` アルファ画素を含んでもパニックせず全画素が有限に保たれ（`NaN` アルファは透明扱い）、通常不透明図形では影が正しく落ちる。
  - `apply_stroke_border` が `NaN` アルファ画素を `LinearRgba::TRANSPARENT` へ正規化して全画素を有限に保ち、通常図形では内側の縁取りが描かれる。
  - `apply_rounded_mask_in_transform` は `radius_px == 0.0` の場合を含め `local_width == 0` または `local_height == 0` を `Err(RenderError::InvalidRequest)` で拒否し、`radius_px > 0.0` では `NaN` アルファ画素を `LinearRgba::TRANSPARENT` へ正規化して全画素を有限に保つ（通常図形の四隅は透明・中央は不透明）。
  - `apply_alpha_mask` は `NaN` アルファ画素を `LinearRgba::TRANSPARENT` へ正規化して全画素を有限に保つ。

### S4: 自由変形の `f32` オーバーフロー回転・極大移動・ゼロ倍率・非有限画素防御

- **利用場面**: `f64` では有限だが `f32` へ変換すると無限大になる極大回転角（`1e40`）・極大平行移動（`1e40`）、ゼロ／極小／`NaN` 倍率の逆写像、透明画素に `NaN`/`Inf` RGB を含む画像の変形を実行する。
- **期待する観測結果**:
  - `transform_layer_to_canvas` に `rotation_deg = 1e40` を渡しても全画素が有限に保たれ、`NaN` が一切発生せず、対照として中心画素が不透明を保つ。
  - `transform_layer_to_canvas` に `offset_x = 1e40` / `offset_y = 1e40` を `rotation_deg = 0.0`（`sin == 0.0` で `-Inf * 0.0 = NaN` を誘発する条件）および `rotation_deg = 90.0` の双方で組み合わせても `NaN` を出さず、完全に透明なキャンバスを返す。
  - `inverse_map_point` に `scale_x`・`scale_y` それぞれの `0.0` / `1e-50` / `NaN`、`rotation_deg = 1e40` / `NaN`、`offset_x = 1e40` を渡してもゼロ除算や `NaN` を返さず有限でない外点 `(Inf, Inf)` を返す（`rotation_deg = 1e40` のみで有効倍率・有効移動の場合は有限な座標を返す）。
  - 透明画素に `NaN`/`Inf` RGB を含む画像を拡大・回転しても、隣接する不透明画素へ `NaN` が漏れず、不透明画素は非ゼロアルファと有限色を維持する。

### S5: ベクター文字・図形の退化輪郭・負角丸・過大線幅・極大配置防御

- **利用場面**: ごく薄いアンチエイリアス画素（`0 < coverage < 0.5`）のみの文字マスクに巨大な縁取り幅を与える、非有限値を含む文字行配置やカバレッジを描画する、負または `NaN` の角丸半径・無限大や `1e308` の線幅で図形を描画する、極大回転角や極大移動量で配置する。
- **期待する観測結果**:
  - `>= 0.5` の芯画素を持たない薄い文字マスクに `outline_width = 1e7` または `f64::MAX` を渡しても、何もない領域を縁取り色で全面塗りつぶさない（対照群: `>= 0.5` の芯を持つ文字では縁取りが描かれる）。
  - `paint_text_layer` は `coverage` に `NaN` / `±Inf` が混在するケース、および `color_hex = "#ff000000"`（アルファ `0`）× `coverage = +Inf` のケースでも全画素が有限に保たれる。
  - `plan_text_lines` は非有限または `f32` オーバーフロー級の `font_size`・`line_height`・`ascent`・`descent`・`line_widths` を渡しても全行の座標が有限になる。
  - `render_shape_layer` で `ShapeKindSpec::RoundedRect` に `corner_radius = -10.0` および `corner_radius = NaN` を渡した矩形は、`corner_radius = 0.0` の矩形と完全一致する（外側へ膨張せず、`NaN` で最大角丸へ化けない）。
  - `render_shape_layer` で `stroke_hex: Some("#ff0000")` かつ `stroke_width = f64::INFINITY` または `1e308` を渡してもキャンバス全面を塗りつぶさない（`Rectangle` / `RoundedRect` / `Ellipse` / `Line` の4種。`Line` は `width_px: None, height_px: None` で検証）。
  - `VectorPlacement` に `rotation_deg = 1e40` や `offset_x = 1e40` / `NaN` を渡した際、`mean_scale().is_finite()` が真であり、`render_shape_layer` および `paint_text_layer`（`outline_width > 0.0`）がパニック・`NaN` を起こさない。

### S6: PSD 書き出しの異常入力拒否と調整レイヤーマスクの実値整合

- **利用場面**: 調整レイヤーにマスク・非表示・不透明度 0 が付いた状態での PSD 書き出し、および異常寸法・バッファ長不一致・座標オーバーフロー・レイヤー数上限超過の入力を行う（長大日本語＋絵文字レイヤー名の Pascal/`luni`/EOF 往復や 0 レイヤー奇数寸法は既存 `photo_render_psd_qa_681_scenarios.rs` で担保済みのため、本シナリオでは新規境界に絞る）。
- **期待する観測結果**:
  - 調整レイヤーにマスクを付けた PSD 書き出しで、`PsdExportLayer` のマスク内画素は `composite_retouch_layers` と一致する調整後色・`a == 255`、マスク外画素は `a == 0` となる（`u8` の「有限性」のような自明条件ではなく実値比較で検証する）。
  - 非表示および不透明度 0 の調整レイヤーを含む PSD 書き出しで、`flattened_rgba8` が背景色と完全一致し（非表示／不透明度 0 からの漏出ゼロ）、かつ個別レイヤーの非表示フラグ／不透明度値が厳密に保持される。
  - `export_psd_bytes` において、`width`/`height` が `0` または `30_001`、キャンバス／レイヤーのバッファ長不一致、`top + height` / `left + width` の `i32` オーバーフロー、レイヤー数上限（`32_767`）超過がすべて `Err(RenderError::InvalidRequest)` で拒否される。

## 非機能・実行条件

- 既存 `crates/shitateya-core/tests/photo_compositor_psd_qa_607_scenarios.rs` および `photo_render_psd_qa_681_scenarios.rs` と同一パス上の公開 API のみを用いて検証し、新規単体テストは追加しない。
- 全シナリオの実行時間は 15 秒未満に収める。
