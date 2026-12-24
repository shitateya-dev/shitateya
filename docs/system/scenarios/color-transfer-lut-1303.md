# 利用者シナリオ: 知覚 CIELAB 最適輸送カラーマッチ転写＆3D LUT（.cube）自動蒸留・四面体補間エンジン（#1303）

## 対象範囲

- 対象:
  - `shitateya-core` 描画ドメイン層（`render/domain`）における純粋演算・MIT のみのカラーマッチ転写および 3D LUT エンジン（新規クレート追加なし、`Cargo.toml` / `Cargo.lock` 無変更）。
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
  - 全画素の `alpha` チャネルは入力値をビット完全保持する（`0` は `0`、`1..=255` は変更しない）。
  - 出力バッファにおける `alpha == 0` 画素の RGB は、隠し色の差異による不整合や汚染を防ぐため、`strength == 0.0` を含む全条件で **`[0, 0, 0, 0]` へ正規化**する。
- **無劣化恒等契約**:
  - `strength == 0.0` を指定した場合、すべての可視画素（`alpha > 0`）の RGBA 値は入力とビット完全一致する（`alpha == 0` 画素は上記のとおり `[0, 0, 0, 0]` へ正規化）。
- **パラメータ許容範囲（既定値と事前拒否境界）**:
  - `strength`: 有限かつ `0.0..=1.0`（既定 `1.0`）。
  - `max_gain`: 有限かつ `1.0..=16.0`（既定 `4.0`。`1.0` 以上を要求することで、自己転写時の恒等変換 `T = I` が過剰抑制で縮退しないことを保証）。
  - `covariance_eps`: 有限かつ `1e-12..=100.0`（既定 `1e-4`）。
  - `grid_size`: `2..=65`（既定 `33`）。
  - 画素予算上限: `MAX_COLOR_TRANSFER_PIXELS = 16_777_216`（`4096 × 4096`）。
  - `.cube` テキスト上限: `MAX_CUBE_LUT_TEXT_BYTES = 33_554_432`（32 MiB）。

## 一本道シナリオ

### 1. 寒色カットから暖色シネマルック参照画像へ知覚色を自動転写できる

1. カラーリストが、寒色寄りで中コントラストの合成対象画像（例: `64×48`、多様な明暗・色分布を持つ非飽和領域）と、暖色寄りの映画調シネマルック参照画像（例: `64×48`）を `transfer_color_look` へ渡す（`mode = OptimalTransportCovariance`、`strength = 1.0`、`preserve_luminance = false`、`max_gain = 4.0`）。
2. `ColorTransferReport` の `src_mean_lab`・`ref_mean_lab`・`out_mean_lab`・`delta_e_before`・`delta_e_after`・`valid_src_pixels`・`valid_ref_pixels` および出力画素から独立に再計算した CIELAB 平均値・ΔE76 を検証する。
   - **期待結果**:
     - `delta_e_before > 15.0`（十分に離れた寒色 vs 暖色の入力条件）かつ `delta_e_after < delta_e_before * 0.25` かつ `delta_e_after < 5.0` と大幅低下する。
     - `report.out_mean_lab` および `report.delta_e_before` / `report.delta_e_after` が、出力 RGBA8 から独立計算した値と一致し（定数スタブを排除）、`valid_src_pixels` / `valid_ref_pixels` が実不透明・半透明画素数と一致する。
     - `srgb_u8_to_cielab` と `cielab_to_srgb_u8` の往復変換が代表的な色（黒・白・グレー・赤・緑・青・シアン・マゼンタ・黄・肌色・暗部）で最大誤差 `<= 1` LSB で一致し、白 `(255, 255, 255)` の `L*` が `100.0 ± 0.05`・`|a*|, |b*| < 0.05`、黒 `(0, 0, 0)` の `L*` が `0.0 ± 0.05` となる。

### 2. 相関した色分布において最適輸送共分散整合がチャネル別整合を上回る

1. カラーリストが、**輝度と色相・色差が斜めに相関した**分布（例: 暗部がティール・明部がオレンジに相関したシネマルック参照画像と、逆向きまたは無相関の色分布を持つ対象画像。sRGB 域内に収まる非飽和範囲）を用意し、`ReinhardDiagonal` と `OptimalTransportCovariance` の両方で `transfer_color_look` を実行する。
2. 出力画像から独立に再計算した 3×3 CIELAB 共分散行列 `Σ_out` と参照共分散行列 `Σ_ref` のフロベニウスノルム誤差 `||Σ_out - Σ_ref||_F`、および非対角共分散成分（`Cov(L*, b*)` や `Cov(a*, b*)` 等）の符号・大きさを比較する。
   - **期待結果**:
     - `OptimalTransportCovariance` の共分散フロベニウス誤差が、入力比および `ReinhardDiagonal` 比の両方で**明確に大幅改善**する（例: `OptimalTransportCovariance` の誤差 `< ReinhardDiagonal の誤差 * 0.35`）。
     - 参照画像の主要な非対角相関（例: 正／負の相関方向）が、`OptimalTransportCovariance` 出力では同符号かつ高精度に再現され、`ReinhardDiagonal` では再現できない相関差が定量的に示される。
     - 得られた変換行列 `transform_matrix` が対称（`|T[i][j] - T[j][i]| < 1e-9`）かつ有限値であり、過剰な暗部ノイズ増幅を抑える `max_gain` による固有値上限制約（例: `max_gain = 1.5` 指定時に最大固有値 `<= 1.5 + 1e-9`）が実際に効いていることを確認する。

### 3. 輝度保持・強度調整・自己転写恒等が意図どおり動作する

1. 制作者が、寒色→暖色の対象画像・参照画像ペアに対し、以下の 4 条件で `transfer_color_look` を実行する:
   - (a) `preserve_luminance = true, strength = 1.0`
   - (b) `strength = 0.0`（`preserve_luminance = false` / `true` 両方）
   - (c) `strength = 0.5`（中間強度）
   - (d) 自己転写 `src == ref`（`strength = 1.0`）
   - **期待結果**:
     - (a) 輝度保持時、全可視画素の入力↔出力 `L*` 平均絶対誤差が極小（例: `< 1.0`、量子化誤差レベル）に保たれつつ、色差 `(a*, b*)` 平面の距離 `sqrt((a_out - a_ref)^2 + (b_out - b_ref)^2)` が入力比で大幅に参照へ近づく（色転写が効かずに無変更になる偽陽性を排除）。
     - (b) `strength = 0.0` 時、すべての可視画素（`alpha > 0`）が入力 RGBA8 とビット完全一致し、`alpha == 0` 画素は `[0, 0, 0, 0]` へ正規化される。
     - (c) `strength = 0.5` 時、平均 CIELAB が `src_mean_lab` と `strength = 1.0` 出力の中間付近（`|out_mean - (src_mean + full_out_mean) / 2| < 2.0`）に位置し、0% と 100% の間で単調に参照へ近づく。
     - (d) 自己転写 `src == ref` 時、変換行列 `T` が単位行列 `I` に一致し（`|T[i][j] - δ_ij| < 1e-5`）、可視画素が出力とほぼ無劣化一致（最大チャネル差 `<= 1` LSB、MAE `< 0.2`）し、`delta_e_after <= 0.5` となる。

### 4. 学習済みモデルを標準 .cube 3D LUT へ自動蒸留し、往復復元・四面体補間適用で高精度再現できる

1. 制作者が、シナリオ 1（または相関色分布）の学習済み `ColorTransferModel` から `grid_size = 17` および `grid_size = 33` の 2 種の `CubeLut3D` を `generate_color_transfer_cube_lut` で生成する（タイトルには引用符・バックスラッシュ・制御文字・改行・日本語を含め、サニタイズ挙動も同時に検証する）。
2. `serialize_cube_lut` で標準 `.cube` テキストへ書き出し、ヘッダー仕様（`TITLE "..."` が単一行かつ改行・制御文字・生引用符混入なし、`LUT_3D_SIZE N`、`DOMAIN_MIN 0.000000 0.000000 0.000000`、`DOMAIN_MAX 1.000000 1.000000 1.000000`、R 最速 → G → B 順のちょうど `N³` 行、全数値有限かつ `[0.0, 1.0]`）を検証したうえで、`parse_cube_lut` で往復復元する。
3. 復元した 17³ / 33³ `CubeLut3D` を `apply_cube_lut_tetrahedral` で対象画像へ適用し、直接 `transfer_color_look` 出力と RGB8 MAE / PSNR で比較する。また `strength = 0.0`・`0.5`・`1.0` の挙動および非標準 `DOMAIN_MIN`/`DOMAIN_MAX` を持つ手動 `.cube` の四面体補間（R/G/B 軸方向順序と無彩色対角線精度）も確認する。
   - **期待結果**:
     - `.cube` シリアライズ→パース往復後の全エントリが 6 桁フォーマット丸め誤差内（`<= 1e-6`）で一致し、サニタイズ済みタイトルが安全に単一行として往復する（制御文字・改行・インジェクション文字列が残らない）。
     - 33³ `.cube` LUT の四面体補間適用結果が、直接 `transfer_color_look` 出力に対して **RGB8 MAE < 2.0 かつ PSNR > 40.0 dB** で一致する。
     - **33³ の精度が 17³ を明確に上回る**（33³ MAE < 17³ MAE、または 33³ PSNR > 17³ PSNR）。
     - 異なる R/G/B コーナー値を持つ非対称 2³ `.cube` に対し、`R` 最速・`G` 次速・`B` 最遅の順序と 6 分割四面体補間の線形再現（アフィン関数に対する誤差 `<= 1` LSB）が正しく機能する。
     - `apply_cube_lut_tetrahedral` の `strength = 0.0` は可視画素ビット完全一致（`alpha == 0` は `[0, 0, 0, 0]` 正規化）。

### 5. Straight Alpha 隠し色摂動不変性・退化/極小寸法・決定論性・異常入力拒否が破綻しない

1. **隠し RGB 摂動不変性**:
   - 完全透明画素（`alpha == 0`）の RGB を `[255, 0, 0, 0]` と `[0, 255, 0, 0]` に変えた 2 組の `(src, ref)` 画像（不透明・半透明画素は同一）に対して、`fit_color_transfer_model`・`transfer_color_look`・`apply_cube_lut_tetrahedral` をそれぞれ実行する。
   - **期待結果**: モデル全浮動小数点フィールド（`f64::to_bits()`）・レポート全浮動小数点フィールド（`f64::to_bits()`）・出力 RGBA バッファ全体（`alpha == 0` 画素の `[0, 0, 0, 0]` 正規化を含む）が **2 組間でビット完全一致**し、全画素の `alpha` チャネルが入力と完全一致する。
2. **退化入力・極小/奇数寸法・決定論性**:
   - 単色画像（分散ゼロ: 対象のみ単色・参照のみ単色・両方単色）、極小／奇数寸法（`1×1`、`3×3`、`65×47`）で全パイプライン（モデル学習 → 転写 → 33³ LUT 生成 → 往復パース → 四面体補間適用）を実行する。
   - **期待結果**: パニック・特異破綻・`NaN`/`Inf` ゼロで正常完了し、出力長が `width * height * 4` に一致し、同一入力での 2 回実行結果が RGBA バイト列・モデル・レポート・LUT エントリのすべてで **`f64::to_bits()` ビット完全一致**する。
3. **異常入力・予算上限・厳格 `.cube` パースの事前拒否**:
   - 以下の全ケースを明示的な `RenderError::InvalidRequest` で拒否する（`strength == 0.0` 時も検証スキップ禁止）:
     - **画像入力系**: `width == 0` または `height == 0`、バッファ長不一致、`65536 × 65536` / `u32::MAX × 2` 乗算オーバーフロー、画素予算上限超過（`4097 × 4096`）、全透明参照画像または全透明対象画像。
     - **設定パラメータ系**: `strength`（`-0.1`, `1.1`, `NaN`, `Inf`, `-Inf`）、`max_gain`（`0.0`, `0.5`, `-1.0`, `16.1`, `NaN`, `Inf`）、`covariance_eps`（`0.0`, `-1e-4`, `101.0`, `NaN`, `Inf`）、`grid_size`（`0`, `1`, `66`, `usize::MAX`）。
     - **`.cube` パーサ系**: `LUT_3D_SIZE` 欠落・重複・範囲外（`0`, `1`, `66`）、`LUT_1D_SIZE` 混在/指定、行数不足（`N³ - 1`）・行数超過（`N³ + 1`）、列数異常（2 列 / 4 列）、非有限値（`NaN`, `inf`, `-inf`）、範囲外値（`-0.01`, `1.01`）、`DOMAIN_MIN >= DOMAIN_MAX`（逆転・等値）、極端なドメイン幅（`[-2e38, 2e38]` や `[0, 1e-42]`）、制御文字／生 `\r` 混入、`MAX_CUBE_LUT_TEXT_BYTES` 超過。
     - **直接渡された不正構造体**: 手動構築した不正 `CubeLut3D`（サイズ不一致・範囲外エントリ・非有限値・ドメイン逆転）や不正 `ColorTransferModel`（非有限値・非正 `max_gain`）。
