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
  - `1..=254`（代表 `TRIMAP_UNKNOWN = 128`）: 推定対象領域。
- **Straight Alpha 正規化契約**:
  - `extract_guided_alpha_matte` の出力では、全画素で `alpha_matte[i] == foreground_rgba8[i * 4 + 3]` を満たす。
  - `extract_guided_alpha_matte` において入力 `image_rgba8` の `alpha == 0` 画素は RGB 値を `[0, 0, 0]` として扱い、隠し RGB がガイド・色推定・可視画素へ漏洩しないようにする。
  - 出力の `alpha == 0` 画素は常に `[0, 0, 0, 0]` へ正規化する。
  - `composite_matted_foreground_rgba8` は前景・背景ともに `alpha == 0` の隠し RGB を一切参照せず、出力 `alpha == 0` 時は `[0, 0, 0, 0]` へ正規化する。
- **パラメータ許容範囲と事前拒否境界**:
  - 画素予算上限: **1 画像あたり** `MAX_ALPHA_MATTING_PIXELS = 16_777_216`（`4096 × 4096`）。`width == 0` / `height == 0` / `width.checked_mul(height)` オーバーフロー / 予算超過 / バッファ長不一致を巨大メモリ確保前に `RenderError::InvalidRequest` で拒否する。
  - `radius`: `1..=32`（既定 `6`）。
  - `epsilon`: 有限かつ `1e-8..=1.0`（既定 `1e-4`）。
  - `iterations`: `1..=8`（既定 `3`）。
  - `edge_shift`: 有限かつ `-1.0..=1.0`（既定 `0.0`）。
  - `feather_radius`: `0..=16`（既定 `0`）。
  - `contrast_boost`: 有限かつ `0.0..=1.0`（既定 `0.0`）。
  - `decontaminate_strength`: 有限かつ `0.0..=1.0`（既定 `1.0`）。
  - すべての `NaN` / `-NaN` / `±Inf` は符号ビットに依存せず `!v.is_finite()` で拒否し、レポート上の浮動小数点 `-0.0` は `+0.0` へ正規化する。
  - 決定論性: 超越関数を使わず逐次 `f64` 演算（`+`, `-`, `*`, `/`, `sqrt`, `clamp` 等）で構成し、同一入力に対する複数回実行がビット単位で完全一致する。

## 一本道シナリオ

### S1: 半透明エッジ／毛髪風マット復元精度とハード制約遵守

1. 制作者が、既知の滑らかな半透明アルファ `α_gt`（細い斜め／縦の毛髪風ストランド＋滑らかなフェザー曲線を含む）を持つ前景を対照的な背景上へ合成した画像と、確定前景（`255`）・確定背景（`0`）・未知境界帯（`128`）からなるトリマップを `extract_guided_alpha_matte` に渡す。
2. 復元された `alpha_matte` を真の `α_gt` と比較し、単純二値トリマップ／しきい値処理（例: 未知領域の輝度または距離による二値切り抜き）の MAE / SAD / PSNR と突き合わせる。
   - **期待結果**:
     - 復元 `alpha_matte` の未知領域および画像全体の MAE / SAD が単純二値切り抜きを大きく下回り、PSNR が **`>= 26.0 dB`** かつ二値ベースライン比で **`+8.0 dB` 以上**改善する。
     - すべての `trimap == 255` 画素で `alpha_matte == 255`、すべての `trimap == 0` 画素で `alpha_matte == 0` および `foreground_rgba8 == [0, 0, 0, 0]` が 100% 守られる。
     - `alpha_matte` と `foreground_rgba8` のアルファチャネルが全画素一致し、レポートの画素数内訳（`foreground_pixels + background_pixels + unknown_pixels == width * height`）が実入力と一致する。

### S2: 前景境界色かぶり除去（デコンタミネーション）の定量改善と確定前景非破壊保持

1. 制作者が、鮮やかな背景色（例: 高彩度グリーンまたはマゼンタ）の上に真の前景色と既知の半透明アルファで合成された画像とトリマップを用意する。
2. `decontaminate_strength = 0.0` と `decontaminate_strength = 1.0` の 2 条件で `extract_guided_alpha_matte` を実行し、境界半透明画素（`0.15 <= α <= 0.85` 相当の `u8` 帯）における真の前景色に対する RGB 色誤差 MAE と、元背景色成分（例: 緑チャネル過剰量）を比較する。
3. さらに `decontaminate_strength = 0.5` を実行し、中間強度が `0.0` と `1.0` の間に収まることを確認する。
   - **期待結果**:
     - `decontaminate_strength = 1.0` は `0.0` と比べて、境界半透明画素の真の前景色に対する RGB MAE を **50% 以上低減**する（`mae_1 <= mae_0 * 0.5`）。
     - `decontaminate_strength = 0.5` の RGB MAE は `mae_1` と `mae_0` の間に位置する。
     - `decontaminate_strength = 0.0` 時、すべての `alpha > 0` 画素の RGB は元画像とビット完全一致する。
     - `decontaminate_strength = 1.0` を含む全条件で、すべての確定前景内部画素（`trimap == 255`）の RGBA 変化が **ゼロ**（ビット完全一致）である。
     - レポートの `decontaminated_pixels` は `decontaminate_strength = 0.0` 時に `0`、`1.0` 時に `> 0` となる。

### S3: パラメータ応答性（edge_shift / feather_radius / contrast_boost / radius / epsilon / iterations）

1. 制作者が、同一の半透明境界入力に対して以下を個別に変化させ、`extract_guided_alpha_matte` を実行する:
   - `edge_shift`: `-0.6`, `0.0`, `+0.6`
   - `feather_radius`: `0`, `2`, `6`
   - `contrast_boost`: `0.0`, `0.8`
   - `radius` / `epsilon`: 小半径・小イプシロン vs 大半径・大イプシロン
   - `iterations`: `1`, `3`, `6`
   - **期待結果**:
     - `edge_shift = -0.6 < 0.0 < +0.6` の順に、`report.mean_unknown_alpha` が**単調増加**（負で減少・正で増加）する。
     - `feather_radius` を `0 → 2 → 6` へ広げると、未知境界の隣接画素間アルファ勾配平均（または最大勾配）が段階的に緩和（減少）しつつ、ハード制約（`255` / `0`）は維持される。
     - `contrast_boost = 0.8` は `0.0` に比べて未知領域の中間値（`0.5` 付近）から両端（`0` / `1`）への分離が強まる（`0.5` からの平均絶対距離が増加）。
     - `radius` / `epsilon` の変更で出力マットが有意に応答し、`iterations` を `1 → 3 → 6` へ増やしても発散・`NaN` なく安定収束する（反復後半のステップ間 MAE が初期ステップ差より縮小または極小に保たれる）。

### S4: 別背景へのクリーン合成と Straight Alpha 隠し RGB 不変性

1. 制作者が、色かぶり除去済み前景 RGBA8（`decontaminate_strength = 1.0`）と未除去前景 RGBA8（`decontaminate_strength = 0.0`）を、元背景（例: 鮮やかな緑）と対照的な別背景（例: 暗い紺や白）上へ `composite_matted_foreground_rgba8` で合成する。
2. 比較用の基準画像として、真の前景色・真のアルファで同じ別背景へ合成した画像を用意し、境界領域の合成色誤差 MAE および緑フリンジ残留量を比較する。
3. さらに、前景 RGBA8 と背景 RGBA8 の `alpha == 0` 画素の隠し RGB を極端な別色（例: `[255, 0, 255, 0]` vs `[0, 255, 255, 0]`）に摂動させた 2 組で `composite_matted_foreground_rgba8` を実行し、また全透明前景 × 全透明背景での合成結果も確認する。
   - **期待結果**:
     - 色かぶり除去済み前景の合成結果は、未除去前景の合成結果に比べて、真の合成画像に対する境界 RGB MAE および元背景色フリンジ残留を大幅に低減（50% 以上改善）する。
     - `alpha == 0` 隠し RGB の摂動は `composite_matted_foreground_rgba8` の出力バイト列に一切影響しない（完全一致）。
     - 全透明前景 × 全透明背景の合成出力は全画素 `[0, 0, 0, 0]` となる。
     - `extract_guided_alpha_matte` においても、入力 `image_rgba8` の `alpha == 0` 画素の隠し RGB 摂動が出力に一切影響しない。

### S5: 境界入力・退化入力・OOM 事前拒否・非有限値拒否・決定論性

1. **境界／退化入力**:
   - 全前景トリマップ（全画素 `255`、未知 `0` 画素）→ 入力 `alpha > 0` の画素は入力 RGBA の RGB をビット完全保持し出力アルファは `255`（入力 `alpha == 0` 画素は隠し RGB 隔離契約どおり `[0, 0, 0, 255]`）、`unknown_pixels == 0`、`mean_unknown_alpha == 0.0`。
   - 全背景トリマップ（全画素 `0`、未知 `0` 画素）→ 全画素 `[0, 0, 0, 0]`。
   - 確定前景 0 かつ未知あり／確定背景 0 かつ未知あり／全未知トリマップ → パニック・`NaN`・`Inf` なく安全に正常完了。
   - `1×1` および奇数寸法（例: `3×5`、`65×47`）→ パニック・境界外参照なしで正常完了。
   - `-0.0` のパラメータ入力（`edge_shift = -0.0`, `contrast_boost = -0.0`, `decontaminate_strength = -0.0`）→ 正常受理され、レポート内浮動小数点値に `-0.0` が残らない。
2. **異常入力・OOM 事前拒否**:
   - 以下のすべてを巨大確保前に `RenderError::InvalidRequest` で拒否する:
     - `width == 0` / `height == 0`
     - `width.checked_mul(height)` オーバーフロー（例: `u32::MAX × 2`、`65536 × 65536`）
     - `MAX_ALPHA_MATTING_PIXELS` 超過（例: `4097 × 4096`）
     - `image_rgba8` 長不一致 / `trimap` 長不一致 / `background_rgba8` 長不一致
     - `radius = 0`, `radius = 33`
     - `epsilon = 0.0`, `-1e-4`, `1.5`, `NaN`, `-NaN`, `Inf`, `-Inf`
     - `iterations = 0`, `iterations = 9`
     - `edge_shift = -1.1`, `1.1`, `NaN`, `-NaN`, `Inf`, `-Inf`
     - `feather_radius = 17`
     - `contrast_boost = -0.01`, `1.01`, `NaN`, `-NaN`, `Inf`, `-Inf`
     - `decontaminate_strength = -0.01`, `1.01`, `NaN`, `-NaN`, `Inf`, `-Inf`
3. **完全決定論性**:
   - 同一入力に対して `extract_guided_alpha_matte` および `composite_matted_foreground_rgba8` を 2 回実行し、出力バイト列とレポート全浮動小数点フィールドの `f64::to_bits()` が完全一致することを確認する。
