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
  - `validate()` に遮断されて到達不能な内部多層防御（非公開関数）については、公開 API で観測不能な範囲であることを明記し、公開 API から実際に到達できる入口と条件を指定する。
  - テストは外部通信なし・実 FFmpeg 不要・数秒で完結する高速な結合シナリオで構成する。

---

## シナリオ 1: ソフトウェアラスタライザの境界保護・クリッピング安定性・奥行き精度（クローズ条件 1・2）

1. **バッファ確保と合成の長さ保護**:
   - `RgbaImageBuffer::new_transparent` に 64bit でも `w * h * 4 == 0 mod 2^64` へラップする寸法（`0x8000_0000, 0x8000_0000`）を渡した際、サイレントに小さなバッファへラップせず明示的なオーバーフローパニックで停止すること（`std::panic::catch_unwind` で確認し、オーバーフローを示すメッセージを含むことを検証）。
   - `composite_rgba_over` に同じ `width`/`height` ながら `background` 不足／超過、`foreground` 不足／超過、および非 4 倍数長のバッファをそれぞれ個別に渡した際、暗黙に切り詰めずすべて `Err(Scene3DError::RenderError(_))` を返すこと。
   - **正の対照**: 正常寸法・一致長さの透過合成では、従来どおり Porter-Duff `source-over` の期待 RGBA 値（`Premultiplied` / `Straight` 両方）が得られること。
2. **極大反対符号の頂点を含む三角形のクリッピングと非有限材質／頂点隔離**:
   - `clip.x` 自体は有限に留まりつつ `d_cur - d_next` および `next - cur` が `f32` で `Inf` に溢れる幅（例: `fov_y_deg = 120.0` で `x = ±1.5e38` を配置し、`clip.x ≈ ±0.866e38` と有限のままニア〜左右フラスタムを跨ぐ条件）の正面三角形をレンダリングし、交点脱落で消滅せず画面内に連続した不透明画素を描画すること。
   - カメラ後方の三角形は引き続き描画されないこと（`opaque_pixel_count == 0`）。
   - `render_single_mesh_into` を `mesh_already_validated: true` かつ `use_mesh_materials: true`（`params.material` は正常値）で呼び、`mesh.materials` 経由で非有限な材質（`metallic` / `roughness` / `base_color.a` / `emissive_factor` に `NaN` / `Inf`）を持つ三角形と、`NaN` 頂点を持つ破損三角形を正常な三角形と同一メッシュに共存させた際、破損・非有限材質の三角形は安全に棄却または無害化されて背景や正常三角形領域を黒抜けさせず、正常三角形領域の RGBA 値がクリーンな基準描画と一致すること。
3. **照明パラメータ検証契約と通過し得る極端値境界**:
   - 公開 API 契約: `render_single_mesh_into` および `render_scene_frame` に非有限値（`NaN` / `Inf`）または負値を含む `LightingRig` を渡した場合、`LightingRig::validate()` により `Err(Scene3DError::InvalidConfig(_))` で明確に拒否されること。
   - 検証を通過する極端境界値（例: `directional.direction = Vec3::ZERO`、`point.range = 1e-20`、`point.range = f32::MAX`、`directional.intensity = f32::MAX`）を与えた場合、黒抜け（RGB=0）にならず正常または飽和白（`R, G, B >= 250`）で描画されること。
   - ※ `PreparedLighting::from_rig` 内の非有限値防御は非公開の多層防御であり、検証済みの公開 API からは直接到達しないため、公開契約テストでは上記の拒否・極端境界値を観測する。
4. **広い斜め面における奥行き精度（Z-order 保持）**:
   - 横長の出力ターゲット（例: `1200x48`）に、奥行き `z ≈ 0.9999` 付近で `|ddepth_dx| < 0.5 * ulp(depth)` となる緩やかな勾配の背面三角形と、中央より右側でわずかに手前に出る前面三角形を重ねて描画する（`supersample = 1` および `2` の双方）。
   - `f32` 増分加算の精度停滞（ULP 打ち切り）によって前面・背面が逆転したりしま模様に抜けたりせず、左側（背面色のみ）と右側（前面色のみ）で期待色の画素が欠けずに観測され、境界付近の色遷移に逆転しま模様がないこと。
5. **材質・背景・透過の回帰**:
   - 接地影無効のもとで、`BackgroundMode::Transparent` のモデル外遠方画素が厳密に `[0, 0, 0, 0]` を保つこと。
   - `AlphaMode::Premultiplied` の全画素で `r <= a`, `g <= a`, `b <= a` を満たすこと。
   - `AlphaMode3D::Mask` はカットオフ前後で二値アルファ（`0` または `255`）となり、`AlphaMode3D::Blend` は不透明背景上で半透明合成された中間 RGB・透明背景上で `0 < a < 255` となること。
   - `Solid` / `VerticalGradient` × `Straight` / `Premultiplied` × `supersample` `1` / `2` の全組み合わせで、期待した背景色・アルファと前景形状が得られること。

---

## シナリオ 2: スタジオ照明・環境光・接地影の数値健全性と境界保護（クローズ条件 1・2）

1. **接地影投影境界の整数オーバーフロー・符号反転防止**:
   - `PreparedGroundShadow::build` において、8 サンプル点すべてがカメラニア面より前方にある（`behind_near == false` を確実に満たす）状態で、投影座標 `sx > i32::MAX` となる X 軸ケースと `sy > i32::MAX` となる Y 軸ケースをそれぞれ個別に構成する。
   - debug ビルドで `i32::MAX + 1` パニックせず、release ビルドで `x1`/`y1` が `0` へラップして影が消滅することもなく、`screen_min_x < screen_max_x`・`screen_min_y < screen_max_y` かつ画面内に `sample_shadow_alpha > 0.01` かつ `<= 0.92` の実影領域が得られること。
2. **極端なフットプリント・不正カメラ・不正 `view_proj` の防御**:
   - `fp.min = (1e38, 0.0, 1e38), fp.max = (1e38, 1.0, 1e38)` や `min = (-1e38, 0.0, -1e38), max = (1e38, 1.0, 1e38)`、反転した `min > max` を渡しても、オーバーフロー由来の `inv_rx_soft == 0.0` による全面真っ黒影が生じず、遠方画素の影濃度が `0.0` かつ全サンプルが有限 `[0.0, 0.92]` に収まること。
   - 非有限な `camera.target` / `camera.up` / `camera.roll_deg` や非有限要素を含む `view_proj` を渡した場合、`PreparedGroundShadow::build` が `None` を返すこと。
   - `sample_shadow_alpha` に極端なスクリーン座標や `NaN`/`Inf` を渡しても常に有限かつ `[0.0, 0.92]` を返すこと。
3. **透過合成バッファの境界保護**:
   - `PreparedGroundShadow::composite_under_transparent_rgba` に `width == 0`、画素長不足の短いスライス、および非 4 倍数長のスライスをそれぞれ渡しても、配列外アクセスでパニックせず安全に処理すること。
   - **正の対照**: 正常サイズの透過バッファに対して `Premultiplied` / `Straight` 両方で、モデル直下の完全透明画素（`fg_a == 0`）に柔らかい接地影（`0 < alpha < 255`）が合成され、半透明エッジ画素（`0 < fg_a < 255`）では exact Porter-Duff `fg OVER shadow` の期待 RGBA 値となり、遠方画素は完全透過（`alpha == 0`）を保つこと。
4. **未正規化・ゼロ長・極大法線と強度の防御**:
   - `sample_studio_environment_irradiance` と `evaluate_studio_rim_and_fill` に非軸平行の未正規化法線（`(10.0, 10.0, 0.0)`・`(1e38, 1e38, 0.0)`・微小 `(0.2, 0.2, 0.0)`）を渡した際、正規化済み単位法線 `(FRAC_1_SQRT_2, FRAC_1_SQRT_2, 0.0)` を渡した結果と誤差 `1e-4` 以内で一致すること。
   - ゼロ長法線（`Vec3::ZERO`）を渡した際、安全な既定軸（`Vec3::UNIT_Y`）の結果と一致すること。
   - `evaluate_studio_rim_and_fill` に過大な `rim_intensity`（例: `100.0`）を渡した際、`rim_intensity = 2.0`（上限クランプ）の結果と一致すること。
   - **負の対照**: `StudioEnvPreset::None` において `sample_studio_environment` および `sample_studio_environment_irradiance` が `Vec3::ZERO` を返すこと。
   - **正の対照**: 4 つのスタジオ環境プリセット（`StudioSoftbox`, `WarmSunset`, `CyberNeon`, `NaturalDaylight`）の通常入力では、互いに異なる有意な非ゼロ輝度が得られること。
   - ※ `studio_lighting.rs` 内の `smoothstep` 逆転境界（`edge1 <= edge0`）保護は非公開ヘルパーであり、現呼び出し元はすべて `edge0 < edge1` のため公開 API からは直接観測しない。

---

## シナリオ 3: 被写界深度（DoF / ボケ）の境界保護・奥行き安全性・品質保持（クローズ条件 1・2）

1. **バッファ寸法乗算オーバーフローと空領域の早期終了**:
   - `apply_depth_of_field_rgba` に 64bit でも `w * h * 4 == 0 mod 2^64` へラップする `(0x8000_0000, 0x8000_0000)`＋小バッファ、`0x0`、不足バッファ長を渡しても、パニック・異常確保を起こさず出力バッファを無変更のまま早期リターンすること。
   - 空・逆転 `active_rect`（例: `(10, 10, 5, 5)`・`(20, 10, 0, 10)`）を `blur_radius = 8.0`（`pad = 8`）かつパディング範囲内に非一様な合焦外画素を置いた状態で渡しても、早期リターンしてパディング領域を含めバッファがビット一致で無変更であること。
2. **奥行き逆変換（`ndc_z_to_camera_distance`）の負値遮断と精度保持**:
   - `ndc_z == 0.0` が `near` を返し、`ndc_z == 1.0` が `f32::INFINITY` を返すこと。
   - 負の `ndc_z`（`-0.5`, `-1e-3`, `-f32::MAX`）が `near` へクランプされず無効奥行きとして `f32::INFINITY` を返すこと。
   - `near = 0.01, far = 10000.0` の `far` 極近の複数点（`1.0 - 1e-6`, `1.0 - 5e-7`, `1.0 - 2e-7`）において、倍精度計算により厳密に単調増加し、`f64` 解析値と整合する有限距離が得られること。
   - 既存の契約どおり、`near <= 0.0`・`far <= near`・非有限・`!(far * near).is_finite()`（例: `1e25, 2e25`）では `f32::INFINITY` を返すこと。
3. **錯乱円（`compute_coc_px`）と自動ピント距離（`resolve_focus_distance`）の境界保護**:
   - `compute_coc_px` が非正の `linear_depth`（`0.0`, `-5.0`）・非正の `focus_distance`・非正の `focus_range` で `0.0` を返すこと。
   - 過大な `blur_radius`（`1e30`）を渡した際、`blur_radius = 24.0`（上限クランプ）の結果と一致し、かつ `> 0.0` であること。
   - **負の対照**: 画面一部に負の `ndc_depth`（`-0.5`）画素を混入させて `apply_depth_of_field_rgba` を実行しても、隣接するピント面画素へ偽の巨大ボケが漏れずピント面がビット一致で鮮明に保たれること。
   - `DepthOfFieldConfig::resolve_focus_distance` が非常に離れた有限カメラ座標（`position = (-1e20, 0, 0), target = (1e20, 0, 0)`、および減算が溢れる `position = (-1e38, 0, 0), target = (1e38, 0, 0)`）でも既定値 `5.0` に落ちず上限 `500.0` にクランプされ、通常の正の対照（例: 距離 `8.0`）では `8.0` を返し、非有限カメラ座標では安全既定値 `5.0` を返すこと。
4. **透過背景での色漏れ防止と並列決定性**:
   - `AlphaMode::Straight` で完全透明（`alpha = 0`）かつ極端な RGB（`(255, 0, 255, 0)`）の背景画素を、`coc > 2.0` の合焦外不透明画素の隣接に配置しても、透明マゼンタ色が不透明前景へ漏れないこと（`(0, 0, 0, 0)` 背景と画素値一致）。
   - `roi_h >= 64`（例: `64x64`）の条件で、シングルスレッド（`allow_internal_parallel = false`）とマルチスレッド（`allow_internal_parallel = true`）の出力がビット一致し、ピント面はビット一致で鮮明なまま合焦外領域のみ滑らかにボケること。
