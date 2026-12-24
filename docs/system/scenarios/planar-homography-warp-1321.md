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
- ホモグラフィ行列 `Homography3x3 { pub m: [[f64; 3]; 3] }` は `m[2][2] == 1.0` に正規化し、出力・保持されるすべての有限浮動小数点値の `-0.0` を `0.0` へ正規化する。
- `transform_point(x, y)` は入力座標が非有限、または同次分母 `w = m[2][0] * x + m[2][1] * y + m[2][2]` が非有限もしくは `w <= 1e-12`（無限遠・カメラ背面特異領域）の場合に `Err(TimelineError::InvalidSpec(_))` を返す。
- すべての入力・出力バッファ長チェックおよび画素予算チェックは `checked_mul` を用い、メモリ確保より前に完了させる。

### 定数

- `MAX_PLANAR_WARP_PIXELS: usize = 16_777_216`（`4096 × 4096`、`optical_flow.rs` の上限と統一）
- `MIN_QUAD_AREA_PX2: f64 = 1e-4`
- `MAX_EDGE_FEATHER_PX: f64 = 64.0`
- `DEFAULT_RANSAC_SEED: u64 = 0x51A7_E7A1_3210_9876`
- `MAX_RANSAC_ITERATIONS: usize = 10_000`
- `MAX_RANSAC_CORRESPONDENCES: usize = 100_000`
- `MAX_PLANAR_KEYFRAMES: usize = 10_000`

### 主要型と関数

- `Homography3x3`: `identity`, `from_rows`, `normalize`, `determinant`, `inverse`, `mul`, `transform_point`, `is_finite`
- `RansacHomographyConfig { max_iterations, inlier_threshold_px, min_inliers, refine_iterations, seed }`（`Default`・`validate`）
- `RansacHomographyReport { homography, inlier_mask, inlier_count, inlier_ratio, inlier_rmse_px, iterations_run }`
- `WarpFilterMode`: `Bilinear` / `BicubicCatmullRom`
- `SupersampleMode`: `None` / `Ssaa2x2`
- `CornerPinWarpConfig { filter, supersample, edge_feather_px, opacity }`（`Default`・`validate`）
- `PlanarQuadEasing`: `Linear` / `EaseInOut` / `CubicHermite`
- `PlanarQuadKeyframe { time_ms, corners: [[f64; 2]; 4], easing }`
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

- 入力 `src_rgba` / `bg_rgba` は Straight Alpha RGBA8 として扱い、読み込み時にプリマルチプライド浮動小数色へ変換する。元画像の `alpha == 0` 画素に含まれる隠し RGB は、双線形／双三次補間・2×2 SSAA・フェザーのいずれの経路でも隣接画素へ絶対に漏洩しない。
- `warp_corner_pin_rgba8` および `composite_corner_pin_rgba8` の出力において、`alpha == 0` の画素は必ず `[0, 0, 0, 0]` へ正規化する。
- `edge_feather_px`（`0.0..=64.0`）は四角形の内側エッジからの距離で被覆率を減衰させるため、**四角形の外側に前景画素が一切漏れない**。`composite_corner_pin_rgba8` では四角形描画外接矩形（バウンディングボックス）のみを走査し、四角形外の画素は背景バイト列を完全無変更で保持する。
- `BicubicCatmullRom` 補間時の負ローブによるリンギング・オーバーシュートは、プリマルチプライド空間で `pa ∈ [0.0, 1.0]`・`pr, pg, pb ∈ [0.0, pa]` にクランプして防ぐ。

## ボーイスカウト整理の確認

- 結論：**不要**
- 根拠：`crates/shitateya-core/src/features/timeline/domain/`（全 35 モジュール）には平面射影ホモグラフィ・コーナーピン・RANSAC の既存実装および重複テストが存在しないため、既存構造を変更せずに独立モジュールとして安全に追加できる。

## 利用者シナリオ

### シナリオ 1 (S1): 4 点 Hartley Normalized DLT・逆行列・射影精度

- **場面**：映像合成担当者が、矩形元画像の 4 隅を強い遠近歪み（パース）・回転・非等方スケールを伴う斜め台形の 4 隅へ対応付ける。
- **操作**：`estimate_homography_from_quad` および `estimate_homography_dlt`（4 点および過剰決定 N > 4 点）で射影行列を算出し、`inverse()`・`mul()`・`transform_point()`・`compute_reprojection_rmse()` を検証する。
- **期待結果**：
  - 再投影誤差 RMSE が `1e-6 px` 未満。
  - `H * H^{-1}` が単位行列 `I` との最大要素差 `< 1e-9` で一致。
  - 強い遠近台形に対して射影成分 `h[2][0]`, `h[2][1]` がともに非ゼロ（アフィン退化していない）かつ `h[2][2] == 1.0`。
  - 過剰決定ケース（N = 12、ノイズなし）でも `reprojection_rmse < 1e-6 px` を達成。

### シナリオ 2 (S2): 決定論的 RANSAC 外れ値耐性（33.3% 極端外れ値）

- **場面**：看板追跡の 24 対応点のうち、8 点（33.3%）に遮蔽や反射由来の 40〜200 px の極端な誤検出（外れ値）が混在している。
- **操作**：固定シードの `estimate_homography_ransac`（全正常点 DLT 再推定＋Levenberg-Marquardt 非線形再投影誤差精密化）を実行し、素の最小二乗 `estimate_homography_dlt` と定量比較する。
- **期待結果**：
  - `inlier_count == 16`、`inlier_ratio` が `16/24`（許容誤差 `1e-12`）。
  - `inlier_mask` が 16 正常点すべて `true`・8 外れ点すべて `false` で 100% 一致。
  - 正常点に対する `inlier_rmse_px < 1e-3 px`（真のホモグラフィとの再投影誤差も `< 1e-3 px`）。
  - 素の `estimate_homography_dlt` の全点 RMSE／真値に対する正常点 RMSE より圧倒的に高精度であることを定量比較で出力・アサート。
  - `iterations_run >= 1` かつ `<= config.max_iterations`。

### シナリオ 3 (S3): RGBA8 射影コーナーピンワープ＆スクリーン差し替え合成

- **場面**：制作者が、(a) 等倍配置での無劣化確認、(b) 背景画像内の斜め遠近看板への差し替え貼り込み、(c) 補間方式・アンチエイリアシング・輪郭ぼかし・不透明度調整、(d) 透明領域の隠し RGB 非漏洩確認を行う。
- **操作**：`warp_corner_pin_rgba8` および `composite_corner_pin_rgba8` を、等倍・斜め台形・`Bilinear` / `BicubicCatmullRom`・`None` / `Ssaa2x2`・`edge_feather_px`・`opacity`・隠し RGB 差し替えパターンで実行する。
- **期待結果**：
  - 等倍ワープ（`SupersampleMode::None`, `edge_feather_px = 0.0`, `opacity = 1.0`）が元画像と **ビット完全一致**（PSNR `> 60 dB`）する。
  - 斜め遠近看板への合成で、四角形外画素が背景と **ビット完全一致**（画素漏れ 0 件）し、内側中心画素が前景の色味と一致する。
  - `Bilinear` と `BicubicCatmullRom`、`None` と `Ssaa2x2` で実際に画素差分が生じることを確認する（見かけ上のダミー切替ではないこと）。
  - `edge_feather_px > 0.0` で内側エッジ付近のブレンドが滑らかに減衰し、`opacity = 0.5` で中央画素の前景寄与が約半分になる。
  - 透明画素（`alpha == 0`）に異なる極端な隠し RGB（例：`[255, 0, 0, 0]` と `[0, 255, 0, 0]`）を入れた 2 枚の元画像で、ワープ結果・背景合成結果がともに **ビット完全一致**し、出力 `alpha == 0` 画素がすべて `[0, 0, 0, 0]` である。

### シナリオ 4 (S4): 時間軸キーフレーム補間

- **場面**：動く看板に合わせて、3 つのキーフレーム（`Linear` / `EaseInOut` / `CubicHermite`）で 4 隅座標をアニメーションさせる。
- **操作**：`interpolate_planar_quad_keyframes` を先頭前・先頭・区間中点（`0.25, 0.5, 0.75`）・末尾・末尾後で呼び出す。
- **期待結果**：
  - 先頭前・末尾後の時刻はそれぞれ先頭・末尾キーフレームの 4 隅座標へクランプされる。
  - `Linear` は時刻比に比例した線形補間、`EaseInOut` は滑らかな S 字加速減速（`t = 0.25` で線形より遅く、`t = 0.75` で線形より進む）、`CubicHermite` は連続した接線による滑らかな通過曲線を示す。
  - 全時刻の補間後四角形が `validate_planar_quad` を通過（厳密凸性保持）。
  - 空配列・非単調または重複時刻（`t[i+1] <= t[i]`）・非有限時刻・不正四角形（凹／自己交差等）は `Err(TimelineError::InvalidSpec(_))` を返す。

### シナリオ 5 (S5): 境界・異常入力・OOM 事前拒否・決定論性

- **場面**：不正な入力や過大解像度・同一入力の再実行に対して、クラッシュ・メモリ枯渇・非決定論的揺らぎが起きないことを確認する。
- **操作**：以下を各公開関数へ渡して検証する。
  - 凹四角形、蝶ネクタイ型の自己交差四角形、任意の 3 点が共線な四角形、面積が `MIN_QUAD_AREA_PX2` 未満の極小四角形
  - 非有限座標（`NaN`, `-NaN`, `±INFINITY`）および `-0.0` を含む座標（`-0.0` は `0.0` に正規化されビット表現が正のゼロになること）
  - 画素予算上限超過（`4096 × 4097 = 16_781_312 > MAX_PLANAR_WARP_PIXELS`）および乗算オーバーフロー寸法（`65536 × 65536`, `u32::MAX × 2`）：巨大なメモリ確保なしで即座に `Err(TimelineError::InvalidSpec(_))` を返し、メッセージでバッファ長不一致と区別できること
  - バッファ長不一致・空寸法（`0×N`, `N×0`）・不正な `edge_feather_px`（負値・`> 64.0`・`NaN`）・不正な `opacity`（負値・`> 1.0`・`NaN`）
  - `transform_point` の特異点（`w <= 1e-12` または無限遠点）および特異行列の `inverse()`
  - 同一入力 2 回実行（DLT・RANSAC・RGBA8 ワープ・合成・キーフレーム補間）で、全浮動小数点値の `to_bits()` および全出力バイト列が **完全一致**すること。
- **期待結果**：
  - 全異常入力がパニックせず `Err(TimelineError::InvalidSpec(_))` で安全に拒否される。
  - `-0.0` を含む入力に対する出力行列・補間座標に `-0.0`（符号ビット `1` のゼロ）が残らない。
  - 全処理で 2 回実行の `to_bits()` / バイト列が完全一致する。
  - 外部 I/O・新規外部クレート・禁止依存がないこと（`arch-check.py` 合格）。
