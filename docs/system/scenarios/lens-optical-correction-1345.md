# 利用者シナリオ: Pure-Rust 物理レンズ光学歪み補正・アナモルフィック復元・倍率色収差位置合わせ・周辺光量平坦化・自動安全クロップ実画像エンジン（#1345）

## 対象範囲

- 対象:
  - `shitateya-core` 描画ドメイン層（`crates/shitateya-core/src/features/render/domain/`）における純粋演算・MIT のみのレンズ光学補正エンジン（新規クレート追加なし、`Cargo.toml` / `Cargo.lock` 無変更）。
  - Brown-Conrady 5 係数モデル（放射歪み `k1/k2/k3`・接線歪み `p1/p2`・光学中心オフセット `principal_offset_x/y`）の順変換（`distort_normalized_point`）と、2×2 解析ヤコビアン減衰 Newton-Raphson 逆写像（`undistort_normalized_point`、特異・非収束安全ガード付き）。
  - 補正後の出力フレーム周囲サンプリング点（R/G/B 全チャンネル）が元画像範囲 `[0, w-1] × [0, h-1]` に収まる最小均一ズーム倍率を算出する自動安全クロップ計算（`compute_auto_crop_zoom`）。
  - アナモルフィック復元（`anamorphic_desqueeze ∈ [1.0, 2.0]`、横方向展開 `out_w = (w as f64 * desqueeze).round()`）・Brown-Conrady 補正・倍率色収差 R/B 個別チャンネル放射スケーリング（緑基準）・補間フィルタ切替（`Bilinear` / 負ローブクランプ付き `BicubicCatmullRom`）・リニア光空間での周辺光量平坦化補正・Straight Alpha 厳密保護を備えた RGBA8 実画像補正エンジン（`apply_lens_optical_correction_rgba8`）。
  - 入力・出力両方の画素予算上限・乗算オーバーフロー事前拒否・非有限値／範囲外パラメータ拒否・`-0.0` 正規化・決定論的再現性。
- 対象外:
  - デスクトップ GUI・フロントエンド（`src/`）・Tauri IPC（`src-tauri/`）・アプリ層配線（`app/`）・既存描画モジュール群の変更・カタログ自動検出（`catalog_discovery.rs`）・タイムライン・音声 DSP・エージェント連携。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（独立モジュール追加のみで完結）。
- **根拠**: 既存の描画ドメイン層はクリーンアーキテクチャ境界検査を通過しており、Brown-Conrady 光学モデル・倍率色収差 R/B 個別位置合わせ・周辺光量平坦化・アナモルフィック復元・自動安全クロップを一体で扱うモジュールはまだ存在しない。既存の幾何変換モジュール（`transform.rs`）は平面アフィン／配置合成に責務が閉じており、既存色空間変換（`color_space.rs`）は sRGB/リニア変換を共有利用できる。既存モジュールへ手を入れずに新規の純粋計算モジュールと最小限の公開再エクスポートを追加するのが最小かつ安全な境界である。

## 事前条件・共通契約

- 検証入力はすべて決定論的に生成した合成 RGBA8 画像とし、外部ネットワーク・外部ファイル・非決定乱数に依存しない。
- **正規化センサー座標系（一意定義）**:
  - 入力画像寸法 `(width, height)`（ともに `>= 1`）に対し、幾何中心を `cx = (width as f64 - 1.0) * 0.5`、`cy = (height as f64 - 1.0) * 0.5` とする。
  - 正規化半径は **半対角長 `half_diag`** とする:
    - `width == 1 && height == 1` のとき `norm_radius = 1.0`（ゼロ除算回避）。
    - それ以外は `norm_radius = (cx * cx + cy * cy).sqrt()`（これにより四隅 `(0, 0), (w-1, 0), (0, h-1), (w-1, h-1)` がすべて正規化半径 `r = 1.0` に一致する）。
  - 光学中心（主点）は `pcx = cx + principal_offset_x * norm_radius`、`pcy = cy + principal_offset_y * norm_radius` とする。
  - 画素 `(px, py)` と主点中心の正規化座標 `(x, y)` の変換:
    - `x = (px - pcx) / norm_radius`, `y = (py - pcy) / norm_radius`
    - `px = x * norm_radius + pcx`, `py = y * norm_radius + pcy`
- **Brown-Conrady 順変換・逆写像契約（OpenCV 標準物理モデル）**:
  - `distort_normalized_point(x, y, profile) -> Result<(f64, f64), RenderError>`:
    - 入力 `(x, y)` は有限値かつプロファイルが有効であること。
    - `r² = x² + y²`, `r⁴ = r²·r²`, `r⁶ = r⁴·r²`
    - `radial = 1 + k1·r² + k2·r⁴ + k3·r⁶`
    - `xd = x·radial + 2·p1·x·y + p2·(r² + 2·x²)`
    - `yd = y·radial + p1·(r² + 2·y²) + 2·p2·x·y`
    - 出力が非有限になった場合は `RenderError::InvalidRequest` で拒否し、`-0.0` は `+0.0` に正規化する。
  - `undistort_normalized_point(xd, yd, profile) -> Result<(f64, f64), RenderError>`:
    - 入力 `(xd, yd)` は有限値かつプロファイルが有効であること。
    - 全歪み係数（`k1, k2, k3, p1, p2`）が `0.0` のときは即座に `(normalize_zero(xd), normalize_zero(yd))` を返す。
    - 解析的 2×2 ヤコビアン `J = ∂(xd, yd)/∂(x, y)` を用いた減衰 Newton-Raphson 法（最大 24 反復、残差目標 `1e-10`、バックトラッキング減衰ステップ付き）で `distort(x, y) = (xd, yd)` を解く。
    - ヤコビアン行列式が非有限または `|det| < 1e-12` の特異点、または最終残差が `1e-6` 未満へ収束しない場合は `RenderError::InvalidRequest` を返す（`NaN`/`Inf` や発散値を返さない）。
- **実画像後方写像パイプライン（`apply_lens_optical_correction_rgba8`）**:
  - 出力寸法:
    - `out_w = (width as f64 * anamorphic_desqueeze).round().max(1.0) as u32`（ただし `anamorphic_desqueeze == 1.0` のときは厳密に `out_w = width`）。
    - `out_h = height`。
    - 出力幾何中心 `out_cx = (out_w as f64 - 1.0) * 0.5`、`out_cy = (out_h as f64 - 1.0) * 0.5`。
    - 出力横方向スケール `out_scale_x = norm_radius * (out_w as f64 / width as f64)`（`1×1` では `norm_radius`）、縦方向スケール `out_scale_y = norm_radius`。
    - これにより `desqueeze = 2.0` で横に 1/2 圧縮収録された楕円（真円被写体）が、出力幅 2 倍のキャンバス上で正確な 1:1 の真円として復元される。
  - 自動安全クロップズーム `zoom`:
    - `auto_crop == false` のときは `zoom = 1.0`。
    - `auto_crop == true` のときは `compute_auto_crop_zoom(width, height, profile)` の算出値 `zoom >= 1.0` を使用する。
    - `compute_auto_crop_zoom` は無歪み・無光学中心オフセット・無色収差オフセットの恒等時に厳密に `1.0` を返す。
    - 歪み・接線歪み・主点オフセット・色収差（R/G/B 3 チャンネル全評価）のいずれかにより出力フレーム外周のサンプリング点が元画像 `[0, w-1] × [0, h-1]` から外れる場合、外周の密サンプリング点（各辺 `>= 64` 点）および内側全角を含めて **全 R/G/B チャンネルが範囲内に収まる最小均一ズーム倍率 `zoom >= 1.0`** を二分探索で決定する（さらに `apply_lens_optical_correction_rgba8` 実行時の `out_of_bounds_pixels == 0` を保証するため、浮動小数境界誤差に対する極小安全マージンを含める。また極端な設定で上限ズームでも収まらない場合は `RenderError::InvalidRequest` で拒否する）。
  - 画素 `(ox, oy)` に対するサンプリング座標計算:
    - 理想正規化座標: `x_u = (ox as f64 - out_cx) / (out_scale_x * zoom)`、`y_u = (oy as f64 - out_cy) / (out_scale_y * zoom)`。
    - Brown-Conrady 順変換（物理カメラ歪みモデルの厳密後方写像）: `(x_d, y_d) = distort(x_u, y_u, profile)`。
      - この定義は `k1/k2/k3/p1/p2` の全定義域で多項式として必ず有限値を取り、折り畳み特異点によって画像補正が破綻しない。
      - カメラに物理的なタル型歪み（例: `k1 = -0.25`）がある画像は、`src = distort(out)` で直線が正確に復元される（`half_diag` 基準では `r_u <= 1.0` が `r_d <= 0.75` の単調可逆領域内へ写像される）。
      - カメラに物理的な糸巻き歪み（例: `k1 = +0.35`）がある画像では `distort(1.0) = 1.35 > 1.0` となり、`auto_crop = false` で四隅が黒縁（`out_of_bounds_pixels > 0`）、`auto_crop = true` で `auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0` となる。
      - タル型歪み（`k1 = -0.25`）であっても主点オフセット（`principal_offset_x/y`）や接線歪み・色収差オフセットが片側の辺を画像外へ押し出す組み合わせでは、`auto_crop = true` が `auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0` を保証する。
    - 倍率色収差 R/G/B 個別チャンネル放射スケーリング（緑チャンネル基準）:
      - `x_r = x_d * (1.0 + red_scale_offset)`, `y_r = y_d * (1.0 + red_scale_offset)`
      - `x_g = x_d`, `y_g = y_d`
      - `x_b = x_d * (1.0 + blue_scale_offset)`, `y_b = y_d * (1.0 + blue_scale_offset)`
      - 各チャンネル `c ∈ {R, G, B}` を元画像座標 `(sx_c, sy_c) = (x_c * norm_radius + pcx, y_c * norm_radius + pcy)` で独立サンプリングする。
    - **恒等短絡**: 全歪み係数 `0.0`、主点オフセット `0.0`、アナモルフィック `1.0`、色収差オフセット `0.0`、`vignette_amount == 0.0` のとき、補間や色空間往復を通さず入力 RGBA8 の可視画素（`alpha > 0`）をビット完全一致でコピーし、`alpha == 0` 画素を `[0, 0, 0, 0]` へ正規化する。
- **補間方式（`LensWarpFilter`）**:
  - `Bilinear`: 4 近傍バイリニア補間。
  - `BicubicCatmullRom`: 4×4 Catmull-Rom バイキュービック補間（`a = -0.5`）。負ローブによるリンギング／アンダーシュートを防ぐため、補間結果の premultiplied RGB と alpha を `[0.0, 1.0]`（RGB はさらに `[0.0, a]`）へクランプする。
  - 範囲外判定: サンプル座標 `(sx, sy)` が `[0.0, w - 1.0] × [0.0, h - 1.0]` の外にあるチャンネルを範囲外とみなし、その出力画素を境界外カウント `out_of_bounds_pixels` に 1 回計上する（範囲外のサンプル寄与は透明 `[0, 0, 0, 0]` として扱う）。
- **周辺光量平坦化（Vignette）契約（リニア光空間）**:
  - `vignette_amount == 0.0` のときは色空間変換を完全にスキップし、非破壊保持する。
  - `vignette_amount != 0.0` のときは、既存 `color_space` モジュールの IEC 61966-2-1 `srgb_to_linear` / `linear_to_srgb` を用いてリニア光空間上でゲイン `gain >= 0.0` を乗算する。
  - 正規化距離は中心 `pcx, pcy` からの距離に対し、`vignette_roundness ∈ [-1.0, 1.0]` で楕円／円形補間（`roundness = 0.0` は等方円形、`roundness < 0` は画像アスペクト比へ寄せ、`roundness > 0` はより円／高次丸みへ寄せる）を行い、`r_v = 0.0`（中心）で厳密に `gain == 1.0` を保証する。
  - 減衰曲線（光学 `cos⁴` 特性に整合する単調滑らかな有理／多項式曲線、`midpoint ∈ [0.0, 1.0]` で立ち上がり位置を制御）:
    - `t = (r_v / max(0.15, midpoint_eff))`（中心 `r_v = 0` で `t = 0`）とし、`cos⁴` 型フォールオフ `falloff = 1.0 - 1.0 / ((1.0 + 0.5 * r_v_shaped^2)^2)`（範囲 `[0.0, 1.0]` へ正規化、中心で厳密に `0.0`）を定義する。
    - `vignette_amount > 0.0`（周辺光量持ち上げ／平坦化回復）: `gain = 1.0 / (1.0 - k * falloff)`（`k = amount * 0.72`、`gain <= 4.0` でクランプ）。
    - `vignette_amount < 0.0`（周辺減光付与）: `gain = 1.0 + k * falloff`（`k = amount * 0.72`、`gain >= 0.25` でクランプ）。
    - いずれの場合も中心 `r_v == 0.0` で厳密に `gain == 1.0` を満たす。
- **Straight Alpha 厳密保護契約**:
  - 補間時は入力画素 `(R, G, B, A)` を必ず **premultiplied `(R*A, G*A, B*A, A)`** として補間し、入力 `alpha == 0` 画素の隠し RGB を補間計算・周辺光量補正・レポート値のいずれにも一切流入させない。
  - チャンネル別色収差サンプリング時の出力アルファは緑チャンネル基準の補間アルファ `a_g`（ただし R/G/B いずれかが完全範囲外の場合は `0.0` で透明境界処理）とし、量子化後に **`out_a == 0` の画素はすべて厳密に `[0, 0, 0, 0]` へ正規化**する。
  - 量子化後 `out_a > 0` の各チャンネルは `premul_c / a_g` で straight へ戻し、`[0.0, 1.0]` にクランプして `u8` 化する（ただし R/G/B 各チャンネルの個別座標が独立サンプルの場合、各チャンネルはその座標の補間アルファ `a_c` で除算して色縁の黒化・溢れを防ぎ、該当チャンネルが完全透明 `a_c == 0` なら `0.0` とする）。
- **パラメータ許容範囲と事前拒否境界**:
  - 画素予算上限: 入力 `width * height` **および** 出力 `out_w * out_h` の両方について `MAX_LENS_CORRECTION_PIXELS = 16_777_216`（`4096 × 4096`）。`width == 0` / `height == 0` / `checked_mul` オーバーフロー（`u32` / `usize` / バイト長 `× 4`）/ 予算超過 / バッファ長不一致を巨大確保前に `RenderError::InvalidRequest` で拒否する。
  - `principal_offset_x`, `principal_offset_y`: 有限かつ `-0.2..=0.2`（既定 `0.0`）。
  - `k1`: 有限かつ `-0.8..=0.8`（既定 `0.0`）。
  - `k2`: 有限かつ `-0.5..=0.5`（既定 `0.0`）。
  - `k3`: 有限かつ `-0.3..=0.3`（既定 `0.0`）。
  - `p1`, `p2`: 有限かつ `-0.15..=0.15`（既定 `0.0`）。
  - `anamorphic_desqueeze`: 有限かつ `1.0..=2.0`（既定 `1.0`）。
  - `red_scale_offset`, `blue_scale_offset`: 有限かつ `-0.05..=0.05`（既定 `0.0`）。
  - `vignette_amount`: 有限かつ `-1.0..=1.0`（既定 `0.0`）。
  - `vignette_midpoint`: 有限かつ `0.0..=1.0`（既定 `0.5`）。
  - `vignette_roundness`: 有限かつ `-1.0..=1.0`（既定 `0.0`）。
  - すべての `NaN` / `-NaN` / `±Inf` は符号ビットに依存せず `!v.is_finite()` で拒否する。
  - `-0.0` 入力は受理し、正規化／レポートの全浮動小数点フィールドで `v.to_bits() != (-0.0_f64).to_bits()` を保証する。
  - 同一入力に対する複数回実行で出力 RGBA8 バイト列およびレポート全項目が `to_bits()` まで完全一致する。

## 一本道シナリオ

### S1: Brown-Conrady 歪み往復精度・恒等ビット一致・実画像歪み復元

1. 制作者が、複数の代表正規化点（中心・軸上・対角・四隅付近）および複数の非自明プロファイル（タル型 `k1 = -0.25`、糸巻き `k1 = +0.25`、複合 `k1 = -0.15, k2 = 0.08, k3 = -0.02, p1 = 0.01, p2 = -0.01`）に対して `distort_normalized_point` と `undistort_normalized_point` を往復実行する。
   - **期待結果**:
     - 全代表点で `undistort(distort(p))` と `p` のユークリッド誤差が **`< 1e-6`**。
     - 極端な折り畳み領域（例: `k1 = -0.8, k2 = -0.5, k3 = -0.3` かつ `r = 1.0` のような非可逆点）ではパニック・`NaN` を起こさず `RenderError::InvalidRequest` で安全に拒否される。
2. 恒等プロファイル（全係数 `0.0`、`anamorphic_desqueeze = 1.0`、`vignette_amount = 0.0`）で不透明 RGB グラデーション＋格子画像を処理する。
   - **期待結果**:
     - 出力 RGBA8 が元画像と **ビット完全一致**（`MAE == 0.0`、`PSNR == inf`）、`auto_crop_zoom == 1.0`、`out_of_bounds_pixels == 0`。
3. 理想的な直線白黒格子画像に既知の物理タル型歪み（`k1 = -0.25`）を合成した実画像に対し、同じ `k1 = -0.25` プロファイル（`BicubicCatmullRom`）で `apply_lens_optical_correction_rgba8` を実行する。
   - **期待結果**:
     - 復元画像の元理想格子に対する PSNR が未補正（タル型歪み）画像比で **`+10.0 dB` 以上**改善し、直線格子誤差（MAE）も大幅に低減される。
     - あわせて糸巻き歪み（`k1 = +0.25`）を合成した実画像でも同様に逆補正 PSNR が **`+10.0 dB` 以上**改善することを確認する。

### S2: 倍率色収差 R/B 個別チャンネル位置合わせ実証

1. 制作者が、白黒の高コントラスト格子／放射パターン画像に対して、緑チャンネルを基準に赤チャンネルを放射方向に `+2.0%`・青チャンネルを `-2.0%` ずらした色収差合成画像を作成する（すなわち `src_R(p) = ideal(p / 1.02)`, `src_B(p) = ideal(p / 0.98)`）。
2. 逆倍率補正 `red_scale_offset = +0.02`, `blue_scale_offset = -0.02` を指定し、`apply_lens_optical_correction_rgba8`（`BicubicCatmullRom`、`auto_crop = true`）を実行する。
   - **期待結果**:
     - 補正後画像における赤・緑差 `|R - G|` および青・緑差 `|B - G|` の平均絶対誤差（MAE）が、未補正色収差画像比で **75% 以上低減**する（`mae_after <= mae_before * 0.25`）。
     - 元理想白黒画像に対する RGB PSNR が未補正比で **`+12.0 dB` 以上**改善する。
     - 緑チャンネル基準の放射スケーリング（`red_scale_offset = 0.0, blue_scale_offset = 0.0`）では R/G/B が同一座標でサンプリングされるため、無彩色画像に偽色が発生しない。

### S3: 周辺光量平坦化・自動安全クロップ・アナモルフィック復元・補間比較

1. **周辺光量平坦化**: 均一グレー画像（例: sRGB `180`）に対し、リニア光空間で既知の光学 `cos⁴` 周辺減光（四隅の輝度が中心比で大きく落ち込む減光画像）を合成し、`vignette_amount > 0`（例: `0.65`）で平坦化補正を適用する。
   - **期待結果**:
     - 中心部画素は `gain == 1.0` により輝度が維持され（`±1 LSB` 以内）、四隅と中心の輝度差 MAE が未補正比で **80% 以上低減**する。
2. **自動安全クロップ**:
   - 強い糸巻き歪み（`k1 = +0.35`）で `auto_crop = false` と `auto_crop = true` を比較し、`false` 時は `out_of_bounds_pixels > 0`（黒縁発生）、`true` 時は **`auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0`** を確認する。
   - 強いタル型歪み（`k1 = -0.35`）＋ `auto_crop = true` で **`out_of_bounds_pixels == 0`** かつ `auto_crop_zoom >= 1.0` を確認する（主点オフセット `principal_offset_x = 0.2` 併用時など辺が外へ押し出される条件では `auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0` も確認する）。
3. **アナモルフィック復元**:
   - 真円を横方向に `1/2` 圧縮した画像（例: `128×128` 内に `rx = 24, ry = 48` の縦長楕円）に対し、`anamorphic_desqueeze = 2.0` を適用する。
   - **期待結果**:
     - 出力寸法が **`256×128`** となり、被写体の縦横比（バウンディング幅／高さ比）が `1.0`（誤差 `±5%` 以内）の真円として復元される。
4. **補間方式差分（`Bilinear` vs `BicubicCatmullRom`）**:
   - 高周波の斜め格子／歪み補正条件で両フィルタを実行し、双方とも有効範囲で出力が異なること（`MAE > 0.0`）、および高周波エッジ復元 PSNR で `BicubicCatmullRom` が `Bilinear` と同等以上かつリンギングによる範囲外値（アンダー／オーバーフロー）が発生しないことを確認する。

### S4: Straight Alpha 透過保持＆隠し RGB 非漏洩

1. 制作者が、不透明リング・半透明境界・完全透明（`alpha == 0`）領域を含む透過リング／チェッカー画像を用意する。
2. `alpha == 0` 領域の隠し RGB を極端な 2 値（例: `[255, 0, 255, 0]` vs `[0, 255, 255, 0]`）に差し替えた 2 枚の入力画像に対し、歪み＋色収差＋周辺光量＋アナモルフィック＋両補間方式（`Bilinear` および `BicubicCatmullRom`）で `apply_lens_optical_correction_rgba8` を実行する。
   - **期待結果**:
     - 2 回の実行で出力 RGBA8 バイト列が **1 ビット残らず完全一致**し、レポートの全項目（浮動小数点は `f64::to_bits()`）も完全一致する。
     - 出力で `alpha == 0` のすべての画素が厳密に **`[0, 0, 0, 0]`** である。

### S5: 境界入力・異常入力・OOM 事前拒否・決定論性

1. **境界・極小・奇数寸法**:
   - `1×1` および奇数寸法（例: `3×5`, `65×47`）でパニック・ゼロ除算・境界外参照なく正常完了すること。
   - すべてのパラメータ両端値（`principal_offset_x/y = ±0.2`、`k1 = ±0.8`、`k2 = ±0.5`、`k3 = ±0.3`、`p1/p2 = ±0.15`、`anamorphic_desqueeze = 1.0, 2.0`、`red_scale_offset/blue_scale_offset = ±0.05`、`vignette_amount = ±1.0`、`vignette_midpoint = 0.0, 1.0`、`vignette_roundness = ±1.0`）が検証・受理されること。
   - `-0.0` パラメータ入力が受理され、レポート全浮動小数点フィールドに `-0.0`（`(-0.0_f64).to_bits()`）が現れないこと。
2. **異常入力・OOM 事前拒否**:
   - `width == 0` / `height == 0`、`u32::MAX × 2` 乗算オーバーフロー、入力画素予算超過（`4097 × 4096`）、**アナモルフィック拡張後の出力画素予算超過**（例: `3000 × 3000` かつ `anamorphic_desqueeze = 2.0` → 出力 `6000 × 3000 = 18_000_000 > 16_777_216`）、バッファ長不一致を巨大メモリ確保前に `RenderError::InvalidRequest` で即拒否すること。
   - 全パラメータの範囲外値および非有限値（`NaN`, `-NaN`, `Inf`, `-Inf`）を符号ビット非依存で `RenderError::InvalidRequest` により拒否すること。
   - `distort_normalized_point` / `undistort_normalized_point` への非有限座標（`NaN`, `-NaN`, `Inf`, `-Inf`）を拒否すること。
3. **決定論性**:
   - 歪み・色収差・周辺光量・アナモルフィック・自動クロップをすべて有効にした非自明条件を同一入力で 2 回実行し、出力 RGBA8 バイト列およびレポート全浮動小数点フィールド（`to_bits()`）が完全一致すること。
