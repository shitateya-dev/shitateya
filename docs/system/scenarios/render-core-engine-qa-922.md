# 描画・変形・効果・文字と図形・PSD 書き出しコアの境界値・異常値耐性（Issue #922）

## 対象と目的

制作者が静止画の編集・合成・色調調整・効果・変形・文字と図形の配置・レイヤー付き PSD 書き出しを行う際、極端な数値（`NaN`・`±Inf`・負値・`f32` 上限超過の有限 `f64`）・ゼロ寸法や寸法不一致・透明画素への不正 RGB 混入・薄い輪郭のみの文字マスクといった境界条件を与えても、色崩れ・意図しない全面塗りつぶし・透明部分の汚染・パニックが発生せず、受け入れられない指定は明確に拒否されることを保証する。

既存シナリオ（`photo-compositor-psd-qa-607.md` / `photo-render-psd-qa-681.md`）で既に担保されているマスク復元・透過縁・18種通常ブレンド往復・大座標ブラシ等は重複させず、今回監査で特定した未カバーの不具合・境界条件へ焦点を絞る。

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
  - `blend_separable_channel` が `NaN`・`+Inf`・`-Inf`・範囲外値を渡しても全18種で有限かつ `[0.0, 1.0]` に収まる。
  - `blend_non_separable_srgb` が `NaN`・`±Inf` を渡しても全4種で有限かつ `[0.0, 1.0]` に収まる。
  - `blend_linear_rgb` が `NaN`・`±Inf`・負値を渡しても全18種で有限かつ非負値に収まる（`Normal` は有限 HDR 値 `>= 0.0` を維持しつつ `NaN`・`-Inf` を `0.0`、`+Inf` を `1.0` へ正規化する）。

### S2: 合成・色調調整・マスク合成の寸法ゼロ・不一致・非有限値防御

- **利用場面**: ゼロ寸法キャンバス、`NaN` 不透明度、非有限調整値、寸法不一致の重ね合わせや調整マスク、`u32::MAX` 付近の切り抜き範囲が合成エンジンへ渡る。
- **期待する観測結果**:
  - `LinearCanvas::solid` / `from_decoded` / `color_card` / `fit_to_canvas` は幅または高さが `0` のときパニックせず `Err(RenderError::InvalidRequest)` を返す。
  - `composite_scene` と `composite_retouch_layers` はレイヤー不透明度が `NaN`・`±Inf` のとき `Err(RenderError::InvalidRequest)` を返す。
  - `apply_adjustment`（露出・コントラスト・ハイライト・シャドウ・彩度・色温度・ティント・シャープネス・ビネット）に `NaN`・`±Inf` や極大値を与えても全画素が有限のまま保たれ、通常値では従来どおり色調が変化する。
  - `blend_over` と `blend_adjustment_over` はキャンバス間またはマスク間の寸法が食い違っていてもパニックせず誤った行整列も行わず（元キャンバスを変更しない）、`NaN` 不透明度や `NaN` マスクアルファでも既存画素を壊さない。
  - `crop` は `x + width` または `y + height` が `u32::MAX` を超える境界で `Err(RenderError::InvalidRequest)` を返す。

### S3: レイヤー効果の透明画素汚染・非有限アルファ・退化寸法防御

- **利用場面**: 透明画素（`a == 0.0`）に `NaN` や `±Inf` の RGB が混入した画像、または `NaN` アルファ画素を含む画像に対し、ガウスぼかし・ドロップシャドウ・境界線・角丸切り抜き・アルファマスクを適用する。
- **期待する観測結果**:
  - `apply_gaussian_blur` を掛けても透明画素の `NaN` / `Inf` が隣接する不透明画素へ伝播せず、全画素が有限に保たれる。
  - `apply_drop_shadow` が `NaN` アルファ画素を含んでもパニックせず全画素が有限に保たれ、通常不透明図形では影が正しく落ちる。
  - `apply_stroke_border` が `NaN` アルファ画素をスキップして全画素が有限に保たれ、通常図形では内側の縁取りが描かれる。
  - `apply_rounded_mask_in_transform` は `local_width == 0` または `local_height == 0` を `Err(RenderError::InvalidRequest)` で拒否し、`NaN` アルファ画素を透明化して有限性を保つ。
  - `apply_alpha_mask` は `NaN` アルファ画素を透明化して全画素を有限に保つ。

### S4: 自由変形の `f32` オーバーフロー回転・極大移動・ゼロ倍率・非有限画素防御

- **利用場面**: `f64` では有限だが `f32` へ変換すると無限大になる極大回転角（`1e40`）・極大平行移動（`1e40`）、ゼロ／極小／`NaN` 倍率の逆写像、透明画素に `NaN`/`Inf` RGB を含む画像の変形を実行する。
- **期待する観測結果**:
  - `transform_layer_to_canvas` に `rotation_deg = 1e40` を渡しても全画素が有限に保たれ、`NaN` が一切発生しない。
  - `transform_layer_to_canvas` に `offset_x = 1e40`（および `rotation_deg = 90.0` の組み合わせ）を渡しても `Inf * 0.0` による `NaN` を出さず、完全に透明なキャンバスを返す。
  - `inverse_map_point` に `scale_x = 0.0` / `1e-50` / `NaN` や `rotation_deg = NaN` を渡してもゼロ除算や `NaN` を返さず有限でない外点 `(Inf, Inf)` を返す。
  - 透明画素に `NaN`/`Inf` RGB を含む画像を拡大・回転しても、隣接する不透明画素へ `NaN` が漏れない。

### S5: ベクター文字・図形の退化輪郭・負角丸・過大線幅・極大配置防御

- **利用場面**: ごく薄いアンチエイリアス画素（`0 < coverage < 0.5`）のみの文字マスクに巨大な縁取り幅を与える、非有限値を含む文字行配置やカバレッジを描画する、負または `NaN` の角丸半径・無限大や `1e308` の線幅で図形を描画する、極大回転角や極大移動量で配置する。
- **期待する観測結果**:
  - `>= 0.5` の芯画素を持たない薄い文字マスクに `outline_width = 1e7` または `f64::MAX` を渡しても、何もない領域を縁取り色で全面塗りつぶさない（対照群: `>= 0.5` の芯を持つ文字では縁取りが描かれる）。
  - `paint_text_layer` は `coverage` に `NaN` / `±Inf` が混ざっていても全画素が有限に保たれる。
  - `plan_text_lines` は非有限または `f32` オーバーフロー級の `font_size`・`line_height`・`ascent`・`descent`・`line_widths` を渡しても全行の座標が有限になる。
  - `render_shape_layer` で `corner_radius = -10.0` を渡した矩形は `corner_radius = 0.0` と完全一致し（外側へ膨張しない）、`corner_radius = NaN` も `0.0` として扱われる。
  - `render_shape_layer` で `stroke_width = f64::INFINITY` または `1e308` を渡してもキャンバス全面を塗りつぶさない（矩形・角丸矩形・楕円・線の4種）。
  - `VectorPlacement` に `rotation_deg = 1e40` や `offset_x = 1e40` / `NaN` を渡してもパニック・`NaN` を起こさない。

### S6: PSD 書き出しの異常入力拒否・バイナリ厳密整合・調整レイヤー非有限防御

- **利用場面**: 0 レイヤー・奇数寸法・日本語＋絵文字の長大レイヤー名（251バイト境界超過）を含む PSD 書き出し、調整レイヤー付き PSD 書き出し、および異常寸法・バッファ長不一致・座標オーバーフロー・レイヤー数上限超過の入力を行う。
- **期待する観測結果**:
  - 長大な日本語＋絵文字レイヤー名を含む PSD 書き出しで UTF-8 境界パニックが起きず、Pascal 文字列は 251 バイト以下かつ 4 バイト整列、`luni` は元の UTF-16BE 全文を保持し、ファイル末尾まで 1 バイトの過不足なく一致する。
  - 調整レイヤーのマスク・非表示・不透明度 0 を含む PSD 書き出しで合成画素と個別レイヤー画素がすべて有限かつ非表示からの漏出がない。
  - `width`/`height` が `0` または `30_001`、バッファ長不一致、`top + height` / `left + width` の `i32` オーバーフロー、レイヤー数上限（`32_767`）超過がすべて `Err(RenderError::InvalidRequest)` で拒否される。

## 非機能・実行条件

- 既存 `crates/shitateya-core/tests/photo_compositor_psd_qa_607_scenarios.rs` および `photo_render_psd_qa_681_scenarios.rs` と同一パス上の公開 API のみを用いて検証し、新規単体テストは追加しない。
- 全シナリオの実行時間は 15 秒未満に収める。
