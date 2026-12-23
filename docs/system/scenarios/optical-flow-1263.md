# マルチスケール・オプティカルフロー＆動き補償中間フレーム補間 利用者シナリオ (Issue #1263)

## 目的

映像編集者・アニメ制作者・モーショングラフィックス制作者および連携ツールが、前後 2 枚の RGBA フレームから被写体と背景の動きを高精度に推定し、オクルージョン（隠れ・出現）やハードカット（シーン切替）を考慮した滑らかで輪郭の鮮明な中間フレームを生成できるようにする。

新規外部クレートは追加せず、純粋な Rust ドメイン処理（`crates/shitateya-core/src/features/timeline/domain/optical_flow.rs`）として提供する。

## 変更対象の範囲

- `docs/system/scenarios/optical-flow-1263.md`（本シナリオ定義）
- `crates/shitateya-core/src/features/timeline/domain/optical_flow.rs`（新規：マルチスケール・オプティカルフロー推定、双方向整合性・オクルージョン検出、双方向動き補償中間フレーム補間、ハードカット保護、リタイム変換計画）
- `crates/shitateya-core/src/features/timeline/domain/mod.rs`（公開モジュール宣言と最小限の再公開のみ）
- `crates/shitateya-core/tests/optical_flow_1263_scenarios.rs`（新規：利用者シナリオ・定量的画質ベンチマーク検証）
- 非接触：`Cargo.toml` / `Cargo.lock`、`src-tauri/`、`crates/shitateya-core/src/features/render/`、`crates/shitateya-core/src/features/agent_bridge/`、`crates/shitateya-core/src/features/audio_dsp/`、`crates/shitateya-core/src/features/timeline/adapters/`、`src/`

## 公開契約と定数

- 定数（本モジュール新規定義）：
  - `MAX_OPTICAL_FLOW_PIXELS: usize = 16_777_216`（`4096 × 4096`、既存 `timeline/` に同一上限の前例がないため新規上限として定義）
  - `MAX_RETIME_OUTPUT_FRAMES: usize = 1_000_000`
  - `DEFAULT_OCCLUSION_THRESHOLD_PX: f64 = 1.5`
  - `DEFAULT_SCENE_CUT_THRESHOLD: f64 = 0.42`
  - `MAX_PYRAMID_LEVELS: usize = 8`
- `OpticalFlowField { width, height, dx, dy }`：各画素の A→B 方向変位（単位：px）。
- `OpticalFlowConfig`（`validate()` で範囲検査）：
  - `pyramid_levels`: `0`（自動：最小辺 `>= 16` まで縮小、最大 `MAX_PYRAMID_LEVELS` 段）または `1..=8`
  - `window_radius`: `1..=7`（既定 `3` ＝ 7×7 窓）
  - `iterations_per_level`: `1..=20`（既定 `6`）
  - `regularization`: 有限かつ `1e-6..=1e3`（既定 `1e-3`）
  - `occlusion_threshold_px`: 有限かつ `(0.0, 64.0]`（既定 `1.5`）
  - `scene_cut_threshold`: 有限かつ `(0.0, 2.0]`（既定 `0.42`）
  - `smoothing_iterations`: `0..=5`（既定 `2`）
  - `max_displacement_px`: 有限かつ `(0.0, 512.0]`（既定 `64.0`）
- `FrameInterpolationStats`：`width`, `height`, `t`, `scene_cut_detected`, `scene_cut_score`, `mean_motion_px`, `max_motion_px`, `occluded_pixels`, `pyramid_levels`。
- `InterpolatedFrameResult { rgba, stats }`：補間結果 RGBA バッファと統計情報。
- `RetimeFrameSample { output_frame_index, frame_a_idx, frame_b_idx, t }`：フレームレート変換・速度変更計画の各出力サンプル。
- 主要関数：`estimate_optical_flow`, `compute_occlusion_mask`, `detect_scene_cut_score`, `interpolate_frame`, `interpolate_frame_with_flow`, `plan_retime_frames`。

## 優先順位（端点・ハードカットと Straight Alpha 正規化）

- `t == 0.0`、`t == 1.0`、およびハードカット保護発動時（`scene_cut_detected == true`）は、**入力元フレームのバイト列をそのまま無加工で返す（ビット完全一致を最優先）**。
- 通常の中間フレーム合成時（`0.0 < t < 1.0` かつ `scene_cut_detected == false`）は、プリマルチプライド色空間で補間・復元したうえで、**出力 `alpha == 0` の全画素を厳密に `[0, 0, 0, 0]` へ正規化する**。
- 入力の透明画素（`alpha == 0`）の隠し RGB 値は読み込み直後にプリマルチプライド化で常に 0 となるため、**全 `t` においてフロー場・オクルージョン判定・統計値・通常中間フレーム出力は隠し RGB の差分に対してビット完全不変**である。

## ボーイスカウト整理の確認

- 結論：**不要**
- 根拠：対象である `crates/shitateya-core/src/features/timeline/domain/` には既存の純粋ドメイン処理が独立モジュール単位で配置されており、オプティカルフローやフレーム補間に関する既存実装・重複テストは 0 件であるため、構造変更なしで安全に追加できる。

## 利用者シナリオ

### シナリオ 1: 水平・斜め移動・大移動（±16px 以上）・サブピクセル・等輝度クロマエッジでの動き推定と補間

- **場面**：テクスチャを持つ被写体／パターンが、(a) サブピクセル微動（例：`(+0.5, +0.25)` px）、(b) 水平移動（例：`+16` px）、(c) 斜め大移動（例：`(+12, +8)` px / `(+20, 0)` px）、(d) Rec.709 輝度が等しく色差のみ異なる等輝度クロマエッジ（赤／緑系）で移動する。
- **操作**：`pyramid_levels = 0`（自動）で `estimate_optical_flow` を実行し、`interpolate_frame`（`t = 0.0, 0.25, 0.5, 0.75, 1.0`）を実行する。また `interpolate_frame_with_flow` へ同一の `(flow_ab, flow_ba)` を渡して結果を照合する。
- **期待結果**：
  - `t == 0.0` は `frame_a` とビット完全一致、`t == 1.0` は `frame_b` とビット完全一致する。
  - 全ケースで `stats.scene_cut_detected == false`、かつ最小辺 `>= 32` px の画像では自動段数 `stats.pyramid_levels >= 2`。
  - `estimate_optical_flow` の内部テクスチャ領域における平均／中央値 `(dx, dy)` が真の変位と同じ符号を持ち、許容誤差内（サブピクセル・水平・斜め大移動で誤差 `<= 2.0 px` 目安、各テストで真値と照合してアサート）に収まる。
  - `t = 0.25, 0.5, 0.75` の各中間フレームで、真値フレームに対する誤差が単純クロスフェード（線形ブレンド）および最近傍コマ保持（hold）より大幅に改善する：
    - 水平移動（±16px 以上）・斜め移動・等輝度クロマエッジの `t = 0.5` で、**クロスフェード比・保持比ともに PSNR `+3.0 dB` 以上**かつ **MAE / RMSE が厳密に低下**（実測値を標準出力へ記録しアサート）。
    - `t = 0.25` および `t = 0.75` でも真値フレームに対しクロスフェード・保持比で MAE / RMSE 改善および PSNR 向上を確認する。
  - `interpolate_frame_with_flow` の出力（RGBA・統計値）が `interpolate_frame` とビット完全一致する。

### シナリオ 2: 背景テクスチャ上を移動する前景オブジェクトのオクルージョン検出と二重残像回避

- **場面**：模様のある静止背景の前を、別の質感・色を持つ前景オブジェクトが水平移動（例：`+14` px）して背景の一部を覆い・出現させる。
- **操作**：`estimate_optical_flow`（A→B / B→A）、`compute_occlusion_mask`、`interpolate_frame`（`t = 0.5`）を実行する。
- **期待結果**：
  - `stats.scene_cut_detected == false`、`stats.pyramid_levels >= 2`、`stats.mean_motion_px > 0.0`、`stats.max_motion_px > 0.0`。
  - `stats.occluded_pixels` が `compute_occlusion_mask(flow_ab, flow_ba, config.occlusion_threshold_px)` の `true` 画素数と完全一致し、`0 < occluded_pixels < width * height` である。
  - 空間的妥当性：真の隠れ／出現帯域（前景が通過する周辺領域）でオクルージョンが検出される一方、前景から離れた静止背景 ROI での誤検出率が `5%` 以下に抑えられ、静止背景の MAE が低く保たれる（二重ゴーストの偽陽性防止）。
  - 全体 `t = 0.5` の真値に対する MAE / RMSE がクロスフェード・最近傍保持より厳密に低く、PSNR が双方比で **`+3.0 dB` 以上**向上する。

### シナリオ 3: カメラパン（画面全体並進）と反対方向へすれ違う 2 物体

- **場面**：(a) 豊かなテクスチャ背景全体がパン移動（例：`(+12, -4)` px）する映像、(b) 異なるテクスチャを持つ 2 物体が静止背景上で反対方向（例：物体 1 が `+12` px、物体 2 が `-12` px）へすれ違う映像。
- **操作**：各ペアについて `estimate_optical_flow` および `interpolate_frame`（`t = 0.5`）を実行し、クロスフェードおよび最近傍保持と比較する。
- **期待結果**：
  - 両ケースとも `stats.scene_cut_detected == false`。
  - (a) カメラパン：内部領域の平均／中央値フローが真のパン移動ベクトルと同符号・誤差 `<= 1.5 px` で一致し、真値に対する PSNR がクロスフェード比・保持比ともに **`+3.0 dB` 以上**向上かつ MAE / RMSE が低下する。
  - (b) 反対方向すれ違い：**平均値で片側の失敗を隠さないよう、物体 1 の ROI・物体 2 の ROI を個別に評価**し、物体 1 で `dx > 0`・物体 2 で `dx < 0`（逆符号）であることを確認する。さらに全体および各物体 ROI で、クロスフェード・最近傍保持より MAE / RMSE が低く PSNR が向上する（全体で双方比 **`+3.0 dB` 以上**）。

### シナリオ 4: Straight Alpha 安全（隠し RGB 滲み防止・半透明境界・全透明フレーム）

- **場面**：
  1. 透過領域と不透明物体、および半透明境界画素（`0 < alpha < 255`）を含むフレームで、透明画素（`alpha == 0`）に異なる隠し RGB（例：`[255, 0, 0, 0]` と `[0, 255, 0, 0]`）を入れた 2 組のペア。
  2. 全画素が `alpha == 0`（隠し RGB は任意）の全透明フレームペア。
- **操作**：それぞれ `estimate_optical_flow`・`compute_occlusion_mask`・`interpolate_frame`（`t = 0.0, 0.5, 1.0`）を実行する。
- **期待結果**：
  - 通常中間フレーム（`t = 0.5`）の出力で `alpha == 0` の全画素が厳密に `[0, 0, 0, 0]` である。
  - 隠し RGB のみを差し替えた 2 組で、推定フロー場（`dx`, `dy` 全要素）・オクルージョンマスク・統計値・`t = 0.5` の出力 RGBA（半透明境界画素を含む）が **ビット完全一致**し、隠し赤／緑色が半透明境界や穴へ一切滲まない。
  - 全透明フレームペアではゼロ除算・`NaN` が起きず、`scene_cut_detected == false`、`scene_cut_score == 0.0`、`t = 0.5` の全出力画素が `[0, 0, 0, 0]` である。

### シナリオ 5: ハードカット（シーン切替）自動保護と同一フレーム安定性

- **場面**：
  1. 平均輝度・色分布が大きく異なる 2 シーンの切り替わりペア。
  2. 完全に同一のフレームペア。
- **操作**：`detect_scene_cut_score` と `interpolate_frame`（`t = 0.0, 0.25, 0.5, 0.75, 1.0`）を実行し、`scene_cut_threshold` を `score` ちょうどおよび `score + 1e-6` に設定して境界検証を行う。
- **期待結果**：
  - カット切り替わりペア（閾値既定値 `0.42`）で `scene_cut_detected == true` かつ `scene_cut_score >= config.scene_cut_threshold`。
  - `t < 0.5`（`0.25`）は `frame_a` とビット完全一致、`t >= 0.5`（`0.5`, `0.75`）は `frame_b` とビット完全一致し、モーフィング破綻や二重残像が発生しない。
  - 閾値境界：`config.scene_cut_threshold == score` では `scene_cut_detected == true`、`config.scene_cut_threshold == score + 1e-6` では `scene_cut_detected == false`（偽陽性なし）。
  - 同一フレームペアでは `scene_cut_score == 0.0`、`scene_cut_detected == false`、`max_motion_px == 0.0` となり、`t = 0.5` の出力が元フレームと一致する。

### シナリオ 6: シーケンス・フレームレート変換・スローモーション計画（`plan_retime_frames`）

- **算出契約**：
  - `out_count = ((input_frame_count as f64) * (output_fps / (input_fps * speed_factor))).round().max(1.0) as usize`（`MAX_RETIME_OUTPUT_FRAMES = 1_000_000` を超える場合、または算出値が非有限の場合は `Err(TimelineError::InvalidSpec(_))`）。
  - 各 `i in 0..out_count` に対し `src_pos = (i as f64) * (input_fps * speed_factor / output_fps)` を `[0.0, (input_frame_count - 1) as f64]` にクランプする。
  - `frame_a_idx = src_pos.floor() as usize`、`raw_t = src_pos - frame_a_idx as f64`。
  - 整数境界（`raw_t <= 1e-12`）では `frame_b_idx = frame_a_idx, t = 0.0`。最終フレーム到達（`frame_a_idx + 1 >= input_frame_count`）では `frame_a_idx = frame_b_idx = input_frame_count - 1, t = 0.0`。それ以外は `frame_b_idx = frame_a_idx + 1, t = raw_t`。
- **検証ケースと期待結果**：
  - 2x スロー（`N = 10, 24->24, speed = 0.5`）：`20` サンプル、`i = 0,1,2,3` が `(0,0,0.0), (0,1,0.5), (1,1,0.0), (1,2,0.5)`（`|t - exp| <= 1e-9`）。
  - 4x スロー（`N = 5, 24->24, speed = 0.25`）：`20` サンプル、`0.25` 刻み。
  - フレームレート変換（`N = 24, 24->60, speed = 1.0`）：`60` サンプル、`i = 0..5` が `0.0, 0.4, 0.8, 1.2, 1.6, 2.0` に対応（`|t - exp| <= 1e-9`）。
  - 倍速（`N = 20, 24->24, speed = 2.0`）：`10` サンプル、`frame_a_idx = 0, 2, 4, ...`。
  - 単一フレーム（`N = 1, 24->60, speed = 1.0`）：`3` サンプル（`round(1 * 60 / 24) = 3`）、全要素が `(0, 0, 0.0)`。
  - 全要素で `output_frame_index == i`（厳密連番）、`frame_a_idx` 非減少、`0 <= frame_a_idx <= frame_b_idx < N`、`0.0 <= t <= 1.0`。

### シナリオ 7: 奇数寸法・決定論性・異常入力拒否・画素予算上限ガード

- **場面と操作**：
  1. 奇数・極小寸法（`1×1`, `3×3`, `65×47`）で `estimate_optical_flow`・`interpolate_frame` を実行する。
  2. 同一正常入力で複数回実行し、結果の完全一致を確認する。
  3. 異常入力を各公開関数へ渡す：
     - 空寸法（`0×0`, `0×16`, `16×0`）
     - バッファ長不一致
     - 非有限・範囲外 `t`（`NaN`, `f64::INFINITY`, `-0.01`, `1.01`）
     - 画素予算超過（`4096 × 4097 = 16_781_312 > MAX_OPTICAL_FLOW_PIXELS`）：配列長不一致ではなく画素予算上限エラーであることをエラーメッセージで区別検証する
     - 乗算オーバーフロー寸法（`65536 × 65536`：`u32` 折り返しで 0 になる寸法、および `u32::MAX × 2`）
     - `OpticalFlowConfig` 不正値（`pyramid_levels = 9`、`window_radius = 0 / 8`、`iterations_per_level = 0 / 21`、`regularization = 0.0 / -1.0 / NaN / 1e4`、`occlusion_threshold_px = 0.0 / -1.0 / NaN / 65.0`、`scene_cut_threshold = 0.0 / -0.1 / NaN / 2.5`、`smoothing_iterations = 6`、`max_displacement_px = 0.0 / -1.0 / NaN / 513.0`）
     - `interpolate_frame_with_flow` への寸法不一致フロー場・非有限値（`NaN`/`Inf`）を含むフロー場
     - `plan_retime_frames` への不正値（`input_frame_count = 0`、0/負/非有限 FPS、0/負/非有限 `speed_factor`、`MAX_RETIME_OUTPUT_FRAMES` 超過）
- **期待結果**：
  - 奇数・極小寸法（`1×1`, `3×3`, `65×47`）はパニックせず成功し、バッファ長・統計値・端点ビット一致が整合する。
  - 同一入力の複数回実行でフロー場・統計値・出力 RGBA がビット完全一致する。
  - 全異常入力がパニックせず `Err(TimelineError::InvalidSpec(_))` を返す（画素予算超過・乗算オーバーフローはメッセージでバッファ長不一致と区別可能）。
  - 全処理に外部 I/O・新規外部クレート・`std::fs` 等の禁止依存がないこと（`arch-check.py` 合格）。
