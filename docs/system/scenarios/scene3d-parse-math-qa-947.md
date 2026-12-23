# 利用者シナリオ：3D素材読み込み・形状生成・数学計算・場面検証・アニメーションの堅牢性（Issue #947）

## 背景

外部の作成ツールやさまざまな OS から出力された 3D モデル・質感設定・カメラ／動きデータを Shitateya で取り込む際、通常の正常系に加えて以下のようなデータ境界・極端入力が持ち込まれると、読み込み失敗・欠落・表示崩れ・長時間停止・強制終了が生じ得る。

1. 先頭に UTF-8 BOM（`\u{feff}`）を含む `.obj` / `.mtl` / ASCII `.stl` / `.gltf` / `.glb`（JSON チャンク）で、先頭の頂点・材質・参照先が欠落したり解析に失敗したりする。
2. 頂点が一点に密集したモデルや大座標モデルにおいて、滑らか法線計算が二次時間化（`O(N²)`）し、読み込み処理が極端に遅くなる。
3. ASCII `.stl` の `facet ... endfacet` 外の孤立 `vertex` が後続面へ混入する、glTF ノード階層の親×子行列の乗算が非有限値へ溢れても通過する、三角形を出力しないプリミティブの `COLOR_0` が `has_vertex_colors` を誤って立てる。
4. 形状生成関数（球・平面・円柱・トーラス）に過大な分割数・リング数が渡されると整数オーバーフローや過大なメモリ確保が起き、`create_extruded_text_mesh` では過長文字列や極小高さ（`cell == 0.0`）が通る。
5. `Mesh3D::bounds()` が全頂点非有限で `Some((NaN, NaN))` や `±Inf` を返し、`recompute_smooth_normals()` が巨大三角形の `f32` 外積オーバーフローで隣接する正常頂点の法線まで汚染する。
6. `Vec3`/`Vec4`/`ColorRgba` の `lerp` やカメラの `fov_y_deg`/`roll_deg` 補間が極端な有限値間でオーバーフローして `NaN`/`Inf` を生成する。大角度回転や極遠方 `look_at_rh_with_roll` でも精度破綻・減算オーバーフローが起きる。
7. カメラ検証が極遠方の距離計算で `f32` オーバーフローを起こし、ゼロ長 `up` ベクトルを許容する。
8. カメラキーフレームの `hold: true` 区間が微小幅（`<= 1e-9` 秒）のとき、先頭時刻で静止保持されず次の姿勢へ誤遷移する。

既存の #609・#727・#808 の契約を壊さずに、これらの実不具合を解消する。

## 対象範囲（非重複）

- `crates/shitateya-core/src/features/scene3d/domain/parsers.rs`
- `crates/shitateya-core/src/features/scene3d/domain/mesh.rs`
- `crates/shitateya-core/src/features/scene3d/domain/math.rs`
- `crates/shitateya-core/src/features/scene3d/domain/scene.rs`
- `crates/shitateya-core/src/features/scene3d/domain/animation.rs`

## シナリオ手順と外部観測条件

### S1. 3D 形式パーサの先頭 BOM・面状態・階層変換・頂点色フラグ
1. **UTF-8 BOM 付き入力の正常読み込み**：
   - 先頭に `\u{feff}` を付与した `.obj`（先頭行が `v` および `o` / `mtllib`）、`.mtl`（先頭行が `newmtl`＋`map_Kd`）、ASCII `.stl`（先頭行が `solid`）、`.gltf` JSON、`.glb`（JSON チャンク先頭が `\u{feff}`）をそれぞれの公開パーサへ渡す。
   - 期待結果：すべてエラーなく解析され、先頭の頂点・オブジェクト名・`mtllib`・材質名・`map_Kd`・面数が欠落せず、BOM なし入力と同じ結果が得られること。既存の `#`・連続空白付きファイル名保持（#808）も維持されること。
2. **ASCII STL の `facet` 外孤立 `vertex` 拒否**：
   - `facet ... endfacet` の外に `vertex` 行がある ASCII STL（直後に正常な `facet` が続く場合を含む）を `parse_ascii_stl_str` へ渡す。
   - 期待結果：孤立頂点が後続面へ混入せず `Scene3DError::ParseError` が返ること。
3. **glTF 階層変換行列の乗算オーバーフロー拒否**：
   - 個別には有限な値（例：`scale: [1e25, 1e25, 1e25]`）を持つ親ノードと子ノードを連結した glTF/GLB を解析する。
   - 期待結果：乗算結果が非有限値になった時点で `Scene3DError::ParseError` が返ること。
4. **未描画プリミティブによる `has_vertex_colors` 誤設定の防止**：
   - 三角形モード以外（例：`mode: 0` POINTS）のプリミティブはスキップされる一方、別プリミティブに `COLOR_0` なしの通常三角形がある glTF、または `COLOR_0` を持ちつつ三角形数が 0 になる `mode: 4` プリミティブ（例：インデックス 0 件を拒否前に扱わないケース、および `mode: 0`）を検証する。
   - 実際に三角形が出力されない場合は `has_vertex_colors == false` のままであり、実際に `COLOR_0` 付き三角形が出力される場合は `has_vertex_colors == true` になること。
5. **非回帰・境界安全**：
   - `offset` 境界計算を含め、不正/切り詰め/範囲外/非有限/循環グラフに対してパニックせず `Err` で終了すること。

### S2. 頂点密集・大座標モデルの滑らか法線計算の安全収束
1. **同一点密集・大座標 STL / OBJ の高速完了**：
   - 全頂点が `(0, 0, 0)` に密集した多数三角形（例：2,000 三角形）のバイナリ STL、および `x = 1e9` 付近へ移動させた多数三角形（例：2,000 三角形）の STL を `parse_stl_bytes` で解析する。
   - 期待結果：二次時間停止を起こさず短時間（各ケース 1 秒未満、余裕をもって実行可能）で完了し、返された全頂点の座標・法線が有限で、法線の長さが `1.0 ± 1e-4` であること。
2. **大座標（`1e8` 付近）の隣接三角面の折り目平滑化維持**：
   - `x = 1e8` 付近に配置した共有辺を持つ滑らかな二面（法線角差 < 45°）を STL 解析する。
   - 期待結果：座標量子化が境界クランプで全衝突せず、隣接二面の共有頂点法線が両面の中間方向へ平滑化されること。

### S3. メッシュ形状生成・境界・法線計算・立体文字の堅牢性
1. **プリミティブ分割数の上限制御**：
   - `create_sphere_mesh(1.0, u32::MAX, u32::MAX)`、`create_plane_mesh(2.0, 2.0, u32::MAX)`、`create_cylinder_mesh(1.0, 2.0, u32::MAX)`、`create_torus_mesh(1.0, 0.3, u32::MAX, u32::MAX)` および `100_000` 等の過大値を呼び出す。
   - 期待結果：パニックやメモリ逼迫を起こさず安全な上限内（球・円柱・トーラスの各分割数上限 512、平面分割数上限 256）の有効なメッシュを返し、`validate()` が成功すること。通常サイズ（例：球 28×18）の結果は変わらないこと。
2. **非有限頂点を含むメッシュの `bounds()` と `normalize_to_bounds()`**：
   - 全頂点が `NaN` または `±Inf` のメッシュでは `bounds()` が `None` を返すこと。
   - 一部に `NaN`/`±Inf` が混在し他に有限頂点があるメッシュでは `bounds()` が有限頂点のみから `(min, max)` を返すこと。
   - 空メッシュに対する `normalize_to_bounds()` は空のまま維持し、全頂点非有限の非空メッシュでは非有限座標を残さず安全な有限座標（`Vec3::ZERO`）へ収めること。
3. **巨大三角形を含むメッシュの `recompute_smooth_normals()`**：
   - 辺長 `1e20` 級の巨大三角形と通常サイズの三角形（例：XY 平面の `+Z` 向き三角形）が 1 頂点を共有するメッシュで `recompute_smooth_normals()` を実行する。
   - 期待結果：巨大三角形の `f32` 外積オーバーフローで隣接する正常三角形の共有頂点法線が `NaN`/`Inf` へ汚染されず、有限な単位長法線（`+Z` 向き）が得られること。
4. **立体文字生成の上限とアンダーフロー防御**：
   - 512 文字超の文字列を `create_extruded_text_mesh` へ渡したとき、`InvalidConfig` を返すこと。
   - 極小の `height`（例：`1e-40`、`cell = height / 7.0` が `0.0` にアンダーフロー）を渡したとき、`InvalidConfig` を返すこと。
   - 通常の文字列（例：`"HI"`、`height: 1.0`）は従来どおり有効なメッシュを返すこと。

### S4. 3D 数学の極端値補間・大角度回転・遠方視点計算
1. **オーバーフローしない `lerp`（`Vec3` / `Vec4` / `ColorRgba`）**：
   - 端点 `(-3e38, 0, 0)` と `(3e38, 0, 0)` の補間において、`t = 0.0` で始点、`t = 0.5` で `0.0` 付近、`t = 1.0` で終点を返し、`NaN`/`Inf` を生成しないこと。
   - `t = NaN` および `t = -Inf` で始点、`t = +Inf` で終点を返すこと。
   - 有限のオーバーシュート（例：`t = 1.5` や `t = -0.5`）ではクランプせず外挿値を返すこと。
2. **大角度回転の精度維持**：
   - `Mat4::from_rotation_y((360_000_000.0_f32).to_radians())`、`Mat4::from_trs(Vec3::ZERO, Vec3::new(0.0, 360_000_000.0, 0.0), Vec3::ONE)`、`Mat4::from_trs(Vec3::ZERO, Vec3::new(0.0, 360_000_090.0, 0.0), Vec3::ONE)`、`Mat4::look_at_rh_with_roll(..., 360_000_000.0)` において、回転誤差が `1e-4` 未満で `0°` / `90°` と一致すること。
   - なお、`f32` 引数のラジアン関数は呼び出し側で既に精度劣化しているため、`from_trs` と `look_at_rh_with_roll`（度単位）では `f64::rem_euclid(360.0)` により厳密に還元すること、`from_rotation_*` でも `f64::rem_euclid(TAU)` で還元し有限性を保証すること。
3. **極遠方 `look_at_rh_with_roll`**：
   - `eye = Vec3::new(-f32::MAX, 0.0, 0.0)`、`target = Vec3::new(f32::MAX, 0.0, 0.0)`、`up = Vec3::UNIT_Y` で `look_at_rh_with_roll` を呼んだ際、減算オーバーフローで `-Z` へ倒れず、正規直交右手系かつ前方方向（`-back` 列）が `+X`（`(1, 0, 0)`）を向くこと。

### S5. カメラ・場面検証とアニメーション静止保持・補間安全性
1. **カメラ距離判定（`f64`）とゼロ長 `up` 検証**：
   - `position = (-f32::MAX, 0, 0), target = (f32::MAX, 0, 0)` の `Camera3D` と `CameraKeyframe` を `validate_camera` / `Scene3D::validate` が受理すること。
   - `position == target` および距離² `<= 1e-10` のカメラ（本体・キーフレーム両方）を `InvalidConfig` で拒否すること。
   - `up = Vec3::ZERO` の `Camera3D` を `validate_camera` / `Scene3D::validate` が `InvalidConfig` で拒否すること。
2. **微小幅 `hold: true` 区間の静止保持**：
   - `kf0 = (t = 1.0, pos = A, hold = true)`、`kf1 = (t = 1.0 + 5e-10, pos = B, hold = false)`、`kf2 = (t = 2.0, pos = C, hold = false)` のカメラキーフレーム列において、`time_sec = 1.0` で `A` が返り、`time_sec = 1.0 + 5e-10` 以降では `B` へ遷移すること。
   - 一方、`hold: false` の完全同一時刻キーフレームにおける既存契約（#727：transform は 1 番目、camera は 2 番目）は変わらないこと。
3. **カメラ `fov_y_deg` / `roll_deg` の極端値補間**：
   - `roll_deg` が `-3e38` から `3e38` の 2 キーフレーム間で、開始時刻・中間時刻・終了時刻すべてで `NaN`/`Inf` を返さず、`t = 0.5` で `0.0` 付近になること。

## 検証方法と完了条件

- `crates/shitateya-core/tests/scene3d_parse_math_qa_947_scenarios.rs` を追加し、実装前に期待理由で失敗（Red）することを確認後、5 ファイルの最小修正で通過（Green）させる。
- `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、新規および既存の `scene3d` / `model3d` / `3d` テスト全件、`export_bindings`（`src/generated/bindings.ts` 差分なし）、`Cargo.lock` 無変更を確認する。
- 実端末（Terminal.app）で検証出力を撮影し、`m-horikawa@Mac` 等を伏せたうえで赤枠・吹き出し付き画像を添付してレビュー依頼へ進める。
