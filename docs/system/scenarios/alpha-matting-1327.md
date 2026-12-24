# 利用者シナリオ: 色ガイド付き高速エッジ保持アルファミッティング・前景境界色かぶり除去・別背景合成エンジン（#1327）

## 対象範囲

- 対象:
  - `shitateya-core` 描画ドメイン層（`crates/shitateya-core/src/features/render/domain/`）における純粋演算・MIT のみのアルファミッティング／色かぶり除去／新背景合成エンジン（新規クレート追加なし、`Cargo.toml` / `Cargo.lock` 無変更）。
  - 3 領域指定（トリマップ：`0` = 確定背景、`1..=254`［代表 `128`］= 未知領域、`255` = 確定前景）と元画像 RGBA8 からの局所前景・背景色平均への射影による初期アルファ推定。
  - 2D 積分画像（Summed-Area Table）による O(N) ボックス平均と 3×3 RGB 共分散行列の正則化逆行列を用いた色ガイド付きエッジ保持フィルタ（He et al.）の反復適用、および確定前景・確定背景の毎反復ハード制約再固定（`extract_guided_alpha_matte`）。
  - 未知帯域に対する境界調整（`edge_shift` / `feather_radius` / `contrast_boost`）。
  - 半透明境界画素に対する前景境界色かぶり除去（`decontaminate_strength`、確定前景内部の非破壊保持、確定背景の Straight Alpha `[0, 0, 0, 0]` 正規化）。
  - 抽出済み Straight Alpha 前景 RGBA8 の任意別背景 RGBA8 上への premultiplied-over 合成（`composite_matted_foreground_rgba8`）。
  - 画素予算上限・乗算オーバーフロー事前拒否・非有限値／範囲外パラメータ拒否・`-0.0` 正規化・決定論的ビット一致再現。
- 対象外:
  - デスクトップ GUI・フロントエンド（`src/`）・Tauri IPC（`src-tauri/`）・アプリ層配線（`app/`）・既存写真復元モジュールのリファクタリング・タイムライン・音声 DSP・エージェント連携。

## ボーイスカウト整理（初期調査結論）

- **結論**: 不要（独立モジュール追加のみで完結）。
- **根拠**: 既存描画ドメイン層はクリーンアーキテクチャ境界検査を通過している。既存の写真復元モジュール内には単一チャンネル（グレースケール）の非公開エッジ保持フィルタが存在するが、今回必要な 3×3 RGB 色共分散ガイド付きフィルタ・反復制約・色かぶり除去・別背景合成は機能責務が独立しており、既存モジュールへ手を入れると無関係な写真復元挙動への回帰リスクが生じる。新規の独立モジュールと最小限の公開再エクスポートのみで完結させ、将来別領域から積分画像ベースフィルタの共通化需要が生じた時点で別 Issue として切り出す。

## 事前条件・共通契約

- 検証入力はすべて決定論的に生成した合成 RGBA8 画像およびトリマップとし、外部ネットワーク・外部ファイル・非決定乱数に依存しない。
- **トリマップ契約**:
  - `TRIMAP_BACKGROUND = 0`: 出力アルファは必ず `0`（`foreground_rgba8` は `[0, 0, 0, 0]`）。
  - `TRIMAP_FOREGROUND = 255`: 出力アルファは必ず `255`（入力 `image_rgba8` の `alpha > 0` 画素は RGB をビット完全一致・非破壊保持し、入力 `alpha == 0` 画素は隠し RGB 隔離契約に従い `[0, 0, 0, 255]` とする）。
  - `1..=254`（代表 `TRIMAP_UNKNOWN = 128`）: 推定対象領域。`1` および `254` も `128` と同一の未知領域として扱う。
- **Straight Alpha 正規化契約**:
  - `extract_guided_alpha_matte` の出力では、全画素で `alpha_matte[i] == foreground_rgba8[i * 4 + 3]` を満たす。
  - `extract_guided_alpha_matte` において入力 `image_rgba8` の `alpha == 0` 画素は RGB 値を `[0, 0, 0]` として扱い、隠し RGB がガイド・色推定・可視画素へ漏洩しないようにする。
  - 出力の `alpha == 0` 画素は常に `[0, 0, 0, 0]` へ正規化する。
  - `composite_matted_foreground_rgba8` は前景・背景ともに `alpha == 0` の隠し RGB を一切参照せず、出力 `alpha == 0` 時は `[0, 0, 0, 0]` へ正規化する。
- **合成式契約（`composite_matted_foreground_rgba8`）**:
  - 直線 sRGB `[0.0, 1.0]` に正規化した前景 `(fg_r, fg_g, fg_b, fg_a)`・背景 `(bg_r, bg_g, bg_b, bg_a)` に対し、乗算済みオーバー合成
    `out_a = fg_a + bg_a * (1.0 - fg_a)`、
    `out_c = (fg_c * fg_a + bg_c * bg_a * (1.0 - fg_a)) / out_a`（`out_a > 0.0` 時、丸めは `(v * 255.0).round().clamp(0.0, 255.0) as u8`）を適用し、`out_a == 0.0`（または量子化後出力 `alpha == 0`）時は `[0, 0, 0, 0]` へ正規化する。
- **パラメータ許容範囲と事前拒否境界**:
  - 画素予算上限: **1 画像あたり** `MAX_ALPHA_MATTING_PIXELS = 16_777_216`（`4096 × 4096`）。`width == 0` / `height == 0` / `width.checked_mul(height)` 乗算オーバーフロー（`u32` 乗算および `usize` 変換・バイト長計算を含む） / 予算超過 / バッファ長不一致を巨大メモリ確保前に `RenderError::InvalidRequest` で拒否する。
  - `radius`: `1..=32`（既定 `6`）。
  - `epsilon`: 有限かつ `1e-8..=1.0`（既定 `1e-4`）。
  - `iterations`: `1..=8`（既定 `3`）。
  - `edge_shift`: 有限かつ `-1.0..=1.0`（既定 `0.0`）。
  - `feather_radius`: `0..=16`（既定 `0`）。
  - `contrast_boost`: 有限かつ `0.0..=1.0`（既定 `0.0`）。
  - `decontaminate_strength`: 有限かつ `0.0..=1.0`（既定 `1.0`）。
  - すべての `NaN` / `-NaN` / `±Inf` は符号ビットに依存せず `!v.is_finite()` で拒否し、レポート上の浮動小数点 `-0.0` は `+0.0` へ正規化する（検証時は `to_bits() != (-0.0_f64).to_bits()` で判定する）。
  - 決定論性: 超越関数を使わず逐次 `f64` 演算（`+`, `-`, `*`, `/`, `sqrt`, `clamp` 等）で構成し、同一入力に対する複数回実行がビット単位で完全一致する。

## 一本道シナリオ

### S1: 半透明エッジ／毛髪風マット復元精度とハード制約遵守

1. 制作者が、既知の滑らかな半透明アルファ `α_gt`（細い斜め／縦の毛髪風ストランド＋滑らかなフェザー曲線を含む）を持つ前景を対照的な背景上へ合成した画像と、確定前景（`255`）・確定背景（`0`）・未知境界帯（`128`）からなるトリマップを `extract_guided_alpha_matte` に渡す。
2. 比較用の二値ベースラインを **確定前景平均色 `F_global` と確定背景平均色 `B_global` に対する最近傍二値分類**（未知領域の各画素で `||I - F_global||^2 <= ||I - B_global||^2` なら `255`、そうでなければ `0`、確定領域はトリマップ固定）と固定し、復元された `alpha_matte` と真の `α_gt` の MAE / SAD / PSNR を**未知領域（`1..=254`）および画像全体**で比較する。
   - **期待結果**:
     - **未知領域**の復元 PSNR が **`>= 26.0 dB`**、かつ二値ベースラインの未知領域 PSNR 比で **`+8.0 dB` 以上**改善する（加えて画像全体 PSNR も `>= 26.0 dB` かつ二値ベースライン比で改善する）。
     - **未知領域**の MAE および SAD が、二値ベースライン比で **55% 以上低減**する（`mae_guided <= mae_binary * 0.45` かつ `sad_guided <= sad_binary * 0.45`）。
     - すべての `trimap == 255` 画素で `alpha_matte == 255`（入力 `alpha > 0` なら RGB ビット完全保持、入力 `alpha == 0` なら `[0, 0, 0, 255]`）、すべての `trimap == 0` 画素で `alpha_matte == 0` および `foreground_rgba8 == [0, 0, 0, 0]` が 100% 守られる。
     - `alpha_matte` と `foreground_rgba8` のアルファチャネルが全画素一致し、レポートの画素数内訳（`foreground_pixels + background_pixels + unknown_pixels == width * height`）が実入力と一致する。

### S2: 前景境界色かぶり除去（デコンタミネーション）の定量改善と確定前景非破壊保持

1. 制作者が、**鮮やかな緑背景**および**鮮やかなマゼンタ背景**の **2 ケース**それぞれについて、真の前景色と既知の半透明アルファで合成された画像とトリマップを用意する（単一背景色への固定実装を排除）。
2. 各ケースで `decontaminate_strength = 0.0`・`0.5`・`1.0` の 3 条件で `extract_guided_alpha_matte` を実行し、境界半透明画素（`0.15 <= α_gt <= 0.85` 相当の `u8` 帯）における真の前景色に対する RGB 色誤差 MAE と、元背景色過剰量（緑背景は `max(0, G - max(R, B))` の平均、マゼンタ背景は `max(0, min(R, B) - G)` の平均）を比較する。
   - **期待結果**:
     - 両背景ケースともに、`decontaminate_strength = 1.0` は `0.0` と比べて、境界半透明画素の真の前景色に対する RGB MAE を **50% 以上低減**する（`mae_1 <= mae_0 * 0.5`）。
     - 両背景ケースともに、元背景色過剰量（フリンジ指標）が **50% 以上低減**する（`spill_1 <= spill_0 * 0.5`）。
     - 中間強度は厳密な単調改善を示す（`mae_1 < mae_05 < mae_0` かつ `spill_1 < spill_05 < spill_0`）。
     - `decontaminate_strength = 0.0` 時、**入力 `alpha > 0` かつ出力 `alpha > 0`** のすべての画素の RGB は元画像とビット完全一致する（入力 `alpha == 0` かつ出力 `alpha > 0` 画素は隠し RGB 隔離契約どおり `[0, 0, 0]`）。
     - `decontaminate_strength = 1.0` を含む全条件で、すべての確定前景内部画素（`trimap == 255`）の変化が **ゼロ**（入力 `alpha > 0` は入力 RGBA とビット完全一致、入力 `alpha == 0` は `[0, 0, 0, 255]`）。
     - レポートの `decontaminated_pixels` は `decontaminate_strength = 0.0` 時に `0`、`1.0` 時に **`>= semi_transparent_pixels / 2`**（境界半透明領域全体へ広く作用していること）となる。

### S3: パラメータ応答性（edge_shift / feather_radius / contrast_boost / radius / epsilon / iterations）

1. 制作者が、S1 と同じ半透明境界入力に対して他パラメータを既定値付近に固定したうえで、以下を**個別に**変化させて `extract_guided_alpha_matte` を実行する:
   - `edge_shift`: `-0.6`, `0.0`, `+0.6`
   - `feather_radius`: `0`, `2`, `6`
   - `contrast_boost`: `0.0`, `0.8`
   - `radius`（`epsilon = 1e-4, iterations = 3` 固定）: `2`, `12`
   - `epsilon`（`radius = 6, iterations = 3` 固定）: `1e-6`, `0.2`
   - `iterations`（`radius = 6, epsilon = 1e-4` 固定）: `1`, `3`, `6`
   - **期待結果**:
     - `edge_shift`: 厳密単調増加 `mean_unknown(-0.6) < mean_unknown(0.0) < mean_unknown(+0.6)` を満たし、各隣接差が **`>= 0.05`**（`0.0..=1.0` スケール）あること。
     - `feather_radius`: 指標を**未知領域内の隣接画素間絶対勾配平均**（`mean_grad`、横＋縦隣接差の平均）に固定し、厳密減少 `mean_grad(0) > mean_grad(2) > mean_grad(6)` を満たす。あわせて全定数潰しスタブを排除するため、`feather_radius = 6` 時も未知領域アルファの標準偏差が **`> 20.0`**（`u8` スケール）あり、ハード制約（`255` / `0`）が維持されること。
     - `contrast_boost`: `0.8` は `0.0` に比べて未知領域の中間値 `127.5` からの平均絶対距離が **`+5.0` 以上**増加すること。あわせて全二値化スタブを排除するため、`contrast_boost = 0.8` 時も未知領域内に半透明画素（`1..=254`）が **未知画素数の 10% 以上**残存し、真値 `α_gt` に対する未知領域 PSNR が **`>= 18.0 dB`** を維持すること。
     - `radius` 単独変更（`2` vs `12`）: 未知領域の `alpha_matte` 平均絶対差が **`> 0.5`**（`u8` スケール）あること。
     - `epsilon` 単独変更（`1e-6` vs `0.2`）: 未知領域の `alpha_matte` 平均絶対差が **`> 0.5`**（`u8` スケール）あること。
     - `iterations` 変更（`1` → `3` → `6`）: 無効スタブを排除するため `1 → 3` で未知領域の `alpha_matte` 平均絶対差が **`> 0.05`**（`u8` スケール）あること、かつ `3 → 6` の変化量（平均絶対差）が `1 → 3` の変化量以下（または `<= 1.0`）で発散せず、`iterations = 6` でも未知領域 PSNR **`>= 26.0 dB`** を維持すること。

### S4: 別背景へのクリーン合成・合成式絶対精度・Straight Alpha 隠し RGB 不変性

1. **合成式の絶対精度**: `composite_matted_foreground_rgba8` に対し、既知の前景・背景組み合わせ（`fg_a = 0 / bg_a = 255`、`fg_a = 255 / bg_a = 0`、`fg_a = 128 / bg_a = 255`、`fg_a = 128 / bg_a = 128`、`fg_a = 0 / bg_a = 0`）を渡し、共通契約の乗算済みオーバー合成式の期待値と **±1 LSB 以内**（完全透明出力は厳密に `[0, 0, 0, 0]`）で一致することを検証する。
2. **別背景クリーン合成**: 色かぶり除去済み前景 RGBA8（`decontaminate_strength = 1.0`）と未除去前景 RGBA8（`decontaminate_strength = 0.0`）を、元背景（鮮やかな緑）と対照的な別背景（例: 暗い紺 `[15, 25, 60, 255]`）上へ合成し、真の前景色・真のアルファで同背景へ合成した基準画像と比較する。
   - **期待結果**:
     - 色かぶり除去済み前景の合成結果は、未除去前景の合成結果に比べて、真の合成画像に対する境界 RGB MAE および元背景色（緑）フリンジ過剰量を **50% 以上低減**する。
3. **Straight Alpha 隠し RGB 不変性**:
   - `composite_matted_foreground_rgba8` に対し、前景 RGBA8 と背景 RGBA8 の `alpha == 0` 画素の隠し RGB を極端な別色（例: `[255, 0, 255, 0]` vs `[0, 255, 255, 0]`）に摂動させた 2 組を実行し、出力バイト列が完全一致すること、および全透明前景 × 全透明背景が全画素 `[0, 0, 0, 0]` となることを検証する。
   - `extract_guided_alpha_matte` に対し、**確定背景（`0`）・未知領域（`128`）・確定前景（`255`）の 3 領域すべて**に配置した `alpha == 0` 画素の隠し RGB を極端な別色に摂動させた 2 組を実行し、`alpha_matte`・`foreground_rgba8`・レポート全フィールド（浮動小数点は `f64::to_bits()`）が完全一致することを検証する。

### S5: 境界入力・退化入力・OOM 事前拒否・非有限値拒否・決定論性

1. **境界／退化入力**:
   - 全前景トリマップ（全画素 `255`、未知 `0` 画素、入力に `alpha > 0` と `alpha == 0` を混在させる）→ `alpha > 0` 画素は入力 RGBA ビット完全保持、`alpha == 0` 画素は `[0, 0, 0, 255]`、`foreground_pixels == width * height`、`background_pixels == 0`、`unknown_pixels == 0`、`semi_transparent_pixels == 0`、`decontaminated_pixels == 0`、`mean_unknown_alpha.to_bits() == 0.0_f64.to_bits()`。
   - 全背景トリマップ（全画素 `0`、未知 `0` 画素）→ 全画素 `[0, 0, 0, 0]`、`background_pixels == width * height`、`foreground_pixels == 0`、`unknown_pixels == 0`、`semi_transparent_pixels == 0`、`decontaminated_pixels == 0`、`mean_unknown_alpha.to_bits() == 0.0_f64.to_bits()`。
   - 確定前景 0 かつ未知あり／確定背景 0 かつ未知あり／全未知トリマップ → パニック・`NaN`・`Inf` なく正常完了し、全画素で `alpha_matte[i] == foreground_rgba8[i * 4 + 3]`、`alpha == 0` 画素は `[0, 0, 0, 0]`、画素数内訳合計が `width * height`、`mean_unknown_alpha` が有限かつ `-0.0` でない。
   - 未知領域の代表値 `128` 以外の境界値（`trimap = 1` および `trimap = 254`）→ `128` と同一に未知領域として処理され、ビット完全一致すること。
   - `1×1` および奇数寸法（例: `3×5`、`65×47`）→ パニック・境界外参照なしで正常完了。
   - パラメータ両端の有効値受理（`radius = 1, 32`、`epsilon = 1e-8, 1.0`、`iterations = 1, 8`、`edge_shift = -1.0, 1.0`、`feather_radius = 0, 16`、`contrast_boost = 0.0, 1.0`、`decontaminate_strength = 0.0, 1.0`）→ すべて `Ok` で完了すること。
   - `-0.0` のパラメータ入力（`edge_shift = -0.0`, `contrast_boost = -0.0`, `decontaminate_strength = -0.0`）→ 正常受理され、レポート全浮動小数点フィールドで `v.to_bits() != (-0.0_f64).to_bits()` であること。
2. **異常入力・OOM 事前拒否**:
   - `extract_guided_alpha_matte` において巨大確保前に `RenderError::InvalidRequest` で拒否:
     - `width == 0` / `height == 0`
     - `u32` 乗算オーバーフロー（`u32::MAX × 2`）および画素予算上限超過（`65536 × 65536`、`4097 × 4096`）
     - `image_rgba8` 長不一致 / `trimap` 長不一致
     - `radius = 0`, `radius = 33`
     - `epsilon = 0.0`, `-1e-4`, `1.5`, `NaN`, `-NaN`, `Inf`, `-Inf`
     - `iterations = 0`, `iterations = 9`
     - `edge_shift = -1.1`, `1.1`, `NaN`, `-NaN`, `Inf`, `-Inf`
     - `feather_radius = 17`
     - `contrast_boost = -0.01`, `1.01`, `NaN`, `-NaN`, `Inf`, `-Inf`
     - `decontaminate_strength = -0.01`, `1.01`, `NaN`, `-NaN`, `Inf`, `-Inf`
   - `composite_matted_foreground_rgba8` において巨大確保前に `RenderError::InvalidRequest` で拒否:
     - `width == 0` / `height == 0`
     - `u32` 乗算オーバーフロー（`u32::MAX × 2`）および画素予算上限超過（`65536 × 65536`、`4097 × 4096`）
     - `foreground_rgba8` 長不一致 / `background_rgba8` 長不一致
3. **完全決定論性**:
   - 同一入力に対して `extract_guided_alpha_matte` および `composite_matted_foreground_rgba8` を 2 回実行し、`alpha_matte`・`foreground_rgba8`・合成出力 RGBA バイト列およびレポート全フィールド（整数一致・浮動小数点 `f64::to_bits()` 一致）が完全一致することを確認する。
