# 平面射影ホモグラフィ推定・外れ値除去・コーナーピン合成 利用者シナリオ (Issue #1321)

## 目的

映像合成担当者・広告動画制作者・モーショングラフィックス制作者が、動画内のスマートフォン画面・ポスター・屋外看板・ホワイトボードなど斜めに傾いた平面へ別の画像や動画を遠近歪み（パース）付きで高精度に貼り込み合成できるようにする。また、遮蔽や反射による誤検出点（外れ点）が 3 割以上混在する追跡対応点からも、正しい平面変換と正常点を決定論的に自動選別・復元できるようにする。

新規外部クレートは追加せず、純粋な Rust ドメイン処理（`crates/shitateya-core/src/features/timeline/domain/planar_homography.rs`）として提供する。

## 変更対象の範囲（4 ファイル限定）

- `docs/system/scenarios/planar-homography-warp-1321.md`（本シナリオ定義）
- `crates/shitateya-core/src/features/timeline/domain/planar_homography.rs`（新規：Hartley Normalized DLT、逆行列・射影変換、四角形幾何検証、決定論的 RANSAC＋Levenberg-Marquardt 再投影誤差精密化、RGBA8 逆写像コーナーピンワープ＆背景合成、時間軸キーフレーム補間）
- `crates/shitateya-core/src/features/timeline/domain/mod.rs`（`pub mod planar_homography;` と `pub use` 最小追加のみ）
- `crates/shitateya-core/tests/planar_homography_warp_1321_scenarios.rs`（新規：5 シナリオ実測ベンチマーク・異常系検証）
- 非接触：`Cargo.toml` / `Cargo.lock`、`src-tauri/`、`src/`、`crates/shitateya-core/src/app/`、`catalog_discovery.rs`、`bindings.ts`、`crates/shitateya-core/src/features/render/domain/`、`crates/shitateya-core/src/features/audio_dsp/domain/`

## 公開契約と座標規約

### 座標系と正規化規約

- 画像領域は連続座標 `[0.0, width] × [0.0, height]` とし、画素 `(x, y)` の中心を `(x + 0.5, y + 0.5)` に置く。
- 4 隅四角形は連続する頂点列 `[TL, TR, BR, BL]`（巡回順、時計回り・反時計回りのいずれでも可だが自己交差禁止）とする。
- ホモグラフィ行列 `Homography3x3 { pub m: [[f64; 3]; 3] }`：
  - `from_rows(rows: [[f64; 3]; 3]) -> Result<Self, TimelineError>` は全 9 要素の有限性のみ検査し、`-0.0` を `0.0` へ正規化して返す（`m[2][2]` 除算は行わない）。
  - `normalize(&self) -> Result<Self, TimelineError>` は全要素が有限かつ `|m[2][2]| > 1e-12` のとき全要素を `m[2][2]` で割って `m[2][2] == 1.0` に正規化し、`-0.0` を `0.0` へ正規化する（除算結果に非有限が生じた場合または `|m[2][2]| <= 1e-12` の場合は `Err(TimelineError::InvalidSpec(_))`）。
  - `inverse(&self) -> Result<Self, TimelineError>` は全要素の有限性を検査後、最大要素絶対値 `s = max |m[i][j]|` に対して `|det| <= (s^3).max(1.0) * 1e-12`（または非有限）を特異行列として `Err` で拒否し、余因子行列で逆行列を算出したうえで `normalize()`（`m[2][2] == 1.0` 正規化）を適用する。ただし原点と四角形の間に消失線がある合法な射影行列で `|inv[2][2]| <= 1e-12` の場合は `Err` ではなく `s_inv` で除算せずに余因子/det 値のまま保持し有限性・`-0.0` 正規化のみ適用する。
  - `mul(&self, other: &Self) -> Result<Self, TimelineError>` は行列積を計算し、全要素有限・`-0.0` 正規化して返す（射影同値比較では `mul(...).normalize()` で `I` と比較する）。
  - `transform_point(x, y)` は入力座標・行列全要素が有限、かつ同次分母 `w = m[2][0] * x + m[2][1] * y + m[2][2]` が有限かつ `w > 1e-12`（無限遠点 `w == 0.0`・極小正値 `0 < w <= 1e-12`・背面領域 `w < 0.0` の特異ガード）の場合に `[wx/w, wy/w]` を `-0.0` 正規化して返し、それ以外は `Err(TimelineError::InvalidSpec(_))` を返す。
  - `-0.0` の `0.0` 正規化は `Homography3x3` だけでなく、`transform_point`・`RansacHomographyReport`（`inlier_ratio`, `inlier_rmse_px`, `homography`）・`interpolate_planar_quad_keyframes` の全有限浮動小数出力へ適用する。
- すべての寸法チェックは `checked_mul` と `MAX_PLANAR_WARP_PIXELS` 上限検査を `src` / `bg` / `dst` のそれぞれに対して **バッファ長一致検査・メモリ確保より前に** 実行する。

### 定数

- `MAX_PLANAR_WARP_PIXELS: usize = 16_777_216`（`4096 × 4096`、`optical_flow.rs` の上限と統一）
- `MIN_QUAD_AREA_PX2: f64 = 1e-4`
- `MAX_EDGE_FEATHER_PX: f64 = 64.0`
- `DEFAULT_RANSAC_SEED: u64 = 0x51A7_E7A1_3210_9876`
- `MAX_RANSAC_ITERATIONS: usize = 10_000`
- `MAX_RANSAC_CORRESPONDENCES: usize = 100_000`
- `MAX_PLANAR_KEYFRAMES: usize = 10_000`
- `MAX_REFINE_ITERATIONS: usize = 50`

### 主要型と関数

- `Homography3x3`: `identity`, `from_rows`, `normalize`, `determinant`, `inverse`, `mul`, `transform_point`, `is_finite`
- `RansacHomographyConfig { max_iterations, inlier_threshold_px, min_inliers, refine_iterations, seed }`（`Default`・`validate`）：
  - `validate()`: `1 <= max_iterations <= MAX_RANSAC_ITERATIONS`、`inlier_threshold_px` が有限かつ `> 0.0`、`4 <= min_inliers <= MAX_RANSAC_CORRESPONDENCES`、`refine_iterations <= MAX_REFINE_ITERATIONS`。また実行時に `src_points.len() == dst_points.len()`、`min_inliers <= src_points.len() <= MAX_RANSAC_CORRESPONDENCES` を検査する。
- `RansacHomographyReport { homography, inlier_mask, inlier_count, inlier_ratio, inlier_rmse_px, iterations_run }`
  - インライア判定は **対称転送誤差** `max(d_fwd, d_bwd) <= inlier_threshold_px`（ここで `d_fwd = ||dst - H(src)||`, `d_bwd = ||src - H^{-1}(dst)||`、`H` の逆行列算出失敗や `w <= 1e-12` 特異時は外れ値扱い）。
  - `inlier_rmse_px` は選別後の最終推定 `homography` に対する **全インライアの順方向再投影誤差 RMSE**（単位：px）。
  - 最良モデル選別後、全インライアで Hartley Normalized DLT を再実行し、さらに `refine_iterations` 回の Levenberg-Marquardt 非線形精密化（順方向再投影誤差最小化、悪化する更新は棄却し単調非増加を保証）を行う。
- `WarpFilterMode`: `Bilinear` / `BicubicCatmullRom`
- `SupersampleMode`: `None` / `Ssaa2x2`
- `CornerPinWarpConfig { filter, supersample, edge_feather_px, opacity }`（`Default`・`validate`）
  - `validate()`: `edge_feather_px` が有限かつ `0.0..=MAX_EDGE_FEATHER_PX`、`opacity` が有限かつ `0.0..=1.0`。
- `PlanarQuadEasing`: `Linear` / `EaseInOut` / `CubicHermite`
- `PlanarQuadKeyframe { time_ms, corners: [[f64; 2]; 4], easing }`
  - 補間規約：区間 `[kf[i], kf[i+1]]`（`u = (time_ms - t_i) / (t_{i+1} - t_i)`）には **開始キーフレーム `kf[i].easing`** を適用する。
  - `Linear`: `p(u) = p_i + (p_{i+1} - p_i) * u`
  - `EaseInOut`: `s(u) = 3u^2 - 2u^3` による `p(u) = p_i + (p_{i+1} - p_i) * s(u)`
  - `CubicHermite`: 時刻 `time_ms` に対する有限差分接線（内部点 `m_k = (p_{k+1} - p_{k-1}) / (t_{k+1} - t_{k-1})`、端点片側差分；2 点時は線形と一致）を用い、`dt = t_{i+1} - t_i` として標準三次エルミート基底 `h00, h10, h01, h11` で補間する。
  - 要素数 `1` の場合はそのキーフレームの四角形を検証し、任意の有限 `time_ms` に対して同座標（`-0.0` 正規化）を返す。
- 主要関数：
  - `validate_planar_quad(corners: &[[f64; 2]; 4]) -> Result<(), TimelineError>`
  - `estimate_homography_dlt(src_points: &[[f64; 2]], dst_points: &[[f64; 2]]) -> Result<Homography3x3, TimelineError>`
  - `estimate_homography_from_quad(src_corners: &[[f64; 2]; 4], dst_corners: &[[f64; 2]; 4]) -> Result<Homography3x3, TimelineError>`
  - `estimate_homography_ransac(src_points: &[[f64; 2]], dst_points: &[[f64; 2]], config: &RansacHomographyConfig) -> Result<RansacHomographyReport, TimelineError>`
  - `compute_reprojection_rmse(homography: &Homography3x3, src_points: &[[f64; 2]], dst_points: &[[f64; 2]]) -> Result<f64, TimelineError>`
  - `warp_corner_pin_rgba8(src_rgba, src_width, src_height, dst_width, dst_height, dst_corners, config) -> Result<Vec<u8>, TimelineError>`
  - `composite_corner_pin_rgba8(bg_rgba, bg_width, bg_height, src_rgba, src_width, src_height, dst_corners, config) -> Result<Vec<u8>, TimelineError>`
  - `interpolate_planar_quad_keyframes(keyframes: &[PlanarQuadKeyframe], time_ms: f64) -> Result<[[f64; 2]; 4], TimelineError>`

### Straight Alpha 安全・フェザー・合成契約

- 入力 `src_rgba` / `bg_rgba` は Straight Alpha RGBA8 として扱い、読み込み時にプリマルチプライド浮動小数色へ変換する。元画像および背景画像の `alpha == 0` 画素に含まれる隠し RGB は、双線形／双三次補間・2×2 SSAA・フェザー・背景合成のいずれの経路でも結果へ漏洩しない。
- `warp_corner_pin_rgba8` および `composite_corner_pin_rgba8` の出力において、`alpha == 0` の画素は必ず `[0, 0, 0, 0]` へ正規化する。
- `edge_feather_px`（`0.0..=64.0`）は四角形の内側エッジからの最短距離 `d_in` に対して `clamp(d_in / edge_feather_px, 0.0, 1.0)` の線形減衰で被覆率を掛けるため、エッジに向かって単調減衰し、**フェザー有効時でも四角形の外側に前景画素が一切漏れない**。`composite_corner_pin_rgba8` では四角形描画外接矩形（バウンディングボックス）のみを走査し、四角形外の画素は背景バイト列を完全無変更で保持する（ただし出力 `alpha == 0` の背景画素も含め、走査外の背景はそのまま保持する。前景が重なって出力 `alpha == 0` になる画素は `[0, 0, 0, 0]` 正規化）。
- `BicubicCatmullRom` 補間時の負ローブによるリンギング・オーバーシュートは、プリマルチプライド空間で `pa ∈ [0.0, 1.0]`・`pr, pg, pb ∈ [0.0, pa]` にクランプし、非プリマルチプライド復元時のラップアラウンドや `rgb > a` 不整合を防ぐ。

## ボーイスカウト整理の確認

- 結論：**不要**
- 根拠：`crates/shitateya-core/src/features/timeline/domain/`（実モジュール 34 ファイル＋`mod.rs` の計 35 `.rs` ファイル）には平面射影ホモグラフィ・コーナーピン・RANSAC の既存実装および重複テストが存在しないため、既存構造を変更せずに独立モジュールとして安全に追加できる。

## 利用者シナリオ

### シナリオ 1 (S1): 4 点 Hartley Normalized DLT・逆行列・射影精度

- **場面**：映像合成担当者が、矩形元画像の 4 隅を強い遠近歪み（パース）・回転・非等方スケールを伴う斜め台形の 4 隅へ対応付ける。
- **操作**：`estimate_homography_from_quad` および `estimate_homography_dlt`（4 点および過剰決定 N = 12 点）で射影行列を算出し、`inverse()`・`mul(&inv)?.normalize()?`・`transform_point()`・`compute_reprojection_rmse()` を検証する。
- **期待結果**：
  - 再投影誤差 RMSE が `1e-6 px` 未満。
  - `H.mul(&H.inverse()?)?.normalize()?` が単位行列 `I` との最大要素差 `< 1e-9` で一致。
  - 強い遠近台形に対して射影成分 `h[2][0]`, `h[2][1]` がともに非ゼロ（アフィン退化していない）かつ `h[2][2] == 1.0`。
  - 過剰決定ケース（N = 12、ノイズなし）でも `reprojection_rmse < 1e-6 px` を達成。

### シナリオ 2 (S2): 決定論的 RANSAC 外れ値耐性（33.3% 極端外れ値）＆LM 精密化検証

- **場面**：
  1. 看板追跡の 24 対応点のうち、8 点（33.3%）に遮蔽や反射由来の 40〜200 px の極端な誤検出（外れ値）が混在している。
  2. 微小な観測ノイズ（例：`±0.35 px`）を含む 24 対応点（うち外れ値 8 点）で LM 非線形精密化の効果を検証する。
- **操作**：固定シードの `estimate_homography_ransac` を実行し、素の最小二乗 `estimate_homography_dlt`、および `refine_iterations = 0` vs `refine_iterations = 5` を定量比較する。さらに `min_inliers` 境界（16 正常点に対して `min_inliers = 16` で成功、`min_inliers = 17` で `Err`）を検証する。
- **期待結果**：
  - ノイズなし外れ値ケースで `inlier_count == 16`、`inlier_ratio` が `16/24`（許容誤差 `1e-12`）、`inlier_mask` が 16 正常点すべて `true`・8 外れ点すべて `false` で 100% 一致。
  - 正常点に対する `inlier_rmse_px < 1e-3 px`、かつ素の `estimate_homography_dlt` の正常点 RMSE の `1/100` 以下（圧倒的高精度を定量アサート）。
  - 微小ノイズケースで LM 精密化あり（`refine_iterations = 5`）の `inlier_rmse_px` がなし（`refine_iterations = 0`）以下（単調非増加、かつ実用上は厳密改善を確認）。
  - `min_inliers` 境界で `inliers == min_inliers` が `Ok`、`inliers == min_inliers - 1` が `Err(TimelineError::InvalidSpec(_))`。
  - `iterations_run >= 1` かつ `<= config.max_iterations`。

### シナリオ 3 (S3): RGBA8 射影コーナーピンワープ＆スクリーン差し替え合成

- **場面**：制作者が、(a) 等倍配置での無劣化確認、(b) 背景画像内の斜め遠近看板への差し替え貼り込み、(c) 高周波エッジ模様＋斜め遠近での補間方式・アンチエイリアシング・輪郭ぼかし・不透明度調整、(d) 透明領域（前景・背景双方）の隠し RGB 非漏洩と Catmull-Rom 負ローブ安全確認を行う。
- **操作**：`warp_corner_pin_rgba8` および `composite_corner_pin_rgba8` を実行する。
- **期待結果**：
  - 等倍ワープ（`dst_corners = [[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]]`, `SupersampleMode::None`, `edge_feather_px = 0.0`, `opacity = 1.0`）が元画像と **ビット完全一致**（`MSE == 0.0`, `PSNR = ∞`）する。
  - 斜め遠近看板への合成で、`edge_feather_px = 0.0` と `edge_feather_px > 0.0` の **両方で** 四角形外画素が背景と **ビット完全一致**（画素漏れ 0 件）し、内側中心画素が前景の色味と一致する。
  - 高周波チェッカー／細線パターン＋斜め遠近で、`Bilinear` と `BicubicCatmullRom`、`None` と `Ssaa2x2` の双方に実際の画素差分が生じる。
  - `edge_feather_px > 0.0` で内側エッジから中心に向けて前景寄与が単調増加し、`opacity = 0.0` で背景とビット完全一致、`opacity = 0.5` で中央画素の前景寄与が `0.5`（許容誤差 `±2/255`）。
  - 前景 `alpha == 0` の隠し RGB（`[255, 0, 0, 0]` vs `[0, 255, 0, 0]`）を差し替えた比較を、`Bilinear`・`BicubicCatmullRom`・`Ssaa2x2`・`edge_feather_px > 0.0`・`bg_rgba` 側 `alpha == 0` 隠し RGB の各経路で行い、すべて **ビット完全一致**し、出力 `alpha == 0` 画素（前景ワープ／重畳合成部）が `[0, 0, 0, 0]` である。
  - 急峻な 0/255 境界の `BicubicCatmullRom` 出力にラップアラウンドや異常値が出ない。

### シナリオ 4 (S4): 時間軸キーフレーム補間

- **場面**：動く看板に合わせて、3 つのキーフレーム（`Linear` / `EaseInOut` / `CubicHermite`）で 4 隅座標をアニメーションさせる。また単一キーフレームや大回転による途中凸性破綻も確認する。
- **操作**：`interpolate_planar_quad_keyframes` を先頭前・先頭・区間中点（`0.25, 0.5, 0.75`）・末尾・末尾後で呼び出す。
- **期待結果**：
  - 先頭前・末尾後の時刻はそれぞれ先頭・末尾キーフレームの 4 隅座標へクランプされる。1 キーフレームのみの配列も同様に同座標を返す。
  - 区間イージングは開始キーフレーム `kf[i].easing` に従い、`Linear` は比例補間、`EaseInOut`（`3u^2 - 2u^3`）は `u = 0.25` で `0.15625`・`u = 0.75` で `0.84375`、`CubicHermite` は有限差分接線に基づく滑らかな曲線を示す。
  - 全通常時刻の補間後四角形が `validate_planar_quad` を通過（厳密凸性保持）し、180° 反転など補間途中で凸性・面積が破綻する遷移は `Err(TimelineError::InvalidSpec(_))` を返す。
  - 空配列・非単調または重複時刻（`t[i+1] <= t[i]`）・非有限時刻・不正四角形（凹／自己交差等）・`MAX_PLANAR_KEYFRAMES` 超過は `Err(TimelineError::InvalidSpec(_))` を返す。

### シナリオ 5 (S5): 境界・異常入力・OOM 事前拒否・決定論性

- **場面**：不正な入力や過大解像度・同一入力の再実行に対して、クラッシュ・メモリ枯渇・非決定論的揺らぎが起きないことを確認する。
- **操作**：以下を各公開関数へ渡して検証する。
  - 凹四角形、蝶ネクタイ型の自己交差四角形、任意の 3 点が共線な四角形、面積が `MIN_QUAD_AREA_PX2` 未満の極小四角形
  - 非有限座標（`NaN`, `-NaN`, `±INFINITY`）の拒否（`from_rows`, `normalize`, `validate_planar_quad`, `estimate_homography_dlt`, `estimate_homography_ransac`, `interpolate_planar_quad_keyframes`）、および `-0.0` を含む座標の `0.0` 正規化確認（行列・`transform_point`・`RansacHomographyReport`・キーフレーム補間出力すべてで正のゼロのビット表現になること）
  - 画素予算上限超過（`4096 × 4097 = 16_781_312 > MAX_PLANAR_WARP_PIXELS`）および乗算オーバーフロー寸法（`65536 × 65536`, `u32::MAX × 2`）を `src` / `bg` / `dst` のそれぞれに渡し、バッファ長不一致より先に巨大確保なしで即座に `Err(TimelineError::InvalidSpec(_))` を返し、メッセージでバッファ長不一致と区別できること
  - `MAX_RANSAC_ITERATIONS` 超過・`MAX_RANSAC_CORRESPONDENCES` 超過・`MAX_REFINE_ITERATIONS` 超過・`MAX_PLANAR_KEYFRAMES` 超過の拒否
  - バッファ長不一致・空寸法（`0×N`, `N×0`）・不正な `edge_feather_px`（負値・`> 64.0`・`NaN`・`±INFINITY`）・不正な `opacity`（負値・`> 1.0`・`NaN`・`±INFINITY`）
  - `transform_point` の特異点ガード：`w == 0.0`（無限遠）・`0 < w <= 1e-12`（正の極小）・`w < 0.0`（背面領域）の 3 ケースすべてで `Err`、および特異行列の `inverse()` / `|m[2][2]| <= 1e-12` の `normalize()` が `Err`
  - 同一入力 2 回実行（DLT・RANSAC・RGBA8 ワープ・合成・キーフレーム補間）で、全浮動小数点値の `to_bits()` および全出力バイト列が **完全一致**すること。
- **期待結果**：
  - 全異常入力がパニックせず `Err(TimelineError::InvalidSpec(_))` で安全に拒否される。
  - `-0.0` を含む入力に対する全公開出力に `-0.0`（符号ビット `1` のゼロ）が残らない。
  - 全処理で 2 回実行の `to_bits()` / バイト列が完全一致する。
  - 外部 I/O・新規外部クレート・禁止依存がないこと（`arch-check.py` 合格）。
