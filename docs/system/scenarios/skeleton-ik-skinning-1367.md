# 利用者シナリオ: Pure-Rust 2D スケルトン解析的 2 ボーン IK・角度制約付き FABRIK 多関節 IK・LBS メッシュスキニング変形 RGBA8 エンジン（#1367）

## 対象範囲

- 対象:
  - `shitateya-core` 描画ドメイン層（`crates/shitateya-core/src/features/render/domain/`）における純粋演算・MIT のみの 2D スケルトン IK ＆ Linear Blend Skinning（LBS）メッシュ変形 RGBA8 実画像エンジン（新規外部クレート追加なし、`Cargo.toml` / `Cargo.lock` 無変更）。
  - 以下の 4 ファイルのみを追加・最小更新する:
    - `docs/system/scenarios/skeleton-ik-skinning-1367.md`（本シナリオ）
    - `crates/shitateya-core/src/features/render/domain/skeleton_ik_skinning.rs`
    - `crates/shitateya-core/src/features/render/domain/mod.rs`（`pub mod skeleton_ik_skinning;` と公開再エクスポートの最小追記のみ）
    - `crates/shitateya-core/tests/skeleton_ik_skinning_1367_scenarios.rs`
- 対象外:
  - `src/`・`src-tauri/`・`crates/shitateya-cli/`・`crates/shitateya-core/src/app/`・`timeline/`・`audio_dsp/`・`agent_bridge/` およびその他既存描画ドメインモジュール群。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（独立モジュール追加のみで完結）。
- **根拠**: 既存の `crates/shitateya-core/src/features/render/domain/` はクリーンアーキテクチャ境界検査を通過しており、2D スケルトン階層 FK・解析的 2 ボーン IK・角度制約付き FABRIK 多関節 IK・LBS 三角形メッシュ RGBA8 スキニングを一体で扱うモジュールは存在しない。既存モジュールへ手を入れずに新規純粋計算モジュールと最小限の再公開のみを追加するのが最小かつ安全な境界である。

## 事前条件・共通契約

- 検証入力はすべて決定論的に生成した合成 RGBA8 画像および固定パラメータとし、外部ネットワーク・外部ファイル・乱数に依存しない。
- **座標系・回転・外積符号規約**:
  - 右手スクリーン座標系（`+X` 右、`+Y` 下）。正の回転角は `+X` から `+Y` 方向へ回転する（画面上で時計回り）。
  - 画像画素 `(px, py)` は `[0, width - 1] × [0, height - 1]` に位置し、`px` が列、`py` が行を表す。
  - 2D 外積 `cross(u, v) = u.x * v.y - u.y * v.x`。
- **角度クランプ共通規約（`±π` 跨ぎ対応）**:
  - 関節制限区間 `[min_local_angle, max_local_angle]`（`min <= max`）に対し、区間幅が `2π` 以上の場合は無制約とする。
  - 区間幅が `2π` 未満の場合は、区間中心 `mid = 0.5 * (min + max)` 基準で `angle` を最短弧 `mid + wrap_pi(angle - mid)` へ正規化し、`[min, max]` へクランプする（区間が `±π` を跨ぐ場合でも一貫動作）。
  - 元の正規化後角度が `[min, max]` 外にあった場合に `clamped = true` とみなす。
- **浮動小数・決定論性契約**:
  - すべての出力・レポートの `f64` 値は有限（`is_finite()`）であり、`-0.0` をビットレベルで含まない（`val.to_bits() != (-0.0_f64).to_bits()`）。
  - すべての `-0.0` 入力は受理して `+0.0` へ正規化して扱い、`+0.0` 入力時とレポート `to_bits()` および RGBA8 出力バイト列が完全一致する。
  - `NaN` / `-NaN` / `±Infinity` は符号ビットに依存せず `!v.is_finite()` で `RenderError::InvalidRequest` として拒否する。
  - 同一入力を 2 回実行したとき、全レポート値（`to_bits()`）と出力 RGBA8 バイト列が完全一致する。
- **スケルトン階層・FK 契約**:
  - 最大ボーン数: `MAX_SKELETON_BONES = 32`。空スケルトン（0 ボーン）および 33 ボーン以上は拒否する。
  - 各ボーン（`BoneDef`）は `parent: Option<usize>`、`length: f64`、`local_bind_angle: f64`、`min_local_angle: f64`、`max_local_angle: f64`、`root_origin: Point2D` を持つ。
  - 厳密検証:
    - 範囲外親（`parent >= bones.len()`）・自己親（`parent == Some(i)`）・循環参照（任意長サイクル）を `RenderError::InvalidRequest` で拒否する。
    - 非有限または `length <= 0.0` のボーン長を拒否する。
    - **全ボーン（子ボーン含む）** について `root_origin.x` / `root_origin.y` の有限性を検証し `-0.0` を正規化する。
    - 非有限の `local_bind_angle` / `min_local_angle` / `max_local_angle`、および `min_local_angle > max_local_angle` を拒否する。
    - 複数のルートボーン（`parent == None`）も許容する（ただし 2 ボーン IK／FABRIK のチェーンは連続した親子関係 `bones[chain[k]].parent == Some(chain[k - 1])` であること）。
  - 順運動学（`evaluate_fk`）:
    - 各ボーンのワールド始点 `head`、ワールド先端 `tail`、ワールド角度 `world_angle`、2D 剛体変換行列 `Affine2D`（`T_i`: ローカル X 軸 `[0, length]` をワールド始点・角度へ写像）をトポロジカル順に算出する。
    - `world_angle = parent_world_angle + local_angle`。
    - ボーン長保存: `hypot(tail.x - head.x, tail.y - head.y)` と `length` の誤差 `< 1e-9 px`。
- **解析的 2 ボーン IK 契約（`solve_two_bone_ik`）**:
  - 入力検証: `proximal >= len` / `distal >= len` / `proximal == distal` / `bones[distal].parent != Some(proximal)` / `local_angles.len() != bones.len()` / 非有限 `target`・`local_angles` をすべて `RenderError::InvalidRequest` で拒否する。
  - 余弦定理による閉形式解（上位親ボーンが存在する場合はその現在のワールド座標・角度を固定基準とする）:
    - `d = hypot(target.x - prox.x, target.y - prox.y)`、`theta_target = atan2(target.y - prox.y, target.x - prox.x)`。
    - **曲げ方向の符号規約（右手スクリーン座標 `+X` 右・`+Y` 下で一意固定）**:
      - `BendDirection::Clockwise`: `prox_world = theta_target - alpha`、`distal_local = +(π - interior) >= 0.0`（画面上で関節が時計回りに折れ、非直線到達可能時は `cross(mid - prox, target - prox) > 0.0`）。
      - `BendDirection::CounterClockwise`: `prox_world = theta_target + alpha`、`distal_local = -(π - interior) <= 0.0`（画面上で関節が反時計回りに折れ、非直線到達可能時は `cross(mid - prox, target - prox) < 0.0`）。
    - **到達不可距離・特異点射影規約**:
      - `d > L1 + L2`（伸展限界超過）: `prox_world = theta_target`、`distal_local = 0.0`。無制約時の理論射影点 `prox + (cos θ, sin θ) * (L1 + L2)` との誤差 `< 1e-6 px`。
      - `0.0 < d < |L1 - L2|`（折畳み限界内側）: `L1 >= L2` なら `prox_world = theta_target`、`L1 < L2` なら `prox_world = theta_target + π`、`distal_local = +π`（`Clockwise`）または `-π`（`CounterClockwise`）。無制約時の理論射影点 `prox + (cos θ, sin θ) * |L1 - L2|` との誤差 `< 1e-6 px`。
      - 特異点 `d == 0.0`: 決定論的方向 `theta_dir = parent_world_angle + local_angles[proximal]` を用いる。`L1 == L2` のときは完全折畳みで先端は `prox == target`（誤差 `< 1e-6 px`）。`L1 != L2` のときは `theta_dir` 方向に距離 `|L1 - L2|` の点へ射影する（誤差 `< 1e-6 px`）。
    - **角度制限クランプと `clamped_count`**:
      - 上記で求めた `proximal` および `distal` の各ローカル角度をそれぞれ共通規約で独立に `[min_local_angle, max_local_angle]` へクランプする。
      - `clamped_count` は実際に制限境界へクランプされた関節数（`0..=2`）と厳密一致する。
    - すべての場合において、`evaluate_fk` 再評価後のボーン長保存誤差 `< 1e-9 px`、非有限値・`-0.0` ゼロ。無制約かつ到達可能な目標では先端誤差 `< 1e-6 px`。
- **角度制約付き FABRIK 多関節 IK 契約（`solve_fabrik_ik`）**:
  - 対象: 連続親子関係を持つ長さ `2..=16` ボーンのチェーン `chain_bone_indices`（`MIN_FABRIK_CHAIN_BONES = 2`、`MAX_FABRIK_CHAIN_BONES = 16`）、目標点 `target: Point2D`、最大反復回数 `max_iterations`（`1..=512`）、収束許容誤差 `tolerance_px`（有限かつ `> 0.0`）。
  - 入力検証: チェーン長外、範囲外ボーンインデックス、重複ボーンインデックス、非連続親子関係、`local_angles.len() != bones.len()`、非有限値・範囲外パラメータを拒否する。
  - アルゴリズム: 各反復で Forward Reaching（先端→目標へボーン長射影）→ Backward Reaching（ルート固定位置から先端へ各関節の相対角度 `[min_local_angle, max_local_angle]` を共通規約で強制クランプ＋ボーン長射影）を実行する。厳しい角度制限下での収束安定性のため、各反復で角度制限付き CCD 補助ステップを適用する（毎ステップで全ボーン長・角度制限を厳密維持）。
  - **`reached` と FK 再評価契約**:
    - 返却された `local_angles` を `evaluate_fk` へ再投入して算出したチェーン先端と `target` の距離を `end_effector_error` とし、`reached == (end_effector_error <= tolerance_px)` を厳密満たす。
    - ルート関節位置誤差 `< 1e-9 px`、**全ボーン長保存誤差 `< 1e-5 px`**、**角度制限逸脱 0 件**。
- **LBS 2D メッシュスキニング RGBA8 実画像変形契約（`deform_rgba8_with_skeleton`）**:
  - 入力寸法・予算の事前拒否（**バイト長検査より先**に実施し、エラー文言に種別を含めて区別可能にする）:
    1. `width == 0 || height == 0` → `"dimensions"` を含む `RenderError::InvalidRequest`。
    2. `width * height`（`checked_mul`）オーバーフローまたは `> MAX_SKINNING_PIXELS`（`16_777_216 = 4096 × 4096`）→ `"pixel budget"` を含むエラー。
    3. `mesh_cols == 0 || mesh_rows == 0 || mesh_cols > MAX_MESH_DIVISIONS || mesh_rows > MAX_MESH_DIVISIONS`（`MAX_MESH_DIVISIONS = 256`）→ `"mesh divisions"` を含むエラー。
    4. `(mesh_cols + 1) * (mesh_rows + 1)`（`checked_mul`）オーバーフローまたは `> MAX_SKINNING_VERTICES`（`65_536`）→ `"vertex budget"` を含むエラー（`255 × 255` = `65_536` 頂点は受理、`256 × 256` = `66_049` 頂点はこの検査で拒否）。
    5. `width * height * 4`（`checked_mul`）と `src.len()` 不一致 → `"buffer length"` を含むエラー。
  - ウェイト定義（`SkinningWeightSource`）:
    - `AutoDistance { falloff_power, influence_radius }`:
      - `falloff_power` は有限かつ `0.0 < falloff_power <= 16.0`。
      - `influence_radius` が `Some(r)` の場合、`r` は有限かつ `r > 0.0`。
      - 頂点 `V_{0,i}` から各ボーンのバインド線分 `[head_j, tail_j]` への最短距離 `d_j` を算出。
      - `d_j == 0.0` となるボーンが `k >= 1` 本ある場合は、それらのボーンへ均等重み `1.0 / k`（他は `0.0`）を割り当てゼロ除算を回避。
      - 全ボーンが `influence_radius` 外の場合は、最近傍ボーン（同距離なら最小ボーンインデックス）へ重み `1.0` を割り当てる。
      - それ以外は半径内ボーンに滑らかな重み `1.0 / d_j.powf(falloff_power)`（`influence_radius` 指定時は `(1.0 - (d_j / r)).max(0.0)` 係数付き）を掛け、総和 `1.0` へ正規化する。
    - `Explicit(Vec<Vec<f64>>)`:
      - 行数 == `(mesh_cols + 1) * (mesh_rows + 1)`、各行列数 == `bones.len()`、全要素が有限かつ `>= 0.0`、各行の合計が有限かつ `> 0.0` であることを検証し、各行を合計 `1.0` へ厳密正規化する。
  - スキニング変換と重心座標ラスタライズ:
    - `M_j = T_pose,j * T_bind,j^{-1}`、`V_pose,i = ∑_j w_{ij} * (M_j * V_{0,i})`。
    - 各グリッドセルを 2 三角形に分割し、変形三角形を重心座標（境界クラック防止トレランス付き）でラスタライズし、逆写像 `V_0 = b0*V_{0,a} + b1*V_{0,b} + b2*V_{0,c}` を算出。
    - **境界外サンプリング規約**: 逆写像座標 `(sx, sy)` が `[0.0, width - 1.0] × [0.0, height - 1.0]` の外にある場合は透明 `[0.0, 0.0, 0.0, 0.0]` として扱う（範囲外の端画素を伸ばさない）。
    - **重なり画素・折れ込み決定論的優先順位**: 同一出力画素を複数三角形が覆う場合、(1) 非反転三角形（ポーズ面積符号とバインド面積符号が一致）を反転三角形より優先、(2) 同じ向きなら高い補間不透明度（`alpha`）を優先、(3) 同値なら三角形インデックス昇順を採用する。
  - **未変形ポーズ恒等短絡**:
    - 全ボーンで `pose_local_angles[j] == bones[j].local_bind_angle`（`+0.0` と `-0.0` は同一視）の場合、サンプリングをバイパスして `alpha > 0` 画素をビット完全一致でコピーし、`alpha == 0` 画素を `[0, 0, 0, 0]` へ正規化する。
  - **補間と Straight Alpha 厳密保護**:
    - `SkinningFilter::Bilinear` / `SkinningFilter::BicubicCatmullRom`（`a = -0.5`、負ローブクランプ付き）。
    - 入力画素は必ず premultiplied `(R*A, G*A, B*A, A)` として補間し、`alpha == 0` 画素の隠し RGB を一切読み込まない。
    - 補間後 `alpha > 0.0` の場合のみ `straight = (premul / alpha).clamp(0.0, 1.0)` へ戻し、量子化後 `out_a == 0` の画素はすべて `[0, 0, 0, 0]` へ正規化する。

## シナリオ一覧

### S1: スケルトン階層検証と順運動学（FK）の厳密性
1. 正常な 3 ボーン・5 ボーン階層（分岐・複数ルート含む）および境界上限ちょうど **32 ボーン** のスケルトンで FK を評価し、ワールド始点・先端・角度・剛体変換行列が理論値と一致、全ボーン長誤差 `< 1e-9 px`、全出力 `f64` 有限・`-0.0` 不在であることを確認する。
2. 異常入力（空スケルトン、33 ボーン超過、範囲外親、自己親、2/3 ボーン循環参照、ゼロ長・負長・`NaN`/`-NaN`/`±Inf` ボーン長、`min_local_angle > max_local_angle`、子ボーンを含む非有限 `root_origin`、非有限角度）をすべて `RenderError::InvalidRequest` で拒否することを確認する。

### S2: 解析的 2 ボーン IK ソルバー（曲げ方向・角度制限・到達不可・特異点・入力検証）
1. 到達可能領域の複数目標（45° / 90° / 伸展近傍）で、`Clockwise` は `distal_local >= 0` かつ `cross(mid - prox, target - prox) > 0`、`CounterClockwise` は `distal_local <= 0` かつ `cross(mid - prox, target - prox) < 0` となること、双方で先端誤差 `< 1e-6 px`・ボーン長誤差 `< 1e-9 px` を達成することを確認する。
2. 角度制限（`[min, max]`、および `±π` を跨ぐ区間）をまたぐ目標で、両関節が制限内にクランプされ、`clamped_count` が実クランプ関節数（`0`/`1`/`2`）と厳密一致することを確認する。
3. 到達不可の遠方目標（`d > L1 + L2`）および近傍目標（`d < |L1 - L2|`）および特異点（`d == 0.0` の `L1 == L2` と `L1 != L2` の双方）で、理論射影点誤差 `< 1e-6 px`・ボーン長誤差 `< 1e-9 px`・非有限値/`-0.0` ゼロであることを確認する。
4. 上位親ボーン（体幹）が回転済みのケースで先端誤差 `< 1e-6 px` を確認する。
5. 固有の不正入力（範囲外インデックス、`proximal == distal`、非連続親子、`local_angles.len() != bones.len()`、非有限 `target`・`local_angles`）を拒否することを確認する。

### S3: 角度制約付き FABRIK 多関節 IK ソルバー（2〜16 関節・FK 再評価・到達限界・親回転）
1. 4 ボーン腕チェーン・8 ボーン尻尾チェーン・最大 **16 ボーン** チェーンで、到達可能目標へ収束し、**返却 `local_angles` の `evaluate_fk` 再評価** で先端誤差 `<= tolerance_px`（かつ `< 1e-3 px`）、`reached == true`、ルート誤差 `< 1e-9 px`、全ボーン長誤差 `< 1e-5 px`、**角度制限逸脱 0 件** を確認する。
2. 制約ケースを 3 種に分けて検証する:
   - (a) 到達可能だが一部関節が制限境界へ張り付くケース → `reached == true`・先端誤差 `<= tolerance_px`・角度逸脱 0 件。
   - (b) 無制約の遠方到達不可目標 → `reached == false`・先端が理論最大到達点 `root + dir * sum(lengths)` と `< 1e-3 px` 以内で一致・ボーン長誤差 `< 1e-5 px`・角度逸脱 0 件。
   - (c) 厳しい角度制限で可動域外となる目標 → `reached == false`・ボーン長誤差 `< 1e-5 px`・角度逸脱 0 件・初期姿勢より目標へ有意に接近。
3. 上位親ボーン回転済みチェーンおよび `±π` 跨ぎ角度制限でも、FK 再評価で角度逸脱 0 件・ボーン長誤差 `< 1e-5 px`・到達可能目標へ `< 1e-3 px` 収束することを確認する。
4. 不正チェーン（長さ 1、長さ 17、範囲外、重複、非連続親子、`local_angles.len() != bones.len()`、`max_iterations == 0` / `513`、非有限・非正 `tolerance_px`）を拒否することを確認する。

### S4: LBS メッシュスキニング RGBA8 実画像変形（恒等・実ラスタライズ・折れ込み優先・追従・Straight Alpha）
1. クリーン入力のバインドポーズ同一変形（`+0.0` および `-0.0`）で全バイト完全一致（`mae == 0.0`）し、さらに短絡しない微小回転（`0.1°`）で実ラスタライズ経路に `0.5 px` ズレや反転がない（理論回転画像に対し `mae < 2.0`、重心誤差 `< 0.5 px`）ことを確認する。
2. 腕 RGBA8 画像を 45° および 90° 曲げたポーズで `Bilinear` と `BicubicCatmullRom` の両方式により変形し:
   - 手先マーカー重心が理論 FK 先端付近（誤差 `< 2.5 px`）へ物理追従する。
   - 描画アルファ総和保存率が `[0.85, 1.15]` に収まる。
   - 曲がった腕内部に 1 画素クラック（四近傍すべて `alpha >= 200` に囲まれた `alpha == 0`）が 0 件。
   - 高コントラスト境界で `BicubicCatmullRom` の負ローブクランプによるオーバーシュート／アンダーフロー破綻がなく、半透明（`alpha == 128`）内部の色が二重プリマルチプライで暗化しない。
3. `AutoDistance`（`d_j == 0.0` 線分上頂点のゼロ除算回避・全半径外頂点の最近傍 `1.0` 割当・不正 `falloff_power` / `influence_radius` 拒否）および `Explicit`（非正規化行 `[2.0, 6.0]` と `[0.25, 0.75]` の出力一致・行数/列数/負値/`NaN`/全ゼロ行拒否）を確認する。
4. **三角形重なり／折れ込み優先順位**（非反転 vs 反転高アルファ、非反転同士のアルファ大小、同向き・同アルファ時のインデックス昇順）の 3 条件すべてを直接衝突させて期待画素が選ばれることを確認する。
5. クリーン透過 `[0, 0, 0, 0]` 入力と隠し RGB `[255, 0, 255, 0]` 入力の出力を、恒等・45°・90° × 両補間方式で比較し、**全バイト完全一致（差分 0 バイト）** かつ全出力 `alpha == 0` 画素が `[0, 0, 0, 0]` であることを確認する。

### S5: OOM 事前拒否順序・境界値・`-0.0`/`NaN` ゼロ・完全ビット決定論性
1. 短いダミー `src` を渡した状態で、0 幅/0 高（`"dimensions"`）、`u32::MAX` オーバーフロー／画素予算超過（`"pixel budget"`）、分割数 0／`257`（`"mesh divisions"`）、`256 × 256` 頂点予算超過（`"vertex budget"`）、および有効寸法＋誤長バッファ（`"buffer length"`）をエラー文言含めて事前順序どおり拒否すること、境界ちょうど `255 × 255`（`65_536` 頂点）が受理されることを確認する。
2. `-0.0` 入力時と `+0.0` 入力時で出力レポート `to_bits()`・RGBA8 バイト列が完全一致し `-0.0` ビットが残らないこと、符号付き `-NaN` / `±Inf` が全 API の主要数値入力（`falloff_power`、`influence_radius`、`Explicit` ウェイト含む）で拒否されることを確認する。
3. 2 ボーン IK、FABRIK、LBS 実画像変形（通常＋折れ込みケース含む）を同一入力で 2 回実行し、出力 RGBA8 バイト列およびレポート全フィールド（`to_bits()`）が完全一致することを確認する。

## 成功の外部観測条件

- `crates/shitateya-core/tests/skeleton_ik_skinning_1367_scenarios.rs` が上記 S1〜S5 をすべて通過し、実測指標を出力すること。
- `cargo clippy --package shitateya-core --all-targets -- -D warnings` が 0 warnings、`cargo fmt --all -- --check` および `python3 scripts/arch-check.py` が通過すること。
- 変更前・実装後の実端末画面キャプチャ（赤枠・吹き出し付き）が PR 本文に添付され、`gemini-4-neon-high` 独立監査で `APPROVED` を取得すること。
