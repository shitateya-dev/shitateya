# 利用者シナリオ: 知覚 CIELAB 最適輸送カラーマッチ転写＆3D LUT（.cube）自動蒸留・四面体補間エンジン（#1303）

## 対象範囲

- 対象:
  - `shitateya-core` 描画ドメイン層（`crates/shitateya-core/src/features/render/domain/`）における純粋演算・MIT のみのカラーマッチ転写および 3D LUT エンジン（新規クレート追加なし、`Cargo.toml` / `Cargo.lock` 無変更）。
  - IEC 61966-2-1 準拠の sRGB ↔ リニア RGB ↔ CIE XYZ（D65）↔ CIELAB（`L* a* b*`）高精度 `f64` 双方向変換（`srgb_u8_to_cielab` / `cielab_to_srgb_u8` / `delta_e76`）。
  - `alpha` 重み付き平均・3×3 共分散行列の算出と 2 方式の色転写モデル（`ReinhardDiagonal` および Jacobi 固有値分解による Monge-Kantorovich `OptimalTransportCovariance`）の学習・適用・統計レポート出力（`fit_color_transfer_model` / `transfer_color_look`）。
  - 学習済み色変換モデルからの Adobe / DaVinci 準拠 `.cube` 3D LUT（`grid_size` 2..=65、既定 33）自動蒸留・厳格シリアライズ・厳格パース（`generate_color_transfer_cube_lut` / `serialize_cube_lut` / `parse_cube_lut`）。
  - DaVinci Resolve Studio 標準の 6 分割四面体補間による RGBA8 画像への 3D LUT 高精度適用（`apply_cube_lut_tetrahedral`）。
  - Straight Alpha 完全隔離・出力透過画素正規化契約、画素予算上限・乗算オーバーフロー・異常値・非有限値・退化入力ガード、および決定論的ビット一致再現。
- 対象外:
  - デスクトップ GUI・フロントエンド（`src/`）・Tauri IPC（`src-tauri/`）・アプリ層配線（`app/`）・音声 DSP・エージェント連携・タイムライン・3D シーン・既存タイムライン側 `.cube` 読み込み処理の置き換え。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（構造整理なし）。
- **根拠**: 既存描画ドメインに知覚色空間の多変量カラーマッチ転写および 3D LUT 自動蒸留・四面体補間エンジンは存在せず、既存の簡易色調整やタイムライン側のルック表処理とは機能境界が独立している。新規の独立モジュールと最小限の公開 re-export 追加のみで完結するため、既存ファイルの分割・移動・挙動変更は不要。

## 事前条件・共通契約

- 検証入力はすべて決定論的に生成した合成 RGBA8 画像とし、外部ネットワーク・外部ファイル・非決定乱数に依存しない。
- **Straight Alpha 正規化契約（全画素出力 API 共通）**:
  - `alpha == 0` の画素は統計（`valid_src_pixels` / `valid_ref_pixels` / 重み合計 / 平均 `μ` / 共分散 `Σ`）から完全に除外し、隠し RGB（例: `[255, 0, 0, 0]` と `[0, 255, 0, 0]`）が可視画素の結果や統計値へ一切影響しないことを保証する。
  - `alpha ∈ 1..=255` の画素は `w = alpha / 255.0` を重みとして平均・共分散に寄与する（等重み平均は禁止）。
  - 全画素の `alpha` チャネルは入力値をビット完全保持する（`0` は `0`、`1..=255` は変更しない）。
  - 出力バッファにおける `alpha == 0` 画素の RGB は、隠し色の差異による不整合や汚染を防ぐため、`strength == 0.0` を含む全条件で **`[0, 0, 0, 0]` へ正規化**する。
  - `fit_color_transfer_model` / `transfer_color_look` は統計対象（`src` または `ref`）が全透明（有効画素 0）のとき `RenderError::InvalidRequest` で拒否する。一方 `apply_cube_lut_tetrahedral` は統計学習を伴わないため、全透明画像をパニックせず全 `[0, 0, 0, 0]` で正常返却する。
- **無劣化恒等契約**:
  - `strength == 0.0` を指定した場合、すべての可視画素（`alpha > 0`）の RGBA 値は入力とビット完全一致する（`alpha == 0` 画素は上記のとおり `[0, 0, 0, 0]` へ正規化）。
- **単色／分散ゼロ退化入力の契約**:
  - `1×1` や単色画像（分散ゼロ）はエラー拒否せず、`covariance_eps` 正則化によって特異破綻・`NaN`/`Inf` なく正常完了する（`src` が分散ゼロのときは変換行列を単位行列 `I` とする純粋平均シフトとし、蒸留 LUT の周辺色破綻を防ぐ）。
- **パラメータ許容範囲（既定値と事前拒否境界）**:
  - `strength`: 有限かつ `0.0..=1.0`（既定 `1.0`）。
  - `max_gain`: 有限かつ `1.0..=16.0`（既定 `4.0`。`1.0` 以上を要求することで、自己転写時の恒等変換 `T = I` が過剰抑制で縮退しないことを保証）。
  - `covariance_eps`: 有限かつ `1e-12..=100.0`（既定 `1e-4`）。
  - `grid_size`: `2..=65`（既定 `33`）。
  - 画素予算上限: **1 画像あたり** `MAX_COLOR_TRANSFER_PIXELS = 16_777_216`（`4096 × 4096`）。
  - `.cube` テキスト上限: `MAX_CUBE_LUT_TEXT_BYTES = 33_554_432`（32 MiB）。
  - `.cube` ドメイン幅上限・下限（`f64` 格納基準）: 各軸 `c` について `domain_min[c]` / `domain_max[c]` が有限、`domain_max[c] > domain_min[c]`、かつ `span = domain_max[c] - domain_min[c]` が有限・`1e-12 <= span <= 1e12`・`(1.0 / span).is_finite()` を満たすこと（これにより `[-2e38, 2e38]` および `[0.0, 1e-42]` の双方を確実に拒否する）。
  - 浮動小数点 `-0.0` は出力・格納時に `+0.0` へ正規化する。

## 一本道シナリオ

### 1. 寒色カットから暖色シネマルック参照画像へ知覚色を自動転写できる（異寸法・半透明重み付き統計・D65 座標精度を含む）

1. カラーリストが、寒色寄りで中コントラストの対象画像（例: `65×47`、非飽和領域）と、**異なる寸法**の暖色寄り映画調シネマルック参照画像（例: `48×36`）を `transfer_color_look` へ渡す（`mode = OptimalTransportCovariance`、`strength = 1.0`、`preserve_luminance = false`、`max_gain = 4.0`）。
2. さらに、色差の大きい `alpha = 255` 画素と低透過度 `alpha = 1..=20` 画素が混在する画像ペアで `fit_color_transfer_model` / `transfer_color_look` を実行し、重み付き統計を独立計算値・等重み計算値と比較する。
3. 代表色（黒・白・中間グレー・赤・緑・青）で `srgb_u8_to_cielab` / `cielab_to_srgb_u8` および `delta_e76` を検証する。
   - **期待結果**:
     - `delta_e_before > 15.0`（十分に離れた寒色 vs 暖色）かつ `delta_e_after < delta_e_before * 0.25` かつ `delta_e_after < 5.0` と大幅低下する。
     - `report.src_mean_lab`・`report.ref_mean_lab`・`report.out_mean_lab`・`report.delta_e_before`・`report.delta_e_after` が独立計算値と `<= 1e-6` で一致し（定数スタブ排除）、`valid_src_pixels` / `valid_ref_pixels` が `alpha > 0` 実画素数と一致する。
     - 半透明混在ペアにおいて、`src_mean_lab` / `ref_mean_lab` / `src_cov_lab` / `ref_cov_lab` / `out_mean_lab` がアルファ重み付き独立計算値と `<= 1e-6` で一致し、等重み平均とは明確に乖離する（差 `> 5.0`）。
     - D65 既知座標確認: 黒 `(0,0,0)` → `(0.0, 0.0, 0.0)` ± `0.05`、白 `(255,255,255)` → `(100.0, 0.0, 0.0)` ± `0.05`、中間グレー `(128,128,128)` → `(53.59, 0.0, 0.0)` ± `0.5`、赤 `(255,0,0)` → `(53.23, 80.11, 67.22)` ± `0.5`、緑 `(0,255,0)` → `(87.74, -86.18, 83.18)` ± `0.5`、青 `(0,0,255)` → `(32.30, 79.20, -107.86)` ± `0.5`。往復誤差は代表色全体で `<= 1` LSB。
     - `delta_e76` がユークリッド距離（例: `(50, 0, 0)` と `(53, 4, 0)` で `5.0 ± 1e-12`）・対称性・自己距離 `0.0` を満たす。

### 2. 相関した色分布において最適輸送共分散整合がチャネル別整合を上回る

1. カラーリストが、**輝度と色相・色差が斜めに相関した**分布（例: 暗部がティール・明部がオレンジに相関したシネマルック参照画像と、逆向きの相関を持つ対象画像。sRGB 域内に収まる非飽和範囲）を用意し、`ReinhardDiagonal` と `OptimalTransportCovariance` の両方で `transfer_color_look` を実行する。
2. 出力画像から独立計算した 3×3 CIELAB 共分散行列 `Σ_out` と `Σ_ref` のフロベニウスノルム誤差 `||Σ_out - Σ_ref||_F`、非対角共分散成分（`Cov(L*, b*)`, `Cov(a*, b*)`）、および `ReinhardDiagonal` の対角標準偏差整合を検証する。
3. 高分散参照・低分散対象（クランプなし `max_gain = 16.0` で変換行列最大固有値 `> 2.0` となる入力）に対して `max_gain = 1.5` を指定し、`OptimalTransportCovariance` と `ReinhardDiagonal` の両方でゲイン上限制約を検証する。
   - **期待結果**:
     - `ReinhardDiagonal` では、各チャネルの標準偏差 `σ_out[k]` が `σ_ref[k]` へ近づき（各チャネル相対誤差 `< 0.15`）、平均シフトのみのスタブではないことを確認できる。
     - `OptimalTransportCovariance` の共分散フロベニウス誤差が、入力比および `ReinhardDiagonal` 比の両方で `< ReinhardDiagonal の誤差 * 0.35` と大幅改善する。
     - 主要非対角成分（`Cov(L*, b*)` 等）が参照と**同符号**かつ絶対値相対誤差 `< 0.20` で再現され、対象と逆符号のままとなる `ReinhardDiagonal` との差が定量的に示される。
     - `OptimalTransportCovariance` の `transform_matrix` は対称（`|T[i][j] - T[j][i]| < 1e-9`）かつ半正定値（最小固有値 `>= -1e-9`）であり、`max_gain = 16.0` 時に最大固有値 `> 2.0` となる入力に対し `max_gain = 1.5` 指定時は最大固有値が `[1.49, 1.5 + 1e-9]` へ正確にクランプされる。`ReinhardDiagonal` でも各対角要素が `<= 1.5 + 1e-9`（かつクランプなし時は `> 2.0`）となる。

### 3. 輝度保持・強度調整・自己転写恒等が意図どおり動作する

1. 制作者が、寒色→暖色の対象画像・参照画像ペアに対し、以下の 4 条件で `transfer_color_look` を実行する:
   - (a) `preserve_luminance = true, strength = 1.0`
   - (b) `strength = 0.0`（`preserve_luminance = false` / `true` 両方）
   - (c) `strength = 0.5`（中間強度）
   - (d) 自己転写 `src == ref`（`strength = 1.0`）
   - **期待結果**:
     - (a) 輝度保持時、全可視画素の入力↔出力 `L*` 平均絶対誤差が `< 1.0` に保たれつつ、色差 `(a*, b*)` 平面の平均ベクトル距離 `sqrt((a_out - a_ref)^2 + (b_out - b_ref)^2)` が入力比の `< 0.25` へ大幅に参照へ近づく。
     - (b) `strength = 0.0` 時、すべての可視画素（`alpha > 0`）が入力 RGBA8 とビット完全一致し、`alpha == 0` 画素は `[0, 0, 0, 0]` へ正規化される。
     - (c) `strength = 0.5` 時、**画素単位**で各可視画素の CIELAB 値（または RGB8）が入力画素と `strength = 1.0` 出力画素の厳密な中点 `(lab_src + lab_full) / 2` から ΔE76 `< 2.0`（平均 `< 1.0`）以内に位置し、かつ `delta_e_after` が `strength = 0.0` と `strength = 1.0` の間に単調に収まる（半数の画素のみ `1.0` にする偽陽性を排除）。
     - (d) 自己転写 `src == ref` 時、変換行列 `T` が単位行列 `I` に一致し（`|T[i][j] - δ_ij| < 1e-5`）、可視画素が出力と無劣化一致（最大チャネル差 `<= 1` LSB、MAE `< 0.2`）し、`delta_e_after <= 0.5` となる。

### 4. 学習済みモデルを標準 .cube 3D LUT へ自動蒸留し、往復復元・6 分割四面体補間適用で高精度再現できる

1. 制作者が、シナリオ 1 の学習済み `ColorTransferModel` から `grid_size = 17`・`33`、および境界有効値 `grid_size = 2`・`65` の `CubeLut3D` を `generate_color_transfer_cube_lut` で生成する（タイトルには日本語・引用符 `"`・バックスラッシュ `\`・制御文字 `\n`, `\r`, `\0`・Unicode 改行 `\u{2028}` を含める）。
2. `serialize_cube_lut` で標準 `.cube` テキストへ書き出し、ヘッダー仕様（`TITLE "..."` が単一行・制御文字/改行/未エスケープ引用符なし・安全な日本語文字を保持、`LUT_3D_SIZE N`、`DOMAIN_MIN 0.000000 0.000000 0.000000`、`DOMAIN_MAX 1.000000 1.000000 1.000000`、R 最速 → G → B 順のちょうど `N³` 行、全数値有限かつ `[0.0, 1.0]`）を検証したうえで、`parse_cube_lut`（CRLF `\r\n` 入力・`DOMAIN_MIN`/`DOMAIN_MAX` 省略入力も含む）で往復復元する。
3. 復元した 17³ / 33³ `CubeLut3D` を `apply_cube_lut_tetrahedral` で対象画像へ適用し、直接 `transfer_color_look` 出力と可視画素 RGB8 MAE / PSNR（完全一致上限 `99.0 dB`）で比較する。`strength = 0.0`・`0.5`・`1.0` も検証する。
4. **非アフィン**な非対称 2³ `.cube`（例: `c000=[0,0,0], c100=[1,0,0], c010=[0,1,0], c001=[0,0,1], c110=[0.8,0.8,0], c101=[0.7,0.1,0.9], c011=[0.1,0.7,0.8], c111=[1,1,1]`）を用いて、**全 6 四面体**（`r>=g>=b`, `r>=b>=g`, `b>r>=g`, `g>r>=b`, `g>=b>r`, `b>g>r`）の内部点と境界（`r==g`, `g==b`, `r==b`, 無彩色対角線）を四面体補間解析解および三線形補間値と比較する。加えて異方性・非標準 `DOMAIN_MIN`/`DOMAIN_MAX`（例: `[0.2, 0.1, 0.0]..=[0.8, 0.9, 1.0]`）のドメイン内補間とドメイン外クランプも検証する。
   - **期待結果**:
     - `grid_size = 2, 17, 33, 65` のすべてが `MAX_CUBE_LUT_TEXT_BYTES` 以内で往復成功し、全エントリ誤差 `<= 1e-6`（`-0.0` なし）で一致する。サニタイズ後のタイトルは安全な日本語文字を保持しつつ単一行であり、制御文字・生改行・未エスケープ引用符を含まない。
     - 33³ `.cube` LUT の四面体補間適用結果が、直接 `transfer_color_look` 出力に対して **可視画素 RGB8 MAE < 2.0 かつ PSNR > 40.0 dB** で一致する。
     - **33³ の精度が 17³ を明確に上回る**（`mae_33 < mae_17` かつ `psnr_33 > psnr_17`）。
     - 非アフィン 2³ `.cube` において、全 6 四面体の内部点・境界点のすべてが四面体補間解析解と `<= 1` LSB（または浮動小数点 `<= 1e-6`）で一致し、かつ内部点では三線形補間値と明確に乖離する（差 `>= 5` LSB 以上、三線形実装の偽陽性を完全排除）。
     - 非標準・異方性 `DOMAIN_MIN`/`DOMAIN_MAX` でドメイン内入力が正しく正規化補間され、ドメイン外入力が境界値へ安全クランプされる。
     - `apply_cube_lut_tetrahedral` の `strength = 0.0` は可視画素ビット完全一致（`alpha == 0` は `[0, 0, 0, 0]` 正規化）、`strength = 0.5` は**画素単位**で入力 RGB8 と `strength = 1.0` 出力 RGB8 の中点から `<= 1` LSB 以内に一致する。

### 5. Straight Alpha 隠し色摂動不変性・退化/極小寸法・決定論性・異常入力拒否が破綻しない

1. **隠し RGB 摂動不変性**:
   - 完全透明画素（`alpha == 0`）の RGB を `[255, 0, 0, 0]` と `[0, 255, 0, 0]` に変えた 2 組の `(src, ref)` 画像（不透明・半透明画素は同一）に対して、`fit_color_transfer_model`・`transfer_color_look`・`apply_cube_lut_tetrahedral` をそれぞれ実行する。
   - **期待結果**: モデル全浮動小数点フィールド（`f64::to_bits()`）・レポート全浮動小数点フィールド（`f64::to_bits()`）・出力 RGBA バッファ全体（`alpha == 0` 画素の `[0, 0, 0, 0]` 正規化を含む）が **2 組間でビット完全一致**し、全画素の `alpha` チャネルが入力と完全一致する。
2. **退化入力・極小/奇数寸法・全透明適用・決定論性**:
   - 単色画像（対象のみ単色・参照のみ単色・両方単色 `A -> B`）、極小／奇数寸法（`1×1`、`3×3`、`65×47`）で全パイプライン（モデル学習 → 転写 → 33³ LUT 生成 → 往復パース → 四面体補間適用）を実行し、さらに全透明画像を `apply_cube_lut_tetrahedral` へ渡す。
   - **期待結果**: パニック・特異破綻・`NaN`/`Inf` ゼロで正常完了し、出力長が `width * height * 4` に一致する。両方単色 `A -> B` および `1×1` 入力では出力画素が `B` 側へ正しく移動する（`delta_e_after < 1.5`、無変更スタブ排除）。全透明画像の `apply_cube_lut_tetrahedral` 出力は全画素 `[0, 0, 0, 0]` となる。同一入力での 2 回実行結果が RGBA バイト列・モデル・レポート・LUT エントリのすべてで **`f64::to_bits()` ビット完全一致**する。
3. **異常入力・予算上限・厳格 `.cube` パースの事前拒否**:
   - 以下の全ケースを明示的な `RenderError::InvalidRequest` で拒否する（`transfer_color_look`・`apply_cube_lut_tetrahedral` とも `strength == 0.0` 時も検証スキップ禁止）:
     - **画像入力系**: `width == 0` または `height == 0`、バッファ長不一致、`65536 × 65536` / `u32::MAX × 2` 乗算オーバーフロー、画素予算上限超過（`4097 × 4096`）、`fit_color_transfer_model` / `transfer_color_look` での全透明参照画像または全透明対象画像。
     - **設定パラメータ系**: `strength`（`-0.1`, `1.1`, `NaN`, `Inf`, `-Inf`）、`max_gain`（`0.0`, `0.5`, `-1.0`, `16.1`, `NaN`, `Inf`）、`covariance_eps`（`0.0`, `-1e-4`, `101.0`, `NaN`, `Inf`）、`grid_size`（`0`, `1`, `66`, `usize::MAX`）。
     - **`.cube` パーサ系**: `LUT_3D_SIZE` 欠落・重複・範囲外（`0`, `1`, `66`）、`LUT_1D_SIZE` 混在/指定、重複 `DOMAIN_MIN`/`DOMAIN_MAX`/`TITLE`、データ行後のヘッダー混入、未知キーワード、行数不足（`N³ - 1`）・行数超過（`N³ + 1`）、列数異常（2 列 / 4 列）、非有限値（`NaN`, `inf`, `-inf`）、範囲外値（`-0.01`, `1.01`）、`DOMAIN_MIN >= DOMAIN_MAX`（逆転・等値）、極端なドメイン幅（`[-2e38, 2e38]` や `[0.0, 1e-42]`）、制御文字／生 `\r` 混入、`MAX_CUBE_LUT_TEXT_BYTES` 超過。
     - **直接渡された不正構造体**: 手動構築した不正 `CubeLut3D`（`grid_size` 範囲外・エントリ数不一致・範囲外エントリ・非有限値・ドメイン逆転・極端ドメイン幅）や不正 `ColorTransferModel`（非有限値・`max_gain` 範囲外 `0.5`/`16.1`・`covariance_eps` 範囲外）。
