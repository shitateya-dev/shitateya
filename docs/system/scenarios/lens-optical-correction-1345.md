# 利用者シナリオ: Pure-Rust 物理レンズ光学歪み補正・アナモルフィック復元・倍率色収差位置合わせ・周辺光量平坦化・自動安全クロップ実画像エンジン（#1345）

## 対象範囲

- 対象:
  - `shitateya-core` 描画ドメイン層（`crates/shitateya-core/src/features/render/domain/`）における純粋演算・MIT のみのレンズ光学補正エンジン（新規クレート追加なし、`Cargo.toml` / `Cargo.lock` 無変更）。
  - Brown-Conrady 5 係数モデル（放射歪み `k1/k2/k3`・接線歪み `p1/p2`・光学中心オフセット `principal_offset_x/y`）の順変換（`distort_normalized_point`）と、2×2 解析ヤコビアン減衰 Newton-Raphson 逆写像（`undistort_normalized_point`、特異・折り畳み・別枝収束・非収束安全ガード付き）。
  - 補正後の出力フレーム外周および内側格子サンプリング点（R/G/B 全チャンネル）が元画像範囲 `[0, w-1] × [0, h-1]` に収まる最小均一ズーム倍率を算出する自動安全クロップ計算（`compute_auto_crop_zoom`）。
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
    - **特異・折り畳み・別枝収束ガード**:
      - ヤコビアン行列式が非有限または `|det| < 1e-12` の場合は `RenderError::InvalidRequest` を返す。
      - 各反復および最終解で放射倍率 `radial <= 0.0`（半径の符号反転／折り畳み枝）を検出した場合は `RenderError::InvalidRequest` を返す。
      - 入力点と解の内積について、`(xd * xd + yd * yd) > 1e-12` かつ `x * xd + y * yd < 0.0`（原点反対側の別枝への収束）を検出した場合は `RenderError::InvalidRequest` を返す。
      - 特に接線歪みが小さく放射歪み主体の点では `x_d` から遠すぎる発散解や、最終残差ノルム `>= 1e-6` の非収束時も `RenderError::InvalidRequest` を返す（`NaN`/`Inf` や誤った別枝解を返さない）。
- **実画像後方写像パイプライン（`apply_lens_optical_correction_rgba8`）**:
  - 出力寸法:
    - `out_w = (width as f64 * anamorphic_desqueeze).round().max(1.0) as u32`（ただし `anamorphic_desqueeze == 1.0` のときは厳密に `out_w = width`）。
    - `out_h = height`。
    - 出力幾何中心 `out_cx = (out_w as f64 - 1.0) * 0.5`、`out_cy = (out_h as f64 - 1.0) * 0.5`。
    - 出力横方向スケール:
      - `width > 1 && out_w > 1` のとき `out_scale_x = norm_radius * ((out_w as f64 - 1.0) / (width as f64 - 1.0))`（`desqueeze > 1.0` で歪みなし時に左端 `ox = 0 -> sx = 0.0`・右端 `ox = out_w - 1 -> sx = width - 1.0` を厳密一致させ、不要な端はみ出しを発生させない）。
      - `width == 1 || out_w == 1` のとき `out_scale_x = norm_radius`。
    - 出力縦方向スケール `out_scale_y = norm_radius`。
    - これにより `128×128` 内に横 1/2 圧縮収録された楕円は `256×128` キャンバス上で縦横比誤差 `0.4%` 以内の真円として復元される。
  - **恒等判定（短絡条件）**:
    - すべての歪み係数（`k1, k2, k3, p1, p2`）が `0.0`、主点オフセット（`principal_offset_x, principal_offset_y`）が `0.0`、`anamorphic_desqueeze == 1.0`、色収差オフセット（`red_scale_offset, blue_scale_offset`）が `0.0`、かつ `vignette_amount == 0.0` の **すべて** を満たすときのみ恒等短絡する。
    - 恒等短絡時も入力の `alpha == 0` 画素は `[0, 0, 0, 0]` へ正規化し、`alpha > 0` 画素はビット完全一致でコピーする。
  - **自動安全クロップズーム `zoom`**:
    - `auto_crop == false` のときは `zoom = 1.0`。
    - `auto_crop == true` のときは `compute_auto_crop_zoom(width, height, profile)` の算出値 `zoom >= 1.0` を使用する。
    - `compute_auto_crop_zoom` の恒等短絡条件は、全歪み係数 `0.0`・主点オフセット `0.0`・色収差オフセット `0.0`・かつ `anamorphic_desqueeze == 1.0`（`width > 1` なら `out_w > 1` と端点一致するため `1.0` となるが、`width == 1 && out_w > 1` のような端点不一致を逃さないため短絡条件に必ず `anamorphic_desqueeze == 1.0` を含める）。
    - 上記以外は、出力フレームの **外周 4 辺の密サンプリング点（各辺 `>= 64` 点）および内側 `33×33` 格子点** を対象に、R/G/B 全 3 チャンネルの元画像座標 `(sx_c, sy_c)` がすべて `[0.0, width - 1.0] × [0.0, height - 1.0]` に収まる最小均一ズーム倍率 `zoom ∈ [1.0, 16.0]`（`MAX_AUTO_CROP_ZOOM = 16.0`）を探索する。
      - 高次非単調歪み（例: `k1 = +0.8, k2 = -0.5, k3 = -0.3`）で四隅が範囲内でも内側がはみ出すケースを、内側 `33×33` 格子検査で確実に捕捉する。
      - 浮動小数境界誤差を防ぐため、収束下限に対して極小の安全マージン（例: `zoom * (1.0 + 1e-6)`、ただし上限 `16.0` 以下で全点範囲内）を適用する。
      - 上限ズーム `16.0` でも範囲外が残る場合（例: `1×1` で `principal_offset_x = 0.2` など幾何的に収容不能な設定）は `RenderError::InvalidRequest` で拒否する。
  - 画素 `(ox, oy)` に対するサンプリング座標計算:
    - 理想正規化座標: `x_u = (ox as f64 - out_cx) / (out_scale_x * zoom)`、`y_u = (oy as f64 - out_cy) / (out_scale_y * zoom)`。
    - Brown-Conrady 順変換（物理カメラ歪みモデルの厳密後方写像）: `(x_d, y_d) = distort(x_u, y_u, profile)`。
      - この定義は `k1/k2/k3/p1/p2` の全定義域で多項式として必ず有限値を取り、折り畳み特異点によって画像補正が破綻しない。
    - 倍率色収差 R/G/B 個別チャンネル放射スケーリング（緑チャンネル基準）:
      - `x_r = x_d * (1.0 + red_scale_offset)`, `y_r = y_d * (1.0 + red_scale_offset)`
      - `x_g = x_d`, `y_g = y_d`
      - `x_b = x_d * (1.0 + blue_scale_offset)`, `y_b = y_d * (1.0 + blue_scale_offset)`
      - 各チャンネル `c ∈ {R, G, B}` を元画像座標 `(sx_c, sy_c) = (x_c * norm_radius + pcx, y_c * norm_radius + pcy)` で独立サンプリングする。
- **補間方式（`LensWarpFilter`）**:
  - `Bilinear`: 4 近傍バイリニア補間。
  - `BicubicCatmullRom`: 4×4 Catmull-Rom バイキュービック補間（`a = -0.5`）。負ローブによるリンギング／アンダーシュートを防ぐため、補間結果の premultiplied RGB と alpha を `[0.0, 1.0]`（RGB はさらに `[0.0, a]`）へクランプする。
  - 範囲外判定: サンプル座標 `(sx_c, sy_c)` が `[0.0, w - 1.0] × [0.0, h - 1.0]` の外にあるチャンネルが 1 つでもある出力画素を `out_of_bounds_pixels` に 1 回計上する（範囲外チャンネルの寄与は透明 `[0.0, 0.0]` として扱う）。
- **周辺光量平坦化（Vignette）契約（リニア光空間・完全閉形式）**:
  - `vignette_amount == 0.0` のときは色空間変換を完全にスキップし、非破壊保持する。
  - `vignette_amount != 0.0` のときは、既存 `color_space` モジュールの IEC 61966-2-1 `srgb_to_linear` / `linear_to_srgb` を用いてリニア光空間上でゲイン `gain` を乗算する。
  - 正規化距離（主点中心の歪み補正前センサー座標 `(x_d, y_d)` を基準とする）:
    - `half_w = (cx / norm_radius).max(1e-9)`, `half_h = (cy / norm_radius).max(1e-9)`
    - 円形半径: `r_circ = (x_d * x_d + y_d * y_d).sqrt()`（中心 `0.0`、四隅 `1.0`）
    - 楕円半径: `ex = x_d / half_w`, `ey = y_d / half_h`, `r_ell = ((ex * ex + ey * ey) * 0.5).sqrt()`（中心 `0.0`、四隅 `1.0`）
    - 真円度ブレンド: `t_round = (vignette_roundness + 1.0) * 0.5`, `r_v = (r_ell * (1.0 - t_round) + r_circ * t_round).clamp(0.0, 2.0)`（`-1.0` = 画像アスペクト楕円、`+1.0` = 真円、中心は常に `0.0`）。
  - 光学 `cos⁴` 型フォールオフ（`midpoint_eff`・`raw_falloff`・`corner_falloff` を完全定義、三角関数不使用）:
    - `midpoint_eff = 0.15 + 0.85 * vignette_midpoint`（`[0.15, 1.0]`）
    - `s = r_v / midpoint_eff`, `denom = 1.0 + 0.5 * s * s`, `raw_falloff = 1.0 - 1.0 / (denom * denom)`
    - `s_corner = 1.0 / midpoint_eff`, `denom_c = 1.0 + 0.5 * s_corner * s_corner`, `corner_falloff = 1.0 - 1.0 / (denom_c * denom_c)`
    - `falloff = (raw_falloff / corner_falloff).clamp(0.0, 1.0)`（中心 `r_v == 0.0` で厳密に `0.0`、四隅 `r_v == 1.0` で `1.0`）。
  - ゲイン:
    - `vignette_amount > 0.0`（周辺光量持ち上げ／平坦化回復）: `gain = (1.0 / (1.0 - vignette_amount * 0.72 * falloff)).clamp(1.0, 4.0)`
    - `vignette_amount < 0.0`（周辺減光付与）: `gain = (1.0 + vignette_amount * 0.72 * falloff).clamp(0.25, 1.0)`
    - いずれの場合も中心 `r_v == 0.0` で厳密に `gain == 1.0`。
- **Straight Alpha 厳密保護契約（単一定義）**:
  - 補間時は入力画素 `(R, G, B, A)` を必ず **premultiplied `(R*A, G*A, B*A, A)`** として補間し、入力 `alpha == 0` 画素の隠し RGB を補間計算・周辺光量補正・レポート値のいずれにも一切流入させない。
  - 各チャンネル `c ∈ {R, G, B}` は、**そのチャンネル自身のサンプリング座標で得られた補間アルファ `a_c`** を用いて `straight_c = if a_c > 0.0 { (premul_c / a_c).clamp(0.0, 1.0) } else { 0.0 }` と復元する（`a_g` 極小・`a_c = 1.0` の境界での白飛び／黒化を防ぐ）。
  - 出力アルファは緑チャンネル基準の補間アルファ `a_g`（量子化後 `out_a = (a_g.clamp(0.0, 1.0) * 255.0).round() as u8`）とし、**`out_a == 0` の画素はすべて厳密に `[0, 0, 0, 0]` へ正規化**する。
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
     - 非ゼロ係数下で `distort(p) != p` かつ解析期待値（例: `p = (0.8, 0.6), k1 = -0.25` で `r = 1.0 -> (0.6, 0.45)`）と `< 1e-12` で一致する（恒等スタブを排除）。
     - 全代表点で `undistort(distort(p))` と `p` のユークリッド誤差が **`< 1e-6`**。
     - 折り畳み・別枝領域の入力（例: `k1 = -0.8, k2 = -0.5, k3 = -0.3` かつ `xd = 0.8, yd = 0.0` のような単調領域外・別枝点、`radial <= 0.0` となる極端点）ではパニック・`NaN`・別枝誤収束を起こさず `RenderError::InvalidRequest` で安全に拒否される。
2. 恒等プロファイル（全係数 `0.0`、`anamorphic_desqueeze = 1.0`、`vignette_amount = 0.0`）で不透明 RGB グラデーション＋格子画像を処理する。
   - **期待結果**:
     - 出力 RGBA8 が元画像と **ビット完全一致**（`MAE == 0.0`、`PSNR == inf`）、`auto_crop_zoom == 1.0`、`out_of_bounds_pixels == 0`。
3. 実画像歪み復元:
   - **タル型歪み（`k1 = -0.25`）**: 理想的な直線白黒格子画像に物理タル型歪みを合成した画像（`src(p_d) = ideal(undistort(p_d))`、有効可逆領域）に対し、同じ `k1 = -0.25` プロファイル（`BicubicCatmullRom`、`auto_crop = false`）で復元する。復元画像の元理想格子に対する PSNR が未補正比で **`+10.0 dB` 以上**改善し、直線格子 MAE も大幅に低減する。
   - **糸巻き歪み（`k1 = +0.25`）**: 理想的な直線白黒格子画像に物理糸巻き歪みを合成した画像（`src(p_d) = ideal(undistort(p_d))`）に対し、同じ `k1 = +0.25` プロファイル（`BicubicCatmullRom`、`auto_crop = false`）で復元する。**有効領域マスク**（元座標 `distort(p_u)` が `[0, w-1] × [0, h-1]` 内に収まる全画素）上で評価した復元 PSNR が未補正比で **`+10.0 dB` 以上**改善し、あわせて `auto_crop = true` 実行時は `auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0` となることを確認する。

### S2: 倍率色収差 R/B 個別チャンネル位置合わせ実証

1. 制作者が、白黒の高コントラスト格子／放射パターン画像に対して、緑チャンネルを基準に赤チャンネルを放射方向に `+2.0%`・青チャンネルを `-2.0%` ずらした色収差合成画像を作成する（すなわち `src_R(p) = ideal(p / 1.02)`, `src_B(p) = ideal(p / 0.98)`）。
2. 逆倍率補正 `red_scale_offset = +0.02`, `blue_scale_offset = -0.02` を指定し、`apply_lens_optical_correction_rgba8`（`BicubicCatmullRom`）を実行する。
   - **期待結果**:
     - `auto_crop = false` 時の有効領域（R/G/B 3 チャンネル全サンプルが `[0, w-1] × [0, h-1]` 内の全画素）において、補正後の赤・緑差 `|R - G|` および青・緑差 `|B - G|` の MAE が未補正色収差画像比で **75% 以上低減**する（`mae_after <= mae_before * 0.25`）。
     - 同じ有効領域上で、元理想白黒画像に対する RGB PSNR が未補正比で **`+12.0 dB` 以上**改善する。
     - `auto_crop = true` 時も `auto_crop_zoom > 1.0`（`>= 1.02` 相当）かつ `out_of_bounds_pixels == 0` を満たし、ズーム済み理想基準 `ideal(p / auto_crop_zoom)` に対する色ずれ MAE も **75% 以上低減**する。
     - **非ゼロ歪み下での偽色ゼロ検証**: `k1 = -0.25` かつ `red_scale_offset = 0.0, blue_scale_offset = 0.0` で無彩色画像を補正したとき（恒等短絡を通らない経路）、全画素で `R == G == B`（偽色ゼロ）が保たれる。

### S3: 周辺光量平坦化・自動安全クロップ・アナモルフィック復元・補間比較

1. **周辺光量平坦化**:
   - 均一グレー画像（例: sRGB `180`）に対し、リニア光空間で既知の光学 `cos⁴` 周辺減光（四隅が中心比で大きく落ち込む減光画像）を合成し、`vignette_amount = 0.77`（`midpoint = 1.0`）で平坦化補正を適用する。
   - **期待結果**:
     - 中心部画素は `gain == 1.0` により輝度が維持され（`±1 LSB` 以内）、四隅と中心の輝度差 MAE が未補正比で **80% 以上低減**する。
     - `vignette_amount < 0.0`（例: `-0.6`）では逆に四隅が中心より暗くなること（`mean_corner < mean_center - 15.0`）、また横長画像（例: `160×80`）で `vignette_midpoint`（`0.2` vs `1.0`）および `vignette_roundness`（`-1.0` vs `+1.0`）の変化が出力輝度へ明確な差分を生むことを確認する。
2. **自動安全クロップ**:
   - 強い糸巻き歪み（`k1 = +0.35`）で `auto_crop = false` と `auto_crop = true` を比較し、`false` 時は `out_of_bounds_pixels > 0`、`true` 時は **`auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0`** を確認する。
   - 高次非単調歪み（`k1 = +0.8, k2 = -0.5, k3 = -0.3`）＋ `auto_crop = true` で、四隅が範囲内でも内側格子のはみ出しが捕捉され **`auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0`** を確認する。
   - 強いタル型歪み（`k1 = -0.35`）＋ `auto_crop = true` で `out_of_bounds_pixels == 0` かつ `auto_crop_zoom >= 1.0` を確認する（主点オフセット併用など辺が外へ押し出される条件では `auto_crop_zoom > 1.0` かつ `out_of_bounds_pixels == 0` も確認する）。
3. **アナモルフィック復元**:
   - 真円を横方向に `1/2` 圧縮した画像（例: `128×128` 内に `rx = 24, ry = 48` の縦長楕円）に対し、`anamorphic_desqueeze = 2.0` を適用する。
   - **期待結果**:
     - 出力寸法が **`256×128`** となり、被写体の縦横比（バウンディング幅／高さ比）が `1.0`（誤差 `±5%` 以内）の真円として復元され、歪みなし条件では `auto_crop_zoom == 1.0` かつ `out_of_bounds_pixels == 0` を満たす。
4. **補間方式差分（`Bilinear` vs `BicubicCatmullRom`）**:
   - 高周波の斜め格子／歪み補正条件で両フィルタを実行し、双方の出力が異なること（`MAE > 0.0`）、高周波エッジ復元 PSNR で `BicubicCatmullRom` が `Bilinear` と同等以上であること、および中間コントラスト境界（例: `64` と `192` の段差）で負ローブクランプによりリンギングの端値張り付き（`0` または `255` のスパイク）が発生しないことを確認する。

### S4: Straight Alpha 透過保持＆隠し RGB 非漏洩

1. 制作者が、不透明リング・半透明境界・完全透明（`alpha == 0`）領域を含む透過リング／チェッカー画像を用意する。
2. `alpha == 0` 領域の隠し RGB を極端な 2 値（例: `[255, 0, 255, 0]` vs `[0, 255, 255, 0]`）に差し替えた 2 枚の入力画像に対し、以下すべてで `apply_lens_optical_correction_rgba8` を実行する:
   - 非自明複合条件（歪み＋色収差＋周辺光量＋アナモルフィック）で `Bilinear` および `BicubicCatmullRom` の双方
   - 恒等短絡条件（全係数 `0.0`, `desqueeze = 1.0`, `vignette_amount = 0.0`）
   - **期待結果**:
     - すべての条件で 2 回の実行の出力 RGBA8 バイト列が **1 ビット残らず完全一致**し、レポートの全項目（浮動小数点は `f64::to_bits()`）も完全一致する。
     - 出力で `alpha == 0` のすべての画素が厳密に **`[0, 0, 0, 0]`** である。
     - 全透明潰しスタブを排除するため、出力に不透明画素（`alpha == 255`）および半透明画素（`1..=254`）が保持されることを確認する。

### S5: 境界入力・異常入力・OOM 事前拒否・決定論性

1. **境界・極小・奇数寸法**:
   - `1×1` および奇数寸法（例: `3×5`, `65×47`）でパニック・ゼロ除算・境界外参照なく正常完了すること。
   - `1×1` かつ `principal_offset_x = 0.2` のように幾何的に範囲内収容不能な設定では、`auto_crop = false` で受理（`out_of_bounds_pixels == 1`）、`auto_crop = true` で `RenderError::InvalidRequest` により拒否されること。
   - すべてのパラメータ両端値（`principal_offset_x/y = ±0.2`、`k1 = ±0.8`、`k2 = ±0.5`、`k3 = ±0.3`、`p1/p2 = ±0.15`、`anamorphic_desqueeze = 1.0, 2.0`、`red_scale_offset/blue_scale_offset = ±0.05`、`vignette_amount = ±1.0`、`vignette_midpoint = 0.0, 1.0`、`vignette_roundness = ±1.0`）が検証・受理されること。
   - `-0.0` パラメータ入力が受理され、レポート全浮動小数点フィールドに `-0.0`（`(-0.0_f64).to_bits()`）が現れないこと。
2. **異常入力・OOM 事前拒否**:
   - `width == 0` / `height == 0`、`u32::MAX × 2` 乗算オーバーフロー、入力画素予算超過（`4097 × 4096`）、**アナモルフィック拡張後の出力画素予算超過**（例: `3000 × 3000` かつ `anamorphic_desqueeze = 2.0` → 出力 `6000 × 3000 = 18_000_000 > 16_777_216`）、バッファ長不一致を巨大メモリ確保前に `RenderError::InvalidRequest` で即拒否すること。
   - 全パラメータの範囲外値および非有限値（`NaN`, `-NaN`, `Inf`, `-Inf`）を符号ビット非依存で `RenderError::InvalidRequest` により拒否すること。
   - `distort_normalized_point` / `undistort_normalized_point` への非有限座標（`NaN`, `-NaN`, `Inf`, `-Inf`）を拒否すること。
3. **決定論性**:
   - 歪み・色収差・周辺光量・アナモルフィック・自動クロップをすべて有効にした非自明条件を同一入力で 2 回実行し、出力 RGBA8 バイト列およびレポート全浮動小数点フィールド（`to_bits()`）が完全一致すること。
