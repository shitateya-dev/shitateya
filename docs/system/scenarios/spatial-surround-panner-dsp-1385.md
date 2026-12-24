# 利用者シナリオ: マルチチャンネル 3D 空間オーディオパンナー・ダウンミックス検証・バイノーラル頭部陰影 DSP エンジン

- 関連 Issue: #1385
- 対象機能: 音声 DSP 機能（純 Rust・MIT 依存のみのマルチチャンネル 3D 空間パンナー［Stereo 2.0 / Surround 5.1 / Atmos 7.1.4］・4 次 Linkwitz-Riley 120 Hz LFE ローパス分離・5 種アニメーション移動軌跡・ITU-R BS.775 標準ダウンミックス＆実波形位相相関検証・Woodworth ITD/ILD 頭部陰影バイノーラルレンダラ）
- 今回のスコープと境界:
  - **本 PR の責務**: 既存メディア基盤・GUI・FFmpeg 連携・フロントエンドから独立した純計算の 3D 空間オーディオ実波形 DSP エンジンを `shitateya-core` の音声 DSP ドメインに追加し、利用者シナリオテスト（S1〜S5）でエネルギー保存・軸別単調性・LFE 低域分離・ダウンミックス位相相関・バイノーラル時間差／音量差／対称性・異常入力拒否・決定論性を実測検証する。
  - **本 PR で変更しない範囲**: 新規外部クレート追加、`Cargo.toml` / `Cargo.lock`、`src/`・`src-tauri/`・`crates/shitateya-cli/`・`crates/shitateya-core/src/app/`・`crates/shitateya-core/src/features/render/`・`crates/shitateya-core/src/features/timeline/`・`crates/shitateya-core/src/features/agent_bridge/` および既存の音声 DSP モジュール本体（`multiband_dynamics.rs` 等）は一切変更しない。

## ボーイスカウト整理の結論と根拠

- **結論**: 先行の構造整理や別 Issue への切り出しは**不要**。
- **根拠**: 既存の音声フィルタ、ダイナミクス、ピッチ・タイム伸縮、ノイズ除去、ステム書き出し、画面、外部連携のいずれも変更せずに独立モジュールとして完結できる。既存 `multiband_dynamics.rs` 内の `Lr4Section` は非公開であり、並行作業との衝突や不要な変更波及を避けるため、既存内部は改修せず新規ドメインモジュール内に 4 次 LR4 120 Hz ローパス処理を閉じる。

## 背景と目的

動画編集者や音声ミキシング担当者が映画・アニメ・配信作品の効果音や台詞の実音声データへ前後・左右・高さを含めた立体的な音像定位や移動軌跡を与え、低音専用チャンネル（LFE）へ低域成分のみを独立分離し、さらにヘッドホン向けバイノーラル立体再生とステレオ／モノラル再生へ折りたたんだ際の位相相関・音量変化を実波形ベースで高精度かつ決定論的に処理・検証できるようにする。

## 契約仕様（入力・処理・出力）

### 1. 対応マルチチャンネル構成（`SpatialChannelLayout`）
- `Stereo2_0`（2ch）: `[L, R]`（メイン 2ch、LFE なし）
- `Surround5_1`（6ch）: `[L, R, C, LFE, Ls, Rs]`（メイン 5ch、LFE = ch 3）
- `Atmos7_1_4`（12ch）: `[L, R, C, LFE, Lss, Rss, Lrs, Rrs, Ltf, Rtf, Ltr, Rtr]`（メイン 11ch、LFE = ch 3）

### 2. 設定パラメータと検証範囲（`SpatialPannerConfig`）
- `layout`: `SpatialChannelLayout`（既定 `Surround5_1`）
- `pan_x`: `-1.0..=1.0`（左 `-1.0` ↔ 右 `+1.0`、既定 `0.0`）
- `pan_y`: `-1.0..=1.0`（後方 `-1.0` ↔ 前方 `+1.0`、既定 `1.0`）
- `elevation_z`: `0.0..=1.0`（床面 `0.0` ↔ 天井 `1.0`、既定 `0.0`）
- `spread`: `0.0..=1.0`（点音源 `0.0` ↔ 全メイン均等拡散 `1.0`、既定 `0.0`）
- `center_divergence`: `0.0..=1.0`（離散センター集中 `0.0` ↔ ファントムステレオ分散 `1.0`、既定 `1.0`）
- `lfe_send_db`: `-60.0..=0.0`（`-60.0` で LFE 厳密ミュート `0.0`、既定 `-60.0`）
- `lfe_crossover_hz`: `40.0..=250.0`（既定 `120.0 Hz`）
- `trajectory`: `SpatialTrajectory`（既定 `StaticPoint`）
  - `StaticPoint`: `(pan_x, pan_y, elevation_z)` 固定
  - `Orbit360`: 水平半径 `0.85` の時計回り円周 `(0.85 * sin(2πt), 0.85 * cos(2πt), elevation_z)`（`t=0`: 前方、`t=0.25`: 右、`t=0.5`: 後方、`t=0.75`: 左、`t=1`: 前方閉合）
  - `FlybyFrontToRear`: `(pan_x * 0.2, 1.0 - 2.0 * t, sin(πt))`（前方床→頭上天井→後方床）
  - `LrPendulum`: `(-cos(2πt), pan_y, elevation_z)`（左→右→左閉合）
  - `HeightRise`: `(pan_x, pan_y, t)`（床→天井上昇）
- `phase_start` / `phase_end`: 各 `0.0..=1.0`（既定 `0.0` / `1.0`）。フレーム数 `N` のとき、サンプル `i` の位相を `N <= 1` で `phase_start`、`N > 1` で `phase_start + (i / (N - 1)) * (phase_end - phase_start)` としてサンプル単位で滑らかに評価する。

### 3. 等エネルギー 3D スピーカー配分（Constant-Power / 2D+Height VBAP 則）
エネルギー空間 `p_i >= 0`（`Σ p_i = 1.0`）で算出し、振幅ゲイン `g_i = sqrt(p_i)` を正規化して返す。
- `u = (x + 1.0) * 0.5`, `v = (y + 1.0) * 0.5`
- `e_l = cos²(u * π/2)`, `e_r = sin²(u * π/2)`（`e_l + e_r = 1.0`）
- `e_rear = cos²(v * π/2)`, `e_front = sin²(v * π/2)`（`e_rear + e_front = 1.0`）
- センター分配（`shared = 2.0 * min(e_l, e_r)`）:
  - `p_front_c = (1.0 - center_divergence) * shared`
  - `p_front_l = e_l - 0.5 * p_front_c`
  - `p_front_r = e_r - 0.5 * p_front_c`
  - （全 `center_divergence ∈ [0, 1]` で非負・和 `1.0`・`x` に対し `L` 単調非増加／`R` 単調非減少を同時成立させる。）
- `Stereo2_0`: `p[L] = e_l`, `p[R] = e_r`（`y`, `z`, `center_divergence`, `lfe` 非依存）。
- `Surround5_1`: 前方 `e_front * (p_front_l, p_front_r, p_front_c)`、後方 `e_rear * (e_l, e_r)`、`p[LFE] = 0.0`。
- `Atmos7_1_4`:
  - 高さエネルギー `e_height = z`、床面エネルギー `e_floor = 1.0 - z`。
  - 床面リング重み: `y >= 0` で `(w_front = y, w_side = 1 - y, w_rear = 0)`、`y < 0` で `(w_front = 0, w_side = 1 + y, w_rear = -y)`。
  - 天井 4ch: `e_height * e_front * (e_l, e_r)` を `Ltf/Rtf`、`e_height * e_rear * (e_l, e_r)` を `Ltr/Rtr` へ配分。
- 広がり `spread`: 全メインスピーカー `i` に対して `p_i' = (1.0 - spread) * p_i + spread / N_main` へ補間する（`N_main` は 2 / 5 / 11）。
- 最終正規化後、全メインスピーカーで **`|Σ g_i² - 1.0| <= 1e-6`**（実装上 `1e-12` オーダー）を厳密保証する。

### 4. LFE 独立 4 次 Linkwitz-Riley 120 Hz ローパス分離
- `Surround5_1` および `Atmos7_1_4` の LFE チャンネル（ch 3）へは、入力モノラル原音を 2 次 Butterworth（`Q = 1/√2`）2 段カスケードによる 4 次 Linkwitz-Riley ローパスフィルタ（既定 `120.0 Hz`、Direct Form II Transposed、`f64` 内部状態）へ通し、`lfe_send_db` に対応する線形ゲインを乗じて出力する。
- `lfe_send_db == -60.0` のときは厳密に `0.0`（ビットパターン `+0.0`）を出力する。
- `Stereo2_0` には LFE チャンネルが存在しないため、出力は 2ch `[L, R]` のみ。

### 5. ITU-R BS.775 標準ダウンミックス＆実波形位相相関検証（`folddown_to_stereo_and_mono`）
- 係数 `k = 1/√2 ≈ 0.70710678`（`-3.01 dB`）、LFE はダウンミックスから除外する。
- ステレオ 2ch:
  - `Stereo2_0`: `L_d = L`, `R_d = R`
  - `Surround5_1`: `L_d = L + k*C + k*Ls`, `R_d = R + k*C + k*Rs`
  - `Atmos7_1_4`: `L_d = L + k*C + k*Lss + k*Lrs + k*Ltf + k*Ltr`, `R_d = R + k*C + k*Rss + k*Rrs + k*Rtf + k*Rtr`
- モノラル 1ch: `M_d = (L_d + R_d) * k`
- 実波形メトリクス（`FolddownReport`）:
  - `input_total_rms`: LFE を除くメイン全チャンネルの二乗和をフレーム数で割り平方根を取った総エネルギー RMS。
  - `stereo_total_rms`: `(L_d² + R_d²)` のフレーム平均平方根。
  - `mono_rms`: `M_d²` のフレーム平均平方根。
  - `stereo_folddown_delta_db` / `mono_folddown_delta_db`: `20 * log10(rms_out / input_total_rms)`（`[-120.0, 120.0]` クランプ、入力無音時は `0.0`、入力有音かつ出力無音時は `-120.0`）。
  - `phase_correlation`: 実波形の Pearson 相関係数 `sum(L_d * R_d) / sqrt(sum(L_d²) * sum(R_d²))`（`[-1.0, 1.0]` クランプ、片側または両側エネルギー `<= 1e-24` の退化／無音時は `0.0`）。
  - `stereo_peak_linear` / `mono_peak_linear`: 最終 `f32` 出力列の最大絶対値（`+0.0` 正規化）。

### 6. バイノーラル ITD + ILD 頭部陰影ヘッドホンレンダラ（`render_binaural_spatial`）
- Woodworth 球体頭部モデル（頭部半径 `0.0875 m`、音速 `343.0 m/s`）:
  - 実効横偏位 `x_eff = x * (1.0 - spread)`、角度 `theta = x_eff * (π/2) * (1.0 - 0.35 * z)`。
  - 両耳間時間差 `itd_sec = (0.0875 / 343.0) * (|theta| + sin(|theta|))`（`x = ±1.0, z = 0.0, spread = 0.0` で約 `0.656 ms`）。
  - 近側耳遅延 `0`、遠側耳遅延 `itd_sec * sample_rate_hz` を 4 点エルミート（Catmull-Rom）分数遅延補間で適用（負インデックスは `0.0` パディング）。
- 両耳間音量差 ILD＋遠側耳 1 次ローパス頭部陰影フィルタ:
  - `amt = |theta| / (π/2)` に対し、`g_near_base = 1/√2 * (1.0 + 0.35 * amt)`, `g_far_base = 1/√2 * (1.0 - 0.55 * amt)` を `g_near² + g_far² = 1.0` に正規化して乗算する（中央で完全等量、全横振りで約 `9.54 dB` の広帯域 ILD）。
  - 遠側耳にはカットオフ周波数を `min(18_000, 0.45 * sr)` から `1_200 Hz` へ対数補間する 1 次ローパスフィルタを適用し、高域（4 kHz）での明確な頭部陰影減衰を得る（近側耳・中央時はフィルタ係数 `1.0` で無劣化通過）。
  - 左右完全対称構造により、`pan_x = -1.0` は `pan_x = +1.0` の L/R 完全反転、`pan_x = 0.0` は L/R ビット単位完全一致（差分 `0.0`）を保証する。

### 7. 厳格バリデーション・OOM 事前拒否・`-0.0`/`NaN` ゼロ・決定論性
- `sample_rate_hz`: `8_000..=192_000 Hz`（範囲外拒否）。
- 空入力、チャンネル構成と割り切れないインターリーブ長、非有限 PCM サンプル（`NaN` / `-NaN` / `±Inf`）、範囲外／非有限パラメータを拒否。
- `frames.checked_mul(out_channels)` のオーバーフローおよび上限 `MAX_SPATIAL_OUTPUT_SAMPLES`（`48_000 * 60 * 12 = 34_560_000`）超過をバッファ確保前に拒否。
- 全出力 `f32` サンプルおよび全レポート `f64` 数値の有限性と `-0.0` ビット排除（`to_bits() != (-0.0_f64).to_bits()` / `(-0.0_f32).to_bits()`）を保証。
- 同一入力での 2 回実行で全サンプル・全レポート値がビット単位で完全一致。

## 検証シナリオ（S1〜S5 定量実波形テスト）

### S1: 3 種マルチチャンネル出力のエネルギー保存と軸別単調性
- `Stereo2_0`・`Surround5_1`・`Atmos7_1_4` の全方式・代表座標・全 5 軌跡位相で `|Σ g_i² - 1.0| <= 1e-6` を確認。
- 左右 `pan_x: -1.0 → 0.0 → +1.0` で L 側総エネルギー単調減少・R 側総エネルギー単調増加を確認（実波形 RMS でも一致確認）。
- `Atmos7_1_4` で `elevation_z: 0.0 → 0.5 → 1.0` に対し天井 4ch（`Ltf/Rtf/Ltr/Rtr`）総エネルギーが `0.0 → 0.5 → 1.0` へ単調増加することを確認。
- `spread: 0.0 → 0.5 → 1.0` で最大チャンネル集中度（`max g_i²`）が単調減少し、`1.0` で全メインチャンネル均等（`1 / N_main`）となることを確認。
- `center_divergence: 0.0 → 0.5 → 1.0`（`pan_x = 0, pan_y = 1, z = 0, spread = 0`）で `C` ゲイン単調減少・`L/R` ゲイン単調増加を確認。

### S2: 5 種アニメーション移動軌跡のサンプル単位連続性と到達検証
- `StaticPoint` / `Orbit360` / `FlybyFrontToRear` / `LrPendulum` / `HeightRise` の各軌跡を 48 kHz 実音声へ適用し、終始有限・`-0.0` ゼロ・隣接サンプルの急変がない滑らかなエネルギー遷移と、各軌跡固有の端点・通過点（`Orbit360` の前後左右巡回・閉合、`FlybyFrontToRear` の頭上天井通過、`LrPendulum` の左右往復閉合、`HeightRise` の床→天井上昇）を実波形エネルギーで確認する。

### S3: LFE 独立 4 次 LR4 120 Hz ローパス分離
- 48 kHz `Surround5_1` および `Atmos7_1_4` に `60 Hz` 正弦波と `1000 Hz` 正弦波（各 0.5 秒、`lfe_send_db = 0.0`）を個別入力し、過渡収束後の定常区間（先頭 100 ms 除外）で LFE 出力 RMS を実測する。
- **成功基準**: `60 Hz` が通過（入力比減衰 `< 3.0 dB`）、`1000 Hz` が入力比 **`40.0 dB` 以上減衰**、`lfe_send_db = -60.0` では LFE 全サンプルが厳密に `+0.0`（`to_bits() == 0`）、`Stereo2_0` では LFE 非搭載（出力長 `frames * 2`）であること。

### S4: ITU-R BS.775 ダウンミックス＆実波形位相相関検証
- `Surround5_1` / `Atmos7_1_4` / `Stereo2_0` のマルチチャンネル実波形を入力し、以下を確認する:
  - 同相信号（`L = R` または `C` 単独）で `phase_correlation` が **`>= 0.9999`**、`stereo_folddown_delta_db` および `mono_folddown_delta_db` が **`0.0 ± 0.05 dB`**。
  - 逆相信号（`L = +s, R = -s`、他 0）で `phase_correlation` が **`<= -0.9999`**、モノラル出力が大幅に減衰（`mono_folddown_delta_db <= -40.0 dB`）。
  - 片側単独信号（`L = s, R = 0`）で `mono_folddown_delta_db` が **`-3.01 ± 0.05 dB`**、`phase_correlation == 0.0`。
  - LFE に大振幅低域を入れてもダウンミックス波形（ステレオ・モノラル）に影響しないこと（LFE 除外契約）。
  - 全出力サンプル・全指標が有限かつ `-0.0` ゼロ。

### S5: バイノーラル ITD/ILD 頭部陰影・対称性・バリデーション・決定論性
- 48 kHz で `pan_x = +1.0`（`pan_y = 0.0, z = 0.0, spread = 0.0`）に対し、バースト／インパルスおよび `4 kHz` 正弦波を入力し:
  - **ITD**: 右耳が左耳より先に到達し、相互相関ピーク遅延が約 **`0.656 ms`（`±0.10 ms` 以内）**。
  - **ILD / 頭部陰影**: `4 kHz` 定常区間で右耳 RMS が左耳 RMS より **`>= 12.0 dB`** 高い。
  - **完全左右対称**: `pan_x = -1.0` の `(L, R)` が `pan_x = +1.0` の `(R, L)` と誤差 `<= 1e-6`（実質ビット一致）で反転一致。
  - **中央完全一致**: `pan_x = 0.0` で全フレーム `L[i].to_bits() == R[i].to_bits()`（差分 `0.0`）。
- 境界・異常入力・OOM 事前拒否・決定論性:
  - `sample_rate_hz = 7_999 / 192_001` 拒否、`8_000 / 192_000` 受理。
  - 空入力、端数チャンネル長、`NaN / -NaN / ±Inf` 入力、範囲外パラメータ、`usize::MAX` 等の予算オーバーフロー・`MAX_SPATIAL_OUTPUT_SAMPLES` 超過を事前拒否。
  - 無音入力（`+0.0` / `-0.0` 混在）で全出力・全指標に `-0.0` ビットゼロ。
  - 同一入力 2 回実行で全出力サンプルおよび全レポート値がビット単位で完全一致。

## 落とし穴の事前点検
- `center_divergence < 1.0` で `pan_x: -1 → +1` の L/R 単調性が崩れないよう、`shared = 2 * min(e_l, e_r)` でセンター抽出する。
- `elevation_z: 0 → 1` で `Atmos7_1_4` の天井エネルギーが欠落・超過しないよう、エネルギー空間で `e_height = z`, `e_floor = 1 - z` として配分する。
- バイノーラル遠側耳の ILD をゼロに落としすぎると ITD 遅延が計測不能になるため、広帯域 ILD は約 `9.54 dB` に留めつつ 1 次ローパス頭部陰影フィルタで高域 ILD を強く確保する。
- `f64 -> f32` 変換後や `0.0 * (-1.0)` 演算で `-0.0` ビットが混入しないよう、全出力・全メトリクスへ `-0.0` 正規化を適用する。
- 既存 `Lr4Section` の流用のために `multiband_dynamics.rs` を編集せず、新規モジュール内に閉じて並行 PR との衝突をゼロにする。
