# 利用者シナリオ：3D素材読み込み・形状生成・数学計算・場面検証・アニメーションの堅牢性（Issue #947）

## 背景

外部の作成ツールやさまざまな OS から出力された 3D モデル・質感設定・カメラ／動きデータを Shitateya で取り込む際、通常の正常系に加えて以下のようなデータ境界・極端入力が持ち込まれると、読み込み失敗・欠落・表示崩れ・長時間停止・強制終了が生じ得る。

1. 先頭に UTF-8 BOM（`\u{feff}`）を含む `.obj` / `.mtl` / ASCII `.stl` / `.gltf` / `.glb`（JSON チャンク）で、先頭の頂点・材質・参照先が欠落したり解析に失敗したりする。
2. 頂点が一点に密集したモデルや大座標モデルにおいて、滑らか法線計算が二次時間化（`O(N²)`）し、読み込み処理が極端に遅くなる。
3. ASCII `.stl` の `facet ... endfacet` 外の孤立 `vertex`・裸の `endfacet`・入れ子 `facet`・未閉じ `facet` が適切に拒否されない。また glTF ノード階層の `t * r * s` または親×子行列の乗算が非有限値へ溢れるケースを `ParseError` で明示拒否できていない。
4. 形状生成関数（球・平面・円柱・トーラス）に過大な分割数・リング数が渡されると整数オーバーフローや過大なメモリ確保が起き、`create_extruded_text_mesh` では過長文字列や極小高さ（`cell == 0.0` となる `height <= 4.2e-45_f32`）が通る。
5. `Mesh3D::bounds()` が全頂点非有限で `Some((NaN, NaN))` や `±Inf` を返し、`recompute_smooth_normals()` が巨大三角形の `f32` 外積オーバーフローで隣接する正常頂点の法線まで汚染する。
6. `Vec3`/`Vec4`/`ColorRgba` の `lerp` やカメラの `fov_y_deg`/`roll_deg` 補間が極端な有限値間でオーバーフローして `NaN`/`Inf` を生成する。大角度の度指定回転（`from_trs`・`look_at_rh_with_roll`）や極遠方 `look_at_rh_with_roll` でも精度破綻・減算オーバーフローが起きる。
7. カメラ検証の距離判定が `f32` 減算・二乗で計算されているため、極端な距離やオフセット付き近接カメラでの堅牢性が不足している（なお、#609 で契約化された `up = Vec3::ZERO` 時のフォールバック受理はそのまま維持する）。
8. カメラキーフレームの `hold: true` 区間が微小幅（`<= 1e-9` 秒）のとき、先頭時刻や区間内で静止保持されず次の姿勢へ誤遷移する。

既存の #609・#727・#808 の契約を壊さずに、これらの実不具合を解消する。

## 対象範囲（非重複）

- `crates/shitateya-core/src/features/scene3d/domain/parsers.rs`
- `crates/shitateya-core/src/features/scene3d/domain/mesh.rs`
- `crates/shitateya-core/src/features/scene3d/domain/math.rs`
- `crates/shitateya-core/src/features/scene3d/domain/scene.rs`
- `crates/shitateya-core/src/features/scene3d/domain/animation.rs`

## シナリオ手順と外部観測条件

### S1. 3D 形式パーサの先頭 BOM・面状態・階層変換・境界安全
1. **UTF-8 BOM 付き入力の正常読み込み**：
   - 先頭に `\u{feff}` を付与した以下をそれぞれの公開パーサへ渡し、BOM なし入力と完全一致する結果（`assert_eq!`）が得られることを確認する：
     - `.obj`：`extract_obj_mtllibs`（先頭 `mtllib`）、`parse_obj_str` / `parse_obj_bytes`（先頭 `o` / `g` / `v` を含む）
     - `.mtl`：`parse_mtl_str`、`extract_mtl_map_kd_paths`、`parse_mtl_str_with_textures`（先頭 `newmtl`＋`map_Kd`）
     - ASCII `.stl`：`parse_ascii_stl_str` / `parse_stl_bytes`（先頭 `solid`＋名前）
     - `.gltf` JSON：`parse_gltf_bytes`（先頭 `{`）
     - `.glb`：`parse_glb_bytes`（JSON チャンク先頭 `\u{feff}{`）
   - 既存の `#`・連続空白付きファイル名保持（#808）も維持されること。
2. **ASCII STL の `facet ... endfacet` 状態厳密検証**：
   - 以下 4 パターンすべてを `parse_ascii_stl_str` が `Scene3DError::ParseError` で拒否すること：
     1. `facet` 前の孤立 `vertex` 行（直後に正常 `facet` が続く場合を含む）
     2. `endfacet` 後の孤立 `vertex` 行
     3. 開始 `facet` なしの裸の `endfacet`（前に孤立 `vertex` 3 行がある場合を含む）
     4. 入れ子 `facet` または `endfacet` なしの未閉じ `facet`
   - 正常な `solid ... facet normal ... outer loop ... vertex ... endloop ... endfacet ... endsolid` は引き続き通過すること。
3. **glTF 階層・単一ノード変換行列および頂点変換のオーバーフロー拒否**：
   - 単一ノードの `t * r * s`（`gltf_node_matrix`）または適用後の頂点位置（`world_pos = world_mat.transform_point(pos)`）が非有限へ溢れるケース（例：`translation: [3e38, 0, 0]`・`scale: [3e38, 1, 1]` と頂点 `x = ±1` の加算・乗算オーバーフロー）
   - 個別には有限な値（例：`scale: [1e25, 1e25, 1e25]`）を持つ親ノードと子ノードの乗算が非有限へ溢れるケース（メッシュを持つ子ノードおよびメッシュを持たない子ノードの両方）
   - 期待結果：いずれも `mesh.validate()` の `InvalidConfig` に落とさず、変換計算の段階で `Scene3DError::ParseError` を返すこと。
4. **未描画プリミティブ回帰ガードと読み取り境界安全**：
   - `mode: 0` (POINTS) で `COLOR_0` を持つプリミティブが別三角形プリミティブと同居する場合に `has_vertex_colors == false` が維持され、`COLOR_0` 付き三角形が出力される場合は `has_vertex_colors == true` になること。
   - 既存の `< 3` インデックスの `ParseError` 拒否契約および #727 の非有限 `COLOR_0` 拒否契約が崩れないこと。
   - `read_u32_le`/`read_f32_le` の境界加算にオーバーフローがないこと（`offset.checked_add(4)`）。
   - 不正/切り詰め/範囲外/非有限/循環グラフに対してパニックせず `Err` で終了すること。

### S2. 頂点密集・大座標モデルの滑らか法線計算の安全収束
1. **同一点密集・大座標分散 STL の高速完了**：
   - 全頂点が `(0, 0, 0)` に密集した多数三角形（例：2,000 三角形）のバイナリ STL、および `f32` ULP を踏まえて分散配置した大座標 STL（`x = 1e9 + i * 64.0` で 2,000 三角形、各三角形は非退化辺長 >= `64.0`）を `parse_stl_bytes` で解析する。
   - 期待結果：二次時間停止を起こさず短時間（各ケース 1 秒未満）で完了し、全頂点の座標・法線が有限かつ法線長が `1.0 ± 1e-4` であること。
2. **境界クランプ衝突を防ぐ `f64` 量子化と隣接面平滑化**：
   - `x = 1e8 + i * 16.0`（`1e8` における `f32` ULP = `8.0` を上回る非退化辺長 >= `16.0`）に多数組（例：1,000 組）の滑らかな共有辺二面（折り目角 < 45°）を分散配置した STL を解析する。
   - 期待結果：現行の `clamp(-1e12, 1e12)` 衝突による二次時間停止を起こさず短時間（1 秒未満）で完了し、かつ各組の共有頂点法線が両面の中間方向（各面法線と異なる単位ベクトル）へ平滑化されていること。

### S3. メッシュ形状生成・境界・法線計算・立体文字の堅牢性
1. **プリミティブ分割数の上限制御**：
   - `create_sphere_mesh(1.0, u32::MAX, u32::MAX)`、`create_plane_mesh(2.0, 2.0, u32::MAX)`、`create_cylinder_mesh(1.0, 2.0, u32::MAX)`、`create_torus_mesh(1.0, 0.3, u32::MAX, u32::MAX)` および `100_000` 等の過大値を呼び出す。
   - 期待結果：パニックや過大なメモリ確保を起こさず上限（球・円柱・トーラスの各分割数上限 `512`、平面分割数上限 `256`）へ丸められ、`validate()` 成功に加えて以下を満たすこと：
     - 球(512, 512)：頂点数 `== 513 * 513`、三角形数 `== 512 * 512 * 2 - 512 * 2`
     - 平面(256)：頂点数 `== 257 * 257`、三角形数 `== 256 * 256 * 2`
     - 円柱(512)：頂点数・三角形数が `create_cylinder_mesh(1.0, 2.0, 512)` と一致
     - トーラス(512, 512)：頂点数 `== 513 * 513`、三角形数 `== 512 * 512 * 2`
   - 通常サイズ（例：球 28×18）の結果は従来と完全一致すること。
2. **非有限頂点を含むメッシュの `bounds()` と `normalize_to_bounds()`**：
   - 全頂点が `NaN` または `±Inf` のメッシュでは `bounds()` が `None` を返すこと。
   - 一部に `NaN`/`±Inf` が混在し他に有限頂点があるメッシュでは `bounds()` が有限頂点のみから `(min, max)` を返し、`normalize_to_bounds()` 後の非有限頂点は `Vec3::ZERO` へ収まること。
   - 空メッシュに対する `normalize_to_bounds()` は空のまま維持し、全頂点非有限の非空メッシュでは全頂点が `Vec3::ZERO`（有限）へ収まること。
3. **巨大三角形と共有頂点を持つメッシュの `recompute_smooth_normals()`**：
   - 辺長 `1e20` 級の巨大三角形（法線向き例：`+Y`、XZ 平面内、面積が `f32` 外積上限を超える）と通常サイズの三角形（法線向き例：`+X`、YZ 平面内 — フォールバック値 `Vec3::UNIT_Z` および巨大面法線 `+Y` のどちらとも別軸）が 1 頂点を共有するメッシュで `recompute_smooth_normals()` を実行する。
   - 期待結果：
     - **意味論の明記**：`f32` では `1e20` 辺の外積が `±Inf`/`NaN` へ溢れて共有頂点の法線を `Vec3::UNIT_Z` へ汚染していたが、修正後は `f64` で外積・加算・正規化を行うことでオーバーフロー汚染を根絶する。
     - 非退化巨大三角形の `f64` 外積による厳密な向き（`+Y`）が `NaN`/`Inf`/`+Z` フォールバックではなく finite 単位法線として得られること。
     - 一方、退化巨大三角形（同一直線・`1e20` 座標差で `f32` 計算が `NaN` を生むケース）と `+X` 向きの通常三角形が頂点を共有する場合、`f64` では面積 `0` となるため共有頂点の法線が `+X`（`> 0.99`）のまま汚染されず維持されること。
4. **立体文字生成の上限とアンダーフロー防御**：
   - 512 文字超（例：513 文字）の文字列を `create_extruded_text_mesh` へ渡したとき、`InvalidConfig` を返すこと（512 文字以下の通常文字列 `"HI"` は有効）。
   - `cell = height / 7.0` が `0.0` にアンダーフローする極小 `height`（例：`1e-45_f32`、IEEE-754 `f32` で `1e-45_f32 / 7.0 == 0.0`）を渡したとき、`InvalidConfig` を返すこと。

### S4. 3D 数学の極端値補間・大角度回転・遠方視点計算
1. **オーバーフローしない `lerp`（`Vec3` / `Vec4` / `ColorRgba`）**：
   - 極端な有限端点 `(-3e38, 0, 0)` と `(3e38, 0, 0)` の補間において、`t = 0.0` で始点、`t = 0.5` で `0.0` 付近（`|x| < 1e32`）、`t = 1.0` で終点を返し、`NaN`/`Inf` を生成しないこと。
   - `t = NaN` および `t = -Inf` で始点、`t = +Inf` で終点を返すこと。
   - オーバーシュート確認は `f32` で表現可能な端点（例：`0.0 -> 10.0`）を用い、`t = 1.5` で `15.0`、`t = -0.5` で `-5.0` をクランプせず返すこと。
2. **大角度回転の精度維持（度単位 API の厳密還元）**：
   - `Mat4::from_trs` と `Mat4::look_at_rh_with_roll`（どちらも度単位 `f32` を受け取る）に、`f32` で厳密表現可能な大角度（例：`360_000_000.0_f32` ＝ 厳密に `mod 360 == 0.0`、`3_600_090.0_f32` ＝ 厳密に `mod 360 == 90.0`）を渡した際、`f64::rem_euclid(360.0)` 還元により回転誤差 `< 1e-4` で `0°` / `90°` と一致すること。
   - `Mat4::from_rotation_x/y/z`（ラジアン `f32` 引数）では呼び出し前に既に `f32` 丸めが生じる前提を明記し、内部で `f64::rem_euclid(TAU)` 還元を行って極端な有限ラジアン（例：`1e30_f32`）でも全有限かつ正規直交行列を返すことを検証する。
3. **極遠方 `look_at_rh_with_roll`**：
   - `eye = Vec3::new(-f32::MAX, 0.0, 0.0)`、`target = Vec3::new(f32::MAX, 0.0, 0.0)`、`up = Vec3::UNIT_Y` で `look_at_rh_with_roll` を呼んだ際、`f64` 減算によりオーバーフローせず、正規直交右手系かつ前方方向（`-back` 列）が `+X`（`(1, 0, 0)`）を向くこと。

### S5. カメラ・場面検証とアニメーション静止保持・補間安全性
1. **カメラ距離判定の `f64` 化と #609 互換維持**：
   - `validate_camera` および `Scene3D::validate`（`camera_keyframes`）で距離判定を `f64` 化する。
   - 回帰ガードとして、`position = (-f32::MAX, 0, 0), target = (f32::MAX, 0, 0)` のカメラ（本体・キーフレーム両方）が受理されること、`position == target` および距離² `<= 1e-10` のカメラが `InvalidConfig` で拒否されることを確認する。
   - **#609 契約維持**：`Camera3D { up: Vec3::ZERO, .. }` は `audio_dsp_scene3d_qa_609_scenarios.rs` の契約どおり引き続き受理され、`look_at_rh_with_roll` の安全なフォールバックで描画成功すること。
2. **微小幅 `hold: true` 区間の静止保持**：
   - 先頭に別キーフレーム `kf0 = (t = 0.0, pos = Z, hold = false)` を置いたうえで、`kf1 = (t = 1.0, pos = A, hold = true)`、`kf2 = (t = 1.0 + 5e-10, pos = B, hold = false)`、`kf3 = (t = 2.0, pos = C, hold = false)` のカメラキーフレーム列を評価する（`sorted[0]` 短絡を確実に回避し `windows(2)` 経路を通す）。
   - 期待結果：`time_sec = 1.0` および区間内 `1.0 + 2e-10` の両方で `A` が返り、`time_sec = 1.0 + 5e-10` 以降で `B` へ遷移すること。
   - 一方、`hold: false` の完全同一時刻キーフレームにおける既存契約（#727：transform は 1 番目、camera は 2 番目）は変わらないこと。
3. **カメラ `fov_y_deg` / `roll_deg` の極端値補間**：
   - オーバーシュートしない補間（`Linear` / `EaseInOut`）で `roll_deg` が `-3e38` から `3e38` の 2 キーフレーム間を評価し、開始時刻で `-3e38`、中間時刻（`t = 0.5`）で `0.0` 付近、終了時刻で `3e38` を返し、`NaN`/`Inf` を返さないこと。

## 検証方法と完了条件

- `crates/shitateya-core/tests/scene3d_parse_math_qa_947_scenarios.rs` を追加し、実装前に期待理由で失敗（Red）することを確認後、5 ファイルの最小修正で通過（Green）させる。
- `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、新規および既存の `scene3d` / `model3d` / `3d` / `audio_dsp_scene3d_qa_609` テスト全件、`export_bindings`（`src/generated/bindings.ts` 差分なし）、`Cargo.lock` 無変更を確認する。
- 実端末（Terminal.app）で検証出力を撮影し、`m-horikawa@Mac` 等を伏せたうえで赤枠・吹き出し付き画像を添付してレビュー依頼へ進める。
