# レイヤー合成と画像フィルターの極端値・異常値・境界整合耐性（Issue #1151）

## 対象と目的

写真や広告バナーの編集担当者が、複数レイヤーのブレンド合成・不透明度・マスク・色調調整・シャープネス・ぼかし・ドロップシャドウ・境界線・角丸マスク・アルファマスクを操作する場面において、極端な有限値（`f32::MAX` 級 HDR 画素・`f64` 極大座標・極大オフセット・巨大輝度マスク寸法）・範囲外や非有限の設定値（`NaN`・`±Inf`・`-0.0`・範囲外不透明度・過大キャンバス寸法）・空または不透明度ゼロのマスクストロークが混入しても、明るい画素の真っ黒化・`1.0` への意図しない潰れ・調整レイヤーの全面消失・インデックス範囲外パニック・メモリ過剰確保や異常終了を起こさず、通常の合成・フィルター結果が退行しないことを保証する。

既存シナリオ（`photo-compositor-psd-qa-607.md`・`photo-render-psd-qa-681.md`・`render-core-engine-qa-922.md`）で既に担保されているマスク復元・透過縁・18種通常ブレンド往復・ゼロ寸法拒否・透明画素の `NaN`/`Inf` RGB 遮断・非有限不透明度拒否・寸法不一致無変更等は重複させず、今回全行精査で特定した未カバーの不具合・境界条件へ焦点を絞る。

## 対象モジュール

- `crates/shitateya-core/src/features/render/domain/compositor.rs`
- `crates/shitateya-core/src/features/render/domain/effects.rs`

## ボーイスカウト整理要否の判断

不要。両ファイルは単一ドメイン内の責務が明確でアーキテクチャ依存境界違反もないため、構造変更（ファイル分割・層移動等）は行わず、対象 2 ファイル内の数値安全・境界検証・メモリオーバーフロー防御の局所修正のみを実施する。

## シナリオ一覧

### S1: 極大有限 HDR 画素に対するシャープネスとブレンド合成の真っ黒化・オーバーフロー防止

- **利用場面**: 明るい HDR 領域（`r/g/b = 1e38` や `f32::MAX` などの有限高輝度値）を含む画像に対し、シャープネス（アンシャープマスク）を伴う色調調整や通常合成の重ね合わせを適用する。
- **期待する観測結果（修正前 Fail → 修正後 Pass）**:
  - `LinearCanvas::apply_adjustment` で `sharpness > 0.0` を全画素 `r = 1e38`（均一高輝度）の不透明キャンバスに適用しても、`f32` 加重和オーバーフロー（`+Inf` → `-Inf` → `0.0`）による真っ黒化を起こさず、全画素が有限かつ高輝度（`r >= 5e37`、かつ `a == 1.0`）を維持する。また、中心 `r = f32::MAX`・周囲 `0.0` の場合も真っ黒化や `1.0` への崩落を起こさず `r >= 1e37` を維持する。
  - `LinearCanvas::blend_over`（`RenderBlendMode::Normal`）で `dst` と `src` がともに `r = f32::MAX` かつ修正前に `f32` 中間オーバーフローで `1.0` へ潰れるアルファ組（`(da = 0.01, sa = 0.5)`・`(da = 0.02, sa = 0.5)`・`(da = 0.01, sa = 0.06)`）のとき、中間計算を倍精度で保持し、結果が `r.is_finite() && r >= 1e37` となること（`r >= 1.0` や `to_rgba8()[0] == 255` は `+Inf` 潰れの `1.0` でも通過する偽グリーンのため使わない）。
  - 対照として、通常の sRGB 範囲（例: `[120, 180, 220, 255]`）のシャープネス適用・ブレンド合成結果は退行しない。

### S2: 合成入口での範囲外不透明度・過大キャンバス寸法の拒否、調整合成の透過正規化、負ゼロ正規化

- **利用場面**: `composite_scene` / `composite_retouch_layers` を直接呼び出す経路に、範囲外有限不透明度（`< 0.0` や `> 1.0`、`visible: false` を含む）や `16_384` を超える巨大キャンバス寸法が渡される。また `blend_adjustment_over` に非有限・範囲外アルファを含むキャンバスが、`clamp_unit` や演算経路に `-0.0` が渡される。
- **期待する観測結果**:
  - `composite_scene` と `composite_retouch_layers` は、レイヤー不透明度が `-0.1`・`1.01`・`2.0` のように `[0.0, 1.0]` を外れるとき、`visible: false` の場合も含め `Err(RenderError::InvalidRequest)` を返す（`RenderRequest::validate` 等と一貫）。なお `-0.0` は `0.0` 相当として受け入れ、`0.0` 同様にスキップされる。
  - `composite_scene` と `composite_retouch_layers` は、キャンバス幅または高さが `16_385` 以上（例: `16_385 x 1`、`100_000 x 100_000`）のとき、メモリ確保を試みず即座に `Err(RenderError::InvalidRequest)` を返す（`checked_pixel_count` 自体は PSD 書き出し上限 `30_000` 等を阻害しないよう `size_of::<LinearRgba>()` の `usize` オーバーフロー防御のみ追加する）。
  - `blend_adjustment_over` は寸法一致かつ `opacity > 0.0` のとき、`dst.a` が `NaN`・`+Inf`・`-Inf` の画素を `LinearRgba::TRANSPARENT` へ正規化し、有限 `dst.a > 1.0` を `1.0` へクランプし、有限 `dst.a < 0.0`（および `-0.0`）は `0.0` へ正規化する（寸法不一致や `opacity <= 0.0` の早期 return は従来どおり無変更）。
  - 演算が実行される経路の `clamp_unit`・`sanitize_channel`・`sanitize_nonneg` は `-0.0` を `+0.0`（`to_bits() == 0.0_f32.to_bits()`）へ正規化する（早期 return の無変更 fast path は既存契約どおり対象外）。
  - 対照として、有効範囲の不透明度（`0.0`, `0.5`, `1.0`）および有効寸法（`16x16`）での通常合成結果は退行しない。

### S3: 調整レイヤーの空・ゼロ不透明度マスク効果による全面消失防止と不正マスクストローク拒否

- **利用場面**: 調整レイヤー（`is_adjustment: true`）に `mask_inverted: true` を設定した状態で、`LayerEffectSpec::BrushStroke` に点列が空の `MaskHide` / `MaskReveal` や `opacity == 0.0`（または `<= 1e-6`）の `MaskHide` / `MaskReveal` が混入する、あるいは `brush_strokes` / `base.effects` に `opacity == NaN` や負の `radius_px`（例: `radius_px == -5.0`）等の不正なマスクストロークが含まれる。
- **期待する観測結果（修正前 Fail → 修正後 Pass）**:
  - `mask_inverted: true` の調整レイヤーに、点列が空または `opacity == 0.0` の `LayerEffectSpec::BrushStroke(MaskHide | MaskReveal)` のみを置いた場合、未描画の全画面 `1.0` マスクを生成・反転して調整レイヤー全体を消してしまわず、マスク未設定時と同じ調整結果が出力される（`brush_strokes` 側と一貫）。
  - `is_adjustment: true` のレイヤーにおいて、`brush_strokes` または `base.effects` に不正な `MaskHide` / `MaskReveal` ストローク（例: `opacity == f32::NAN` や `radius_px == -5.0`、点列空・`opacity == 0.0`・`mask_disabled: true` でも不正パラメータを持つケース）が含まれる場合、サイレントに無視せず `Err(RenderError::InvalidRequest)` を返す。
  - 対照として、有効な `MaskHide` ストロークと `mask_inverted: true` を組み合わせた調整レイヤーでは、塗った領域のみ調整が掛かり未塗布領域は元色が維持される。

### S4: アルファマスク（線形グラデーション・矩形・輝度バッファ）の極大座標オーバーフロー・範囲外パニック防止

- **利用場面**: 編集や外部 JSON 取り込みで、極大な有限座標を持つ `LinearGradient`（例: `start_x = -1e308, end_x = 1e308`、および差は有限だが `dx.hypot(dy)` が `+Inf` に溢れる `start_x = -8e307, start_y = -8e307, end_x = 8e307, end_y = 8e307`、さらに有効な極大スパン `start_x = 0.0, end_x = 1e200` / `start_x = -1e307, end_x = 1e307`）や `Rect`（極大 `x`・`width`・`feather`）、あるいは `f32` の整数精度上限（`2^24`）を超える幅の `LuminanceBuffer` が検証・評価される。
- **期待する観測結果**:
  - `AlphaMaskSpec::LinearGradient::validate` は `end_x - start_x`・`end_y - start_y`・`dx.hypot(dy)` のいずれかが非有限（オーバーフロー）になる座標組を `Err(RenderError::InvalidRequest)` で拒否する（`dx * dx + dy * dy` の `Inf` すり抜けによる全面 `1.0` 化を防止）。また、有効な極大スパン（`start_x = 0.0, end_x = 1e200` および `start_x = -1e307, end_x = 1e307`）はパニック・`NaN` なく有限な `[0.0, 1.0]` の結果を返す。
  - `AlphaMaskSpec::Rect` に極大有限値を与えてもオーバーフローせず有限かつ期待したアルファを返す:
    - `x = 0.0, y = 0.0, width = f64::MAX, height = f64::MAX, feather = 0.0`: 全画素が内側のため不透明維持（`a == 1.0`）。
    - `x = 0.0, y = 0.0, width = f64::MAX, height = f64::MAX, feather = f64::MAX`: 境界付近で `t = 0.5` 相当の有限中間値（`0.4 < a < 0.6`）。
    - `x = 1e308, y = 0.0, width = 1e308, height = 1.0, feather = 0.0`: 全画素が外側のため完全透明（`a == 0.0`）、`invert: true` で完全不透明（`a == 1.0`）。
  - `AlphaMaskSpec::LuminanceBuffer` で `width = 16_777_220, height = 1`（`2^24 + 4`、`luma8` 約 16 MB）かつ `nx = 1.0_f32` の境界は、キャンバス幅 `>= 16_777_216` が必要なため `effects.rs` 内 `#[cfg(test)]` から `evaluate_mask_factor` を直接呼び出して検証し、`(width - 1) as f32` の切り上げ丸めによるインデックス範囲外パニックを起こさず有限な `[0.0, 1.0]` を返すことを確認する。
  - 対照として、通常の `LinearGradient`（左 `1.0` → 右 `0.0`）・`Rect`（中央不透明・外側透明）・`LuminanceBuffer`（黒透明・白不透明）および `invert: true` の動作は退行しない。

### S5: 境界線・角丸マスク・ドロップシャドウ・ガウスカーネルの透過クランプ・極端変形・退化カーネル防御

- **利用場面**: 有限値だが `1.0` を超えるアルファ（`px.a = 5.0`）を持つ画像への境界線適用、極大平行移動（`offset_x = 1e38`）を伴う自由変形下の角丸マスク、極大オフセット・最大ぼかし半径・完全透明色のドロップシャドウ、極小 `sigma`（`1e-25`）のガウスカーネル生成、通常寸法での各効果の合成を実行する。
- **期待する観測結果**:
  - **（修正前 Fail → 修正後 Pass）** `apply_stroke_border` に有限だが `1.0` を超えるアルファ（`px.a = 5.0`）を含む画素を渡した場合、縁取りあり画素・縁取りなし（`coverage <= 1e-6`）生存画素の双方で `px.a` が `[0.0, 1.0]` にクランプされ、他の効果と透過整合が保たれる。
  - **（回帰ガード・既存防御明示化）** `apply_rounded_mask_in_transform` に `offset_x = 1e38` の変形（逆写像が `(Inf, Inf)` を返す条件）を与えた場合、法線 `NaN` を経ずにキャンバス全画素が `LinearRgba::TRANSPARENT` となり `all_pixels_finite()` が真となる。
  - **（回帰ガード）** `apply_drop_shadow` に許容上限の極端オフセット（`offset_x = 4096.0, offset_y = -4096.0`）・`blur_radius = 256.0`・完全透明色（`"#00000000"`）を与えても、パニック・全画素破損を起こさず有限かつ元図形を維持する。
  - **（回帰ガード・モジュール内検証）** `effects.rs` 内 `#[cfg(test)]` で `build_gaussian_kernel(1e-25)` が `NaN` を含まない単位カーネル `[1.0]` を返すことを確認する。
  - 対照として、通常の `apply_gaussian_blur`・`apply_drop_shadow`・`apply_stroke_border`・`apply_rounded_mask_in_transform` の結果（エッジ・影・縁取り・角丸）は退行しない。

## 非機能・実行条件

- 公開 API・`serde` 表現（フィールド名・タグ名・既定値）を一切変更しない。
- 公開契約ベースのシナリオテストは `crates/shitateya-core/tests/compositor_effects_qa_1151_scenarios.rs` に置き、修正前は S1〜S5 の必須修正項目が期待した理由で失敗し、修正後は全件通過することを実端末で確認する。
- 非公開関数（`evaluate_mask_factor` の `nx = 1.0` 境界、`build_gaussian_kernel(1e-25)`、`clamp_unit(-0.0)` 等）の直接検証のみ `compositor.rs` / `effects.rs` 内 `#[cfg(test)]` に最小限配置する。
- `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、および既存関連テスト全件の通過を維持する。
- `Cargo.lock` に差分を残さない。
