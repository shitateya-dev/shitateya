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
- **座標系**:
  - 右手スクリーン座標系（`+X` 右、`+Y` 下、角度はラジアンで `+X` から `+Y` 方向へ増加）。
  - 画像画素 `(px, py)` は `[0, width - 1] × [0, height - 1]` に位置し、`px` が列、`py` が行を表す。
- **浮動小数・決定論性契約**:
  - すべての出力・レポートの `f64` 値は有限（`is_finite()`）であり、`-0.0` をビットレベルで含まない（`val.to_bits() != (-0.0_f64).to_bits()`）。
  - すべての `-0.0` 入力は受理し、`+0.0` へ正規化して扱う。`NaN` / `-NaN` / `±Infinity` は符号ビットに依存せず `!v.is_finite()` で `RenderError::InvalidRequest` として拒否する。
  - 同一入力を 2 回実行したとき、全レポート値（`to_bits()`）と出力 RGBA8 バイト列が完全一致する。
- **スケルトン階層・FK 契約**:
  - 最大ボーン数: `MAX_SKELETON_BONES = 32`。空スケルトン（0 ボーン）および 33 ボーン以上は拒否する。
  - 各ボーン（`BoneDef`）は `parent: Option<usize>`、`length: f64`、`local_bind_angle: f64`、`min_local_angle: f64`、`max_local_angle: f64`、およびルート位置 `root_origin: Point2D`（`parent == None` のルートボーンに対して使用。子ボーンでは親先端に接続するため無視するか有限値であることを検証する）を持つ。
  - 厳密検証:
    - 範囲外親（`parent >= bones.len()`）・自己親（`parent == Some(i)`）・循環参照（任意長サイクル）を `RenderError::InvalidRequest` で拒否する。
    - 非有限または `length <= 0.0` のボーン長を拒否する。
    - 非有限の `local_bind_angle` / `min_local_angle` / `max_local_angle` / `root_origin`、および `min_local_angle > max_local_angle` を拒否する。
    - 複数のルートボーン（`parent == None`）も許容する（ただし 2 ボーン IK／FABRIK のチェーンは連続した親子関係 `bones[chain[k]].parent == Some(chain[k - 1])` であること）。
  - 順運動学（`evaluate_fk`）:
    - 各ボーンのワールド始点 `head`、ワールド先端 `tail`、ワールド角度 `world_angle`、および 2D 剛体変換行列 `Affine2D`（`T_i`: ローカル X 軸 `[0, length]` をワールド始点・角度へ写像する回転＋並進）をトポロジカル順に算出する。
    - `world_angle` は `parent_world_angle + local_angle` とする（`local_angle` は各ポーズの相対角度、バインドポーズでは `local_bind_angle`）。
    - ボーン長保存: `hypot(tail.x - head.x, tail.y - head.y)` と `length` の誤差が `< 1e-9 px`。
- **解析的 2 ボーン IK 契約（`solve_two_bone_ik`）**:
  - 対象: 親子連続関係（`bones[distal].parent == Some(proximal)`）の 2 ボーンと目標点 `target: Point2D`、曲げ方向 `BendDirection::Clockwise | CounterClockwise`、現在（ベース）ポーズ `local_angles: &[f64]`。
  - 余弦定理による閉形式解で `proximal` / `distal` のローカル角度を算出する（`proximal` より上位の親ボーンが存在する場合はその現在のワールド位置・角度を固定基準として解く）。
  - 角度制限クランプ:
    - `proximal` および `distal` の両ローカル角度を各々の `[min_local_angle, max_local_angle]` 内へクランプする（親基準の相対角度を `[-π, π]` 最短弧で正規化してから範囲判定し、制限範囲が `[-π, π]` を超える場合はその範囲で直接判定する）。
    - 角度制限が十分に広く到達可能な距離（`|L1 - L2| <= d <= L1 + L2`）では、先端目標誤差 `< 1e-6 px` を満たす。
    - 到達可能距離で角度制限に当たる場合、制約内（`proximal` / `distal` 両方クランプ）の解を返し、`clamped_count` に実際に制限へ張り付いた関節数を記録する。
    - 到達不可距離（`d > L1 + L2` または `d < |L1 - L2|`）では最大到達点（完全伸展）または最小到達点（完全折畳み）へ厳密射影し、角度制限を適用した上でボーン長を厳密保存する。
    - 特異点（`d == 0.0`）でも `NaN` / `±Infinity` / `-0.0` を発生させない。
  - すべてのボーン長保存誤差 `< 1e-9 px`。
  - `BendDirection::Clockwise` と `CounterClockwise` では、同一入力・非直線到達可能目標に対し、`proximal -> mid` ベクトルと `proximal -> target` ベクトルの符号付き外積の符号が反転する。
- **角度制約付き FABRIK 多関節 IK 契約（`solve_fabrik_ik`）**:
  - 対象: 親子連続関係を持つ長さ `2..=16` ボーンのチェーン `chain_bone_indices`（上限 `MAX_FABRIK_CHAIN_BONES = 16`、下限 `MIN_FABRIK_CHAIN_BONES = 2`）、目標点 `target: Point2D`、最大反復回数 `max_iterations`（`1..=512`）、収束許容誤差 `tolerance_px`（有限かつ `> 0.0`）。
  - 入力検証: チェーン長外、範囲外ボーンインデックス、重複ボーンインデックス、非連続親子関係、非有限値・範囲外パラメータを拒否する。
  - 各反復で Forward Reaching（先端を目標へ引き寄せて逆向きにボーン長射影）→ Backward Reaching（ルートを固定位置へ戻し、ルートから先端方向へ各関節の相対角度 `[min_local_angle, max_local_angle]` を強制クランプしてボーン長射影）を実行する。
  - 到達可能かつ無理のない制約の目標に対し、角度制限が厳しい場合でも安定して収束できるよう、必要に応じて相対角度制約を考慮した局所座標降下（CCD 補助ステップ）を組み合わせる（ただし毎ステップ必ず全ボーンの角度制限とボーン長を厳密保持）。
  - 不変条件:
    - ルート関節位置誤差 `< 1e-9 px`。
    - **全ボーン長保存誤差 `< 1e-5 px`**。
    - **角度制限逸脱 0 件**（全チェーンボーンのローカル角度が `[min_local_angle, max_local_angle]` 内）。
    - 到達可能かつ制約内目標への収束誤差 `< 1e-3 px`（到達不可目標は到達限界上かつ角度制約内の最良点へ収束し、エラーではなく収束結果と `reached: false` を返す）。
- **LBS 2D メッシュスキニング RGBA8 実画像変形契約（`deform_rgba8_with_skeleton`）**:
  - 入力寸法・予算の事前拒否（**バイト長検査より先**に実施）:
    - `width == 0 || height == 0`、`mesh_cols == 0 || mesh_rows == 0` を拒否。
    - `width * height`（`checked_mul`）が `MAX_SKINNING_PIXELS = 16_777_216`（`4096 × 4096`）を超える場合を拒否。
    - `mesh_cols > MAX_MESH_DIVISIONS` または `mesh_rows > MAX_MESH_DIVISIONS`（`MAX_MESH_DIVISIONS = 255`）、および `(mesh_cols + 1) * (mesh_rows + 1)`（`checked_mul`）が `MAX_SKINNING_VERTICES = 65_536` を超える場合を拒否。
    - 次に `expected_bytes = width * height * 4`（`checked_mul`）と `src.len()` の一致を検証。
  - ウェイト定義（`SkinningWeightSource`）:
    - `AutoDistance { falloff_power, influence_radius }`: 各頂点 `V_{0,i}` から各ボーンのバインドポーズ線分 `[head_j, tail_j]` への最短距離 `d_j` を算出し、滑らかな逆距離／半径減衰重み（`influence_radius` 指定時は半径外を切り捨て、全ボーン半径外の場合は最近傍ボーンに重み `1.0` を割り当ててゼロ除算・孤立頂点を防止）を正規化（`∑_j w_{ij} = 1.0`）する。
    - `Explicit(Vec<Vec<f64>>)`: 頂点数 × ボーン数の明示重み行列を受け取り、次元一致・全有限・非負・各頂点合計 `> 0.0` を検証したうえで各行を `∑_j w_{ij} = 1.0` へ厳密正規化する。
  - スキニング変換とラスタライズ:
    - 各ボーンの相対剛体変換 `M_j = T_pose,j * T_bind,j^{-1}` を算出。
    - 各バインド頂点 `V_{0,i}` の変形位置 `V_{pose,i} = ∑_j w_{ij} (M_j * V_{0,i})` を算出。
    - 各グリッドセルを 2 つの三角形に分割し、変形三角形を重心座標（エッジ隙間防止の微小トレランス付き）でラスタライズして逆写像 `V_0 = b0*V_{0,a} + b1*V_{0,b} + b2*V_{0,c}` から元画像をサンプリングする。
    - 重なり画素（関節の折れ込み等）では「非反転三角形（ポーズ面積符号とバインド面積符号が一致）を反転三角形より優先し、同一向きならより高い不透明度、同値なら三角形インデックス昇順」で決定論的に採用する。
  - **未変形ポーズ恒等性**:
    - すべてのボーンのポーズ角度がバインド角度とビット一致（または差が `0.0`）する場合、サンプリングを経ず入力をコピーする恒等短絡を行い、出力 RGBA8 は `alpha > 0` 画素で完全ビット一致（`mae == 0.0`）、`alpha == 0` 画素は `[0, 0, 0, 0]` へ正規化する（クリーン透過入力では全バイト完全一致）。
  - **補間と Straight Alpha 厳密保護**:
    - `SkinningFilter::Bilinear` / `SkinningFilter::BicubicCatmullRom`（負ローブクランプ付き、`a = -0.5`）。
    - 入力画素は必ず premultiplied `(R*A, G*A, B*A, A)` として補間し、入力 `alpha == 0` 画素の隠し RGB を一切読み込まない。
    - 補間後に `alpha > 0.0` の場合のみ `straight = (premul / alpha).clamp(0.0, 1.0)` へ戻す。
    - 量子化後 `out_a == 0` の画素はすべて厳密に `[0, 0, 0, 0]` へ正規化する。

## シナリオ一覧

### S1: スケルトン階層検証と順運動学（FK）の厳密性
1. 正常な 3 ボーン・5 ボーン階層（ルート位置・親子チェーン・分岐あり）で FK を評価し、ワールド始点・先端・角度・2D 剛体変換行列が理論値と一致し、全ボーン長誤差 `< 1e-9 px`、全出力 `f64` 有限・`-0.0` 不在であることを確認する。
2. 異常入力（空スケルトン、33 ボーン超過、範囲外親、自己親、2 ボーン／3 ボーン循環参照、ゼロ長・負長・`NaN`/`Inf` ボーン長、`min_local_angle > max_local_angle`、非有限ルート座標・角度）をすべて `RenderError::InvalidRequest` で拒否することを確認する。

### S2: 解析的 2 ボーン IK ソルバー（曲げ方向・角度制限・到達不可・特異点）
1. 到達可能領域の複数目標（45° / 90° / 伸展近傍）で `BendDirection::Clockwise` / `CounterClockwise` の両方が先端目標誤差 `< 1e-6 px`、ボーン長誤差 `< 1e-9 px` を達成し、中間関節の外積符号が反転することを確認する。
2. 角度制限（`[min_local_angle, max_local_angle]`）をまたぐ目標に対し、解が厳密に制限内へクランプされ `clamped_count` が実クランプ関節数と一致することを確認する。
3. 到達不可の遠方目標（`d > L1 + L2`）および近傍目標（`d < |L1 - L2|`）および特異点（`d == 0.0`）で、最大／最小到達点へ厳密射影され、ボーン長誤差 `< 1e-9 px`、非有限値・`-0.0` ゼロであることを確認する。
4. 上位親ボーン（例: 肩より上の体幹ボーン）が回転済みの場合でも、そのワールド座標・角度を基準に先端誤差 `< 1e-6 px` で解けることを確認する。

### S3: 角度制約付き FABRIK 多関節 IK ソルバー（2〜16 関節・角度逸脱 0 件・長保存）
1. 4 ボーン腕チェーン・8 ボーン尻尾チェーン・16 ボーン最大チェーンのそれぞれで、到達可能目標へ収束誤差 `< 1e-3 px`、ルート位置誤差 `< 1e-9 px`、全ボーン長保存誤差 `< 1e-5 px`、**角度制限逸脱 0 件**を確認する。
2. 厳しい角度制限（関節が制限境界へ張り付くケース）および到達不可目標でも、ボーン長誤差 `< 1e-5 px`・角度制限逸脱 0 件を維持し、`reached == false` と有限解（`-0.0` 不在）を返すことを確認する。
3. 不正チェーン（長さ 1、長さ 17、範囲外ボーン、重複、非連続親子、`max_iterations == 0` または `> 512`、非有限・非正 `tolerance_px`）をすべて拒否することを確認する。

### S4: LBS メッシュスキニング RGBA8 実画像変形（恒等一致・45°/90°追従・Straight Alpha 保護）
1. クリーンなキャラクター腕 RGBA8 画像に対し、バインドポーズと同一ポーズで変形すると出力 RGBA8 が入力と全バイト完全一致（`mae == 0.0`）することを確認する。
2. 同じ腕画像に対し、2 ボーン IK／FABRIK で関節を 45° および 90° 曲げたポーズで `Bilinear` と `BicubicCatmullRom` の両方式により変形し、手先領域（描画ピクセル重心および先端領域画素）が目標先端座標付近へ物理的に追従移動すること（空画・未変形コピーとの大差分・非ゼロ描画画素保持）を確認する。
3. `AutoDistance`（影響半径・フォールオフ指定）と `Explicit` 明示ウェイトの両方が正常に正規化・変形でき、不正な明示ウェイト（行数・列数不一致、負値、`NaN`、全ゼロ行）が拒否されることを確認する。
4. 隠し RGB（例: `[255, 0, 255, 0]`）を全透明画素に埋めた境界画像で、恒等ポーズ・45° 曲げ・90° 曲げのすべてにおいて、隣接半透明・不透明画素へのマゼンタ滲みが 0 バイトであり、かつ全出力 `alpha == 0` 画素が厳密に `[0, 0, 0, 0]` へ正規化されることを確認する。

### S5: OOM 事前拒否・バリデーション・`-0.0`/`NaN` ゼロ・完全ビット決定論性
1. 0 幅・0 高・`width * height > MAX_SKINNING_PIXELS`・`mesh_cols`/`mesh_rows` の 0 または上限超過・頂点予算超過（すべてバイト長不一致より先に拒否されること）・バッファ長不一致を確実に `RenderError::InvalidRequest` で拒否することを確認する。
2. `-0.0` を含む全パラメータを入力しても受理されて出力レポートに `-0.0` ビットが一切残らず、`NaN` / `-NaN` / `±Infinity` は確実に拒否されることを確認する。
3. 2 ボーン IK、FABRIK、LBS 実画像変形のそれぞれを同一入力で 2 回実行し、出力 RGBA8 バイト列およびレポート全フィールド（`to_bits()`）が完全一致することを確認する。

## 成功の外部観測条件

- `crates/shitateya-core/tests/skeleton_ik_skinning_1367_scenarios.rs` が上記 S1〜S5 をすべて通過し、実測指標（IK 誤差、ボーン長誤差、角度逸脱数、恒等 MAE、腕重心追従距離、隠し色漏れ画素数）を出力すること。
- `cargo clippy --package shitateya-core --all-targets -- -D warnings` が 0 warnings、`cargo fmt --all -- --check` および `python3 scripts/arch-check.py` が通過すること。
- 変更前・実装後の実端末画面キャプチャ（赤枠・吹き出し付き）が PR 本文に添付され、`gemini-4-neon-high` 独立監査で `APPROVED` を取得すること。
