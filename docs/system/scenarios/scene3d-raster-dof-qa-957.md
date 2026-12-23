# 利用者シナリオ: 3D 描画・スタジオ照明・接地影・被写界深度の境界安全性と描画精度の保証（Issue #957）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**: `crates/shitateya-core/src/features/scene3d/domain/` 配下の `rasterizer.rs`・`studio_lighting.rs`・`dof.rs` の 3 ファイルのみ。
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 3 ファイルはいずれも純粋ドメイン計算であり、外部 I/O・アダプタ・他 feature への依存がなく、クリーンアーキテクチャ境界を満たしている。
  - 検出した不具合はすべて各モジュール内部の境界チェック・数値計算・メモリ確保チェックに閉じており、ファイル分割・層移動・公開契約変更を伴わない。
  - 既存のオープン PR（#949: `parsers.rs`, `mesh.rs`, `math.rs`, `scene.rs`, `animation.rs`、#934: `adapters/mod.rs`）と一切重複しない。
  - 既存の `scene3d` 回帰テスト群はすべて保持し、Issue #957 専用の結合シナリオテスト（`crates/shitateya-core/tests/scene3d_raster_dof_qa_957_scenarios.rs`）を新規追加する。

## 登場人物と目的

- **利用者**: 3D モデルを写真・動画へ合成して商品紹介や映像演出を制作するクリエイター（および Shitateya の描画・照明・被写界深度 API を直接利用する上位レイヤー）。
- **目的**: 極端な解像度・配置・奥行き・光・材質パラメータや不整合なバッファが与えられても、パニック・異常終了・影の消失・偽のぼかし拡散・奥行き精度停滞・不自然な輝度発散を起こさず、既存の正常な見た目と高速性能を保ったまま予測どおりの結果または明確なエラーが得られること。

## 共通前提と検証原則

- **非破壊・後方互換**:
  - 既存の `audio_dsp_scene3d_qa_609_scenarios`・`scene3d_engine_qa_727_scenarios`・`scene3d_studio_lighting_456_scenarios`・`scene3d_dof_camcut_463_scenarios`・`scene3d_scenarios` 等が検証するすべての契約を維持する。
  - とくに `ndc_z_to_camera_distance(0.5, 1e25, 2e25)` が `f32::INFINITY` を返す契約、および `apply_depth_of_field_rgba` が不正な `near`/`far` で無変更リターンする契約を厳守する。
- **非空虚・実値検証**:
  - 異常値の拒否／早期終了だけでなく、正常系との実値比較・画素差分・輝度・アルファ値・接地影の可視性・広い面での奥行き前後関係（Z-order）・被写界深度のピント面保持とボケ拡散を必ず定量検証する。
  - テストは外部通信なし・実 FFmpeg 不要・数秒で完結する高速な結合シナリオで構成する。

---

## シナリオ 1: ソフトウェアラスタライザの境界保護・クリッピング安定性・奥行き精度（クローズ条件 1・2）

1. **バッファ確保と合成の長さ保護**:
   - `RgbaImageBuffer::new_transparent` に乗算オーバーフローを起こす極大寸法（例: `u32::MAX, u32::MAX`）を渡した際、サイレントに小さなバッファへラップせず明示的なパニックで停止すること（`std::panic::catch_unwind` で確認）。
   - `composite_rgba_over` に同じ `width`/`height` ながら `pixels.len()` が不足／超過したバッファを渡した際、暗黙に切り詰めず `Scene3DError::RenderError` を返すこと。
   - **正の対照**: 正常寸法・一致長さの透過合成では、従来どおり Porter-Duff `source-over` の期待 RGBA 値（`Premultiplied` / `Straight` 両方）が得られること。
2. **極大反対符号の頂点を含む三角形のクリッピング**:
   - ニア平面〜フラスタム境界を跨ぎ、互いに反対符号の極大座標（例: `x = -1e38` と `x = +1e38` のように `f32` で `d_cur - d_next` や `next - cur` が `Inf` に溢れる幅）を持つ正面三角形が、交点脱落で消滅せず画面内に連続した不透明画素を描画すること。
   - カメラ後方の三角形は引き続き描画されず（`opaque_pixel_count == 0`）、`NaN` 頂点・非有限材質（`metallic` / `roughness` / `base_color.a` / `emissive_factor`）が混入しても共存する正常な三角形を壊さず全出力が有限・期待色となること。
3. **非有限な照明パラメータの防御**:
   - `LightingRig` に `ambient.intensity`・`directional.intensity`・`directional.direction`・`point.intensity`・`point.range`・`environment_intensity`・`rim_light_intensity` の非有限値（`NaN` / `Inf`）や非正値が混入しても（内部経路や非検証データ経由を想定）、`NaN` が伝播して描画結果が黒抜けせず、正常な有効光源・環境光が機能すること。
   - **正の対照**: `render_single_mesh_into` 経由で `LightingRig::validate()` が従来どおり不正値を `Err(Scene3DError::InvalidConfig(_))` で拒否し続けること。
4. **広い斜め面における奥行き精度（Z-order 保持）**:
   - 大きな出力幅（例: `1200x48` 程度の横長ターゲット）に、画面左から右へわずかな奥行き勾配で横切る背面三角形と、右端・中央付近でわずかに手前に位置する前面三角形を重ねて描画した際、`f32` 増分加算の精度停滞（ULP 打ち切り）によって前面・背面が逆転したりしま模様に抜けたりせず、手前側が確実に手前の色で描かれること。
   - **確認条件**: 左側（背面が前）と右側（前面が前）の双方で期待色の画素が欠けずに観測されること。
5. **材質・背景・透過の回帰**:
   - `BackgroundMode::Transparent` / `Solid` / `VerticalGradient` × `AlphaMode::Straight` / `Premultiplied` × `supersample` `1` / `2` で、`NaN` 由来の黒抜けや透明領域への色漏れがなく、不透明オブジェクトと半透明オブジェクト（`AlphaMode3D::Blend`）・マスク（`AlphaMode3D::Mask`）が正常に描画されること。

---

## シナリオ 2: スタジオ照明・環境光・接地影の数値健全性と境界保護（クローズ条件 1・2）

1. **接地影投影境界の整数オーバーフロー・符号反転防止**:
   - `PreparedGroundShadow::build` に、投影後座標が `i32::MAX` を超える極端なフットプリント（カメラのニア面直前まで広がる大きな範囲や `±1e10` 規模の座標）を渡しても、debug ビルドでオーバーフローパニックせず、release ビルドで `x1`/`y1` が `0` へラップして影が丸ごと消滅することもなく、画面内の接地影領域（`screen_min_x < screen_max_x`, `screen_min_y < screen_max_y`）および有効なアルファ値 `[0.0, 0.92]` が得られること。
2. **極端なフットプリントと不正カメラ姿勢の防御**:
   - `fp.min = (1e38, 0.0, 1e38), fp.max = (1e38, 1.0, 1e38)` や `min = (-1e38, 0.0, -1e38), max = (1e38, 1.0, 1e38)`、反転した `min > max`、非有限な `camera.target` / `camera.up` / `camera.roll_deg` を渡しても、オーバーフロー由来の `Inf` / `NaN` 影や全面真っ黒影にならないこと（不正カメラ姿勢は `None` を返す）。
   - `sample_shadow_alpha` に極端なスクリーン座標や `NaN`/`Inf` を渡しても常に有限かつ `[0.0, 0.92]` を返すこと。
3. **透過合成バッファの境界保護**:
   - `PreparedGroundShadow::composite_under_transparent_rgba` に `width == 0` や画素長が不足する短いスライスを渡しても、配列外アクセスでパニックせず安全に処理（または不足行をスキップ）すること。
   - **正の対照**: 正常サイズの透過バッファに対して `Premultiplied` / `Straight` 両方でモデル直下に柔らかい接地影（`0 < alpha < 255`）が合成され、モデル外縁の遠方は完全透過（`alpha == 0`）を保つこと。
4. **未正規化・ゼロ長・極大法線と強度の防御**:
   - `sample_studio_environment_irradiance` と `evaluate_studio_rim_and_fill` に未正規化法線（例: `(10.0, 0.0, 0.0)` や `(1e38, 0.0, 0.0)`）やゼロ長法線・極大 `rim_intensity`（例: `100.0`）を渡しても、単位法線入力と一致する有界・有限な結果（または安全な既定軸結果）を返し、放射輝度が異常膨張・`Inf` 化しないこと。
   - **正の対照**: 4 つのスタジオ環境プリセット（`StudioSoftbox`, `WarmSunset`, `CyberNeon`, `NaturalDaylight`）の通常入力では、互いに異なる有意な非ゼロ輝度が得られること。

---

## シナリオ 3: 被写界深度（DoF / ボケ）の境界保護・奥行き安全性・品質保持（クローズ条件 1・2）

1. **バッファ寸法乗算オーバーフローと空領域の早期終了**:
   - `apply_depth_of_field_rgba` に乗算オーバーフローを起こす極大 `(width, height)`（例: `u32::MAX, u32::MAX` や `u32::MAX, 2`）、`0x0`、不足バッファ長、および空または逆転した `active_rect`（例: `(10, 10, 5, 5)` や `(20, 10, 0, 10)`）を渡しても、パニック・異常確保を起こさず出力バッファを無変更のまま早期リターンすること。
2. **奥行き逆変換（`ndc_z_to_camera_distance`）の負値遮断と精度保持**:
   - 負の `ndc_z`（例: `-0.5`, `-1e-3`, `-f32::MAX`）は `near` へクランプされず無効奥行きとして `f32::INFINITY` を返すこと。
   - `near` と `far` の差が大きい通常有効範囲（例: `near = 0.01, far = 10000.0`）の奥行き逆変換で、倍精度計算により `far` 付近でも単調増加かつ有限な実距離が得られること。
   - 既存の契約どおり、`near <= 0.0`・`far <= near`・非有限・`!(far * near).is_finite()`（例: `1e25, 2e25`）では `f32::INFINITY` を返すこと。
3. **錯乱円（`compute_coc_px`）と自動ピント距離（`resolve_focus_distance`）の境界保護**:
   - `compute_coc_px` が非正の `linear_depth`（`0.0`, `-5.0`）・非正の `focus_distance`・非正の `focus_range` で `0.0` を返し、過大な `blur_radius`（例: `1e30`）を渡しても上限 `24.0` 以内の有限値を返すこと。
   - **負の対照**: 負の `ndc_depth` 画素（例: `-0.5`）を画面一部に混入させて `apply_depth_of_field_rgba` を実行しても、隣接するピント面画素へ偽の巨大ボケが漏れずピント面がビット一致で鮮明に保たれること。
   - `DepthOfFieldConfig::resolve_focus_distance` が非常に離れた有限カメラ座標（例: `position = (-1e20, 0, 0), target = (1e20, 0, 0)`）でも `f32` 距離オーバーフローで既定値 `5.0` に落ちず上限 `500.0` にクランプされ、非有限カメラ座標では安全既定値 `5.0` を返すこと。
4. **透過背景での色漏れ防止と決定性**:
   - `AlphaMode::Straight` で完全透明（`alpha = 0`）かつ極端な RGB（例: `(255, 0, 255, 0)`）を持つ背景画素が、ぼかし対象の不透明前景画素へマゼンタ色を漏らさないこと。
   - 同一入力に対してシングルスレッド（`allow_internal_parallel = false`）とマルチスレッド（`allow_internal_parallel = true`）の結果がビット一致し、ピント面は鮮明なまま合焦外領域のみ滑らかにボケること。
