# 利用者シナリオ: 破損・極端な 3D 素材および特殊カメラ・照明・動き設定における安全性と描画品質の保証（Issue #727）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**: `crates/shitateya-core/src/features/scene3d/domain/`（`parsers.rs`, `mesh.rs`, `math.rs`, `scene.rs`, `rasterizer.rs`, `studio_lighting.rs`, `dof.rs`, `animation.rs`）。
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - `scene3d/domain/` は外部 I/O・アダプタ・他 feature への依存がなく、クリーンアーキテクチャ境界を満たしている。
  - 検出した不具合はいずれも各モジュール内の純粋計算・検証・境界条件に閉じており、ファイル分割・層移動・公開契約変更を伴わない。
  - オープン中の他 PR（`timeline/*`, `agent_bridge/*`, `src-tauri/*`, `src/*`）と一切重複しない。
  - 既存の `scene3d` 回帰テスト群はすべて保持し、Issue #727 専用の結合シナリオテスト（`crates/shitateya-core/tests/scene3d_engine_qa_727_scenarios.rs`）を新規追加する。

## 登場人物と目的

- **利用者**: Blender や外部 CAD・生成ツールから持ち込んだ 3D モデル（OBJ/MTL・STL・glTF・GLB）を扱い、特殊なカメラアングル・極端な倍率・強光や発光・スタジオ環境光・地面影・被写界深度・複雑なキーフレーム演出を用いて静止画／動画を仕上げる映像・3D 制作者。
- **目的**: 破損・不完全な素材では強制終了や応答不能にならず原因の分かるドメインエラーが返り、極端な設定や補間途中の特殊な状況でも `NaN`/`Inf` 漏れ・黒抜け・クリッピング破綻・向き崩壊を起こさず安定して意図どおりの描画とアニメーション評価が得られること。

## 共通前提と検証原則

- **非破壊・後方互換**: 正常な OBJ/STL/glTF/GLB 素材、通常の TRS 変換・カメラ・照明・スタジオ環境・DoF・キーフレーム（複数回転 `0° -> 360°` の線形補間、有限オーバーシュートの `CubicBezier`、`hold: true` 瞬時切替を含む）の描画結果と性能を維持する。
- **非空虚・実値検証（最重要）**: `float_to_u8()` / `to_srgb_u8()` は `f32::NAN as u8 == 0` となり `NaN` 画素を黒に隠蔽する。したがって本シナリオでは、ドメイン関数が返す **実際の `f32` / `Vec2` / `Vec3` / `Mat4` 値の有限性と数値範囲・期待値**、および描画バッファの **実 RGBA 画素値（極強光で黒抜け `0` ではなく飽和白になること、基準描画との実画素差分、ニアクリップで対象が欠落・歪みなく描画されること、壊れた三角形が既存背景や正常形状を壊さないこと）** を直接検証する。
- **外部通信なし**: テスト用アセットはメモリ上で決定的に生成し、修正前に S1〜S4 の各新設テストが期待した理由で **FAIL** することを確認してから修正を行う。

---

## シナリオ 1: 破損・異常な 3D モデル素材と形状データの安全な拒否・境界保護（クローズ条件 1）

1. **通常の入口と期待結果（異常系拒否・パニックゼロ）**:
   - **非 ASCII 文字を含む glTF 外部 URI**: `buffers[0].uri` に `"あいう.bin"`（バイト長 >= 5 かつバイト位置 5 が UTF-8 文字境界でない）を持つ `.gltf` を `parse_gltf_bytes_with_resolvers` へ渡した際、パニックせずリゾルバに `"あいう.bin"` が渡って正常に解析完了できること（リゾルバが未解決エラーを返した場合はドメインエラーとして返ること）。
   - **GLB `buffer.byteLength` 超過（切り詰め BIN / data URI）**: BIN チャンク実長より大きい `byteLength` を宣言する `.glb`、およびデコード済み data URI 実長より大きい `byteLength` を宣言する `.glb` が `parse_glb_bytes` で `Scene3DError::ParseError` として拒否されること。
   - **不正な Base64 パディングおよびパディング後データ**: `"===="`・`"A==="` に加え、パディング確定後に追加データが続く `"AA==AAAA"` を含む `data:application/octet-stream;base64,...` URI を持つ `.gltf` / `.glb` が `Scene3DError::ParseError` で拒否されること。
   - **glTF ノード階層の DAG 爆発・深さ超過**: 30 段のダイヤモンド型 DAG（各ノードが次段ノードを 2 重参照し展開数が $2^{30}$ に爆発する構造）、および極端に深い親子チェーン（例: 512 段超）を持つ glTF が、ハングやスタックオーバーフローを起こさず `Scene3DError::ParseError` で拒否されること。
   - **glTF `TEXCOORD_0` / `COLOR_0` の非有限値**: `NaN`・`+Inf`・`-Inf` を含む `TEXCOORD_0` および float 型 `COLOR_0` アクセサを持つ `.gltf` / `.glb` が、黙って `0.0` / `1.0` に置き換えられず `Scene3DError::ParseError` で拒否されること。
   - **テクスチャ寸法不足の `sample_bilinear`**: `width=4, height=4` に対し `pixels.len()=4` の不正 `MeshTexture3D` に対して `sample_bilinear` を直接呼んでも、配列外アクセスでパニックせず有限な `ColorRgba` を返すこと。
   - **`normalize_to_bounds` とプリミティブ／押し出しテキスト生成**:
     - `normalize_to_bounds` に `target_extent = f32::INFINITY`、微小メッシュ（`max_dim = 1e-5`）への `target_extent = 1e38`、および極大 AABB（`-1e38..1e38`）を与えても、全頂点座標が有限であること（非有限・オーバーフロー時は元座標または安全フォールバックで有限を維持）。
     - `create_cube_mesh`・`create_sphere_mesh`・`create_plane_mesh`・`create_cylinder_mesh`・`create_torus_mesh` に `f32::INFINITY` / `f32::MAX`（例: `create_torus_mesh(1e38, 1e38, 8, 6)`）を渡してもパニックせず全頂点座標・法線が有限であること。
     - `create_extruded_text_mesh` が `height = 1e38, letter_spacing = 10.0` などオーバーフローを生む寸法・非有限寸法を `Scene3DError::InvalidConfig` で拒否すること。
2. **回帰・対照確認**:
   - **OBJ**: 負の相対インデックス異常（`-100`）、0 番インデックス、範囲外インデックス、`NaN`/`Inf` 座標／法線／UV、不正面要素数、空入力はいずれも `Scene3DError::ParseError` を返すこと。正常な負の相対インデックス（`-1`, `-2`, `-3`）、法線・UV 欠損面、退化（面積ゼロ）三角形を含む有効 OBJ はパニックせず解析でき、全頂点が有限であること。
   - **STL**: 84 バイト未満・サイズ不一致・0 三角形・`NaN`/`Inf` 頂点座標を含む Binary / ASCII STL が `Scene3DError::ParseError` で拒否されること。
   - **正常 glTF / GLB**: 正常な `.gltf` / `.glb`（正常 Base64 data URI を含む）は従来どおり `Mesh3D::validate()` 通過で解析できること。

---

## シナリオ 2: 3D 数学・カメラ・変換の極端値と非可逆変形における数値健全性（クローズ条件 2）

1. **通常の入口と期待結果**:
   - **色変換と高速べき乗**: `srgb_to_linear`・`srgb_to_linear_fast`・`linear_to_srgb`・`linear_to_srgb_fast` に `f32::NAN`・`f32::INFINITY`・`f32::NEG_INFINITY` を渡したとき、`NaN` を返さず有限な `[0.0, 1.0]` の値を返すこと（通常値 `0.0`, `0.5`, `1.0` は従来と一致）。`fast_pow_unit(x, p)` が `x = NaN`, `p = NaN`, `p = -2.0`, `p = f32::INFINITY`, および `y > 127.0` となる極端な組み合わせでも `NaN`/`Inf`/ビット溢れを返さず有限・非負値を返すこと。
   - **ベクトル正規化とクォータニオン**: `Vec3::normalize` が巨大有限値 `(1e20, 1e20, 0.0)` および極小有限値 `(1e-12, 1e-12, 0.0)` を方向を失わず単位長 `1.0 ± 1e-4` に正規化でき、ゼロベクトル・非有限ベクトルのみ `None` を返すこと。`Mat4::from_quaternion` が巨大有限値 `[1e20, 0.0, 0.0, 0.0]` や `[0.0, 1e20, 0.0, 1e20]` を `IDENTITY` に潰さず正確な回転行列へ変換し、ゼロ・非有限入力は `IDENTITY` を返すこと。
   - **透視投影（具体的不変条件検証）**:
     - `Mat4::perspective_rh` が `fov_y_deg <= 0.0`・`>= 180.0`・`NaN`、`aspect <= 0.0`・`NaN`、`near <= 0.0`・`near >= far`・非有限、および `far * near` が `f32` を溢れる極端値（例: `near = 1e25, far = 2e25`）でも全要素有限であり、かつ右手系透視投影の不変条件（`cols[0][0] > 0.0`, `cols[1][1] > 0.0`, `cols[2][2] < 0.0`, `cols[3][2] < 0.0`, `cols[2][3] == -1.0`）を満たし、`Mat4::IDENTITY` のような退化行列を返さないこと。
     - 正常・クランプ後の有効な `(near, far)` について、ビュー空間 `(0, 0, -near, 1)` が `ndc_z ≈ 0.0`、`(0, 0, -far, 1)` が `ndc_z ≈ 1.0` へ投影されること。
   - **回転・視点行列**:
     - `Mat4::from_rotation_x/y/z` が `NaN`・`±Inf` で全要素有限な `IDENTITY` を返すこと。
     - `Mat4::look_at_rh_with_roll` が非有限の `roll_deg`（特に `f32::INFINITY`）・`eye`・`target`・`up`、および `eye == target` やゼロ長 `up` でも全要素有限な正規直交右手系行列（行列式 `+1.0 ± 1e-4`）を返すこと。
   - **法線行列と `transform_normal`**:
     - 極端な異方性スケール（例: `(1e20, 1e20, 1e-20)`）でも `normal_matrix_3x3` が `NaN`/`Inf` を返さず、各軸法線の向きを保持すること。
     - 非可逆な平たいスケール（例: `(1.0, 0.0, 1.0)`）でも法線行列が `NaN` を含まず、`Vec3::UNIT_Y` の法線が余因子行列により `|n.y| > 0.99` の有限単位法線として保持されること（退化した `UNIT_X`/`UNIT_Z` がゼロ→安全フォールバック `+Z` になることは許容）。
     - `transform_normal` に巨大非単位法線（例: `(1e20, 0.0, 0.0)`）や `NaN` を含む行列を渡しても、`+Z` への無言崩壊や `NaN` 伝播を起こさず有限な単位ベクトルを返すこと。
   - **カメラキーフレーム検証と補間中の `position == target` 通過**:
     - `Scene3D::validate()` は `camera_keyframes` 内に `position == target` のキーが明示的に存在する場合に `Scene3DError::InvalidConfig` で拒否すること。
     - 一方、両端とも有効な 2 つのカメラキーフレーム（例: `(0,0,5)->(0,0,-5)` と `(0,0,-5)->(0,0,5)`）の間を補間する `t = 0.5`（ちょうど `position == target == (0,0,0)` を通過）で:
       - `evaluate_camera_at_time(...).view_matrix()` が全要素有限かつ正規直交右手系（行列式 `+1.0 ± 1e-4`）であること。
       - 前方に可視オブジェクトを配置したシーンの `render_scene_frame` がエラー終了・パニックせず `Ok(buf)` を返し、可視オブジェクトの非背景・非黒画素が期待どおり描画されること（空シーンでの見かけ上成功を禁止）。
2. **負の対照**:
   - 通常スケール `(2.0, 1.0, 0.5)` の法線行列が従来どおり逆転置となり、斜め面法線の照明計算が保たれること。

---

## シナリオ 3: ラスタライズ・ニア平面クリップ・スタジオ照明・被写界深度の異常値隔離（クローズ条件 3）

1. **強光・発光・点光源の黒抜け防止（経路分離検証）**:
   - 立方体シーンに対し、以下の各ケースを**個別に** `render_scene_frame` で検証する（合算して失敗経路を隠さない）:
     - (a) **平行光のみ極大**（`directional.intensity = 1e38`, 他光オフ）→ 正面画素が黒抜け（`0`）せず飽和白（`R, G, B >= 250 && alpha == 255`）。
     - (b) **点光源のみ極大**（`point.intensity = 1e38`, 他光オフ）→ 正面画素が `R, G, B >= 250 && alpha == 255`。
     - (c) **環境光のみ極大**（`ambient.intensity = 1e38`, 他光オフ）→ 正面画素が `R, G, B >= 250 && alpha == 255`。
     - (d) **自己発光のみ極大**（`emissive_factor = [1e38, 1e38, 1e38]`, 全光オフ）→ 正面画素が `R, G, B >= 250 && alpha == 255`。
     - (e) **極大距離＋極大到達範囲の点光源**（例: `position = (0, 0, 1e20)`, `range = 1e20`, `intensity = 1.0`, `ambient = 0.25`）→ `dist_sq * inv_range_sq_4 = Inf * 0.0 = NaN` による黒抜けが起きず、環境光のみの基準描画と同等以上の輝度を保つこと。
     - (f) **半透明（`AlphaMode3D::Blend`）または `Mask` 経路での極大平行光**（`rasterize_prepared_triangle_in_strip` 経由）→ 黒抜けせず明るい飽和画素（`R, G, B >= 245`）となること。
   - 通常の照明（`intensity = 1.25`）のベースライン描画と比較して、強光時は確実に輝度が上昇し、通常時の画素値は従来基準と一致すること。
2. **ニア平面クリッピングと極端・不正三角形の安全性**:
   - **極小 `near`（`near = 1e-6, far = 100.0`）**:
     - 全頂点が `z_view ∈ (-1e-5, -near)`（例: `z_view = -5e-6`）に収まる正面三角形が、`c.clip.w <= 1e-5` の誤棄却で消滅せず有意な不透明画素を描画すること。
     - カメラ直前を跨ぐ三角形（背面・`z_view = -5e-6`・前方）が、`near = 0.01` の基準描画（同じ配置でクリッピング境界を比較）と整合する画素カバレッジおよび重心（著しい縮小歪み・欠損がないこと）を保つこと。
   - **カメラ背面の三角形**: 全頂点がカメラ後方の三角形は描画されず、`opaque_pixel_count == 0` となること。
   - **オーバーフロー面積および `NaN` 頂点三角形（`render_single_mesh_into`）**:
     - (a) ニア平面を跨ぎ投影座標が極大化して `edge_fn` が `Inf` へ溢れる巨大三角形でも、ハング・OOM・パニック・全画面破壊を起こさず安全に処理されること。
     - (b) `mesh_already_validated = true` で `NaN` の頂点座標／法線／UV を含む破損三角形を `render_single_mesh_into` に渡した場合、破損三角形は安全に棄却されて `opaque_pixel_count == 0`（背景や共存する正常形状を壊さないこと）。
   - **通常クリッピング対照**: 画面中央に跨る通常の大型四角形が `near` 面を横切る場合、欠けや穴・背景色漏れなく連続して塗りつぶされること。
3. **スタジオ照明・地面影の `NaN` 遮断と正の対照**:
   - `sample_studio_environment`（`roughness = f32::NAN`・負・`> 1.0`・`dir = NaN`）
   - `sample_studio_environment_irradiance`（`normal` に `NaN`）
   - `evaluate_studio_rim_and_fill`（`rim_intensity = NaN` / `f32::INFINITY`、`n_dot_v = NaN`、`normal` に `NaN`）
   - `PreparedGroundShadow::build`（`opacity = NaN`, `softness = NaN`, `camera.position.y = NaN`, `fov_y_deg = NaN / 0.0 / 180.0`, 全非有限 `footprint`）→ `None` を返すか、有効な `Some` であれば全内部計算・`sample_shadow_alpha`（非有限 `px_center`/`py_center` 含む）が `is_finite()` かつ `[0.0, 0.92]` に収まること。
   - **正の対照**: 通常の `StudioSoftbox` 等で、`sample_studio_environment`・`sample_studio_environment_irradiance`・`evaluate_studio_rim_and_fill`・`PreparedGroundShadow::sample_shadow_alpha` のいずれも有意な非ゼロ有限値を返すこと。
4. **被写界深度（DoF）の異常値遮断（曖昧さなし）**:
   - `ndc_z_to_camera_distance` に `near = NaN`・`near <= 0.0`・`far <= near`・`near = 1e25, far = 2e25` を渡しても `NaN` を返さないこと（不正範囲および乗算溢れは `f32::INFINITY`）。
   - `compute_coc_px` に `focus_distance = NaN`・`focus_range = NaN`・`blur_radius = NaN / f32::INFINITY`・`linear_depth = NaN` を渡しても `NaN`/`Inf` を返さないこと（`0.0` または有限上限以内）。
   - `DepthOfFieldConfig::resolve_focus_distance` が `NaN` の `focus_distance` や `camera.position`/`target` に対して有限な `[0.1, 500.0]` を返すこと。
   - **`apply_depth_of_field_rgba` の明確な契約**:
     - `focus_distance = f32::NAN`（`auto_focus_subject = false`）または `focus_range = f32::NAN` を直接渡したとき、安全既定値（`focus_distance` は `5.0`、`focus_range` は `1.2`）へフォールバックして**実際に合焦外画素をぼかすこと**（合焦外領域で入力画像と実画素差分 `> 0` が出ること、かつ合焦内領域はシャープを保つこと）。
     - 不正な `camera.near` / `camera.far`（`NaN`, `<= 0.0`, `far <= near`, `1e25..2e25`）を直接渡したとき、パニック・画像破損を起こさず**無変更（入力とビット一致）で早期リターン**すること。
     - `ndc_depth` に `NaN` が混在していても、パニックや黒抜けを起こさず有効な合焦外画素のぼかしが正常に機能すること。

---

## シナリオ 4: 3D キーフレームアニメーションの異常時刻・極端区間・重複・単一・切替境界（クローズ条件 4）

1. **緩急曲線の非有限保護とオーバーシュート保持**:
   - `evaluate_easing` の全種別（`Linear`, `EaseInOut`, `CubicBezier`）に `t = f32::NAN`・`f32::NEG_INFINITY`・`f32::INFINITY` を渡しても `NaN`/`Inf` を返さないこと（`-Inf`/`NaN` は `0.0`、`+Inf` は `1.0`）。
   - `CubicBezier` の制御点 `x1, y1, x2, y2` に `NaN` や `±Inf` が混入しても `evaluate_easing` が有限値を返すこと。
   - 有限オーバーシュート（例: `y1 = -0.3`, `y2 = 1.4`）の `CubicBezier` は従来どおりクランプせずオーバーシュート値を返すこと。
2. **非有限キーフレーム時刻の除外と極端時間幅のオーバーフロー回避**:
   - `evaluate_transform_at_time` と `evaluate_camera_at_time` のキー配列に `time_sec = f64::NAN` のキーが混在していても、有効なキーの末尾値・補間値・`hold` 値が壊されず、`NaN` を返さないこと。
   - 隣接キーの時間幅が `a.time_sec = -f64::MAX`, `b.time_sec = f64::MAX`（差が `f64::INFINITY` へ溢れる）であるとき:
     - `time_sec = 0.0` において先頭へ張り付かず**中間進行度（`t ≈ 0.5 ± 0.01`）**へ補間されること。
     - `time_sec = 1e308`（`time_sec - a.time_sec` が `+Inf` へ溢れ `Inf / Inf = NaN` になる実不具合点）において `NaN` にならず、`(0.0, 1.0)` 内の有限な進行度で補間されること。
   - 評価時刻 `time_sec` が負・末尾超過・`±Inf`・`NaN` でもパニックせず有限値を返すこと（`NaN` は `*base`、`-Inf` は先頭有効キー、`+Inf` は末尾有効キー）。
3. **通常動作・境界の回帰確認**:
   - 未ソート配列、単一キーフレーム、重複タイムスタンプ（`evaluate_transform_at_time` は `<= b.time_sec`、`evaluate_camera_at_time` は `hold: true` 瞬時切替契約維持のため `< b.time_sec`）、`hold: true` の切替直前（前の姿勢を維持）と切替時刻ちょうど（次の姿勢へ即座に切替）が従来どおり正確に動作すること。
   - 0°→360° の Y 軸回転アニメーションが中間時刻 `t = 0.5` で 180° を通過すること（既存の多回転線形補間を維持）。
