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

## 公開契約

- `OpticalFlowField { width, height, dx, dy }`：各画素の A→B 方向変位（単位：px）。
- `OpticalFlowConfig`：ピラミッド段数（`0` は自動）、窓半径、反復回数、正則化係数、オクルージョン閾値、ハードカット閾値、平滑化反復回数、最大変位ガード。
- `FrameInterpolationStats`：`width`, `height`, `t`, `scene_cut_detected`, `scene_cut_score`, `mean_motion_px`, `max_motion_px`, `occluded_pixels`, `pyramid_levels`。
- `InterpolatedFrameResult { rgba, stats }`：補間結果 RGBA バッファと統計情報。
- `RetimeFrameSample { output_frame_index, frame_a_idx, frame_b_idx, t }`：フレームレート変換・速度変更計画の各出力サンプル。
- 主要関数：`estimate_optical_flow`, `compute_occlusion_mask`, `detect_scene_cut_score`, `interpolate_frame`, `interpolate_frame_with_flow`, `plan_retime_frames`。

## ボーイスカウト整理の確認

- 結論：**不要**
- 根拠：対象である `crates/shitateya-core/src/features/timeline/domain/` には既存の純粋ドメイン処理が独立モジュール単位で配置されており、オプティカルフローやフレーム補間に関する既存実装・重複テストは 0 件であるため、構造変更なしで安全に追加できる。

## 利用者シナリオ

### シナリオ 1: 水平・斜め移動および大きな移動量（±16px 以上）での動き推定と中間フレーム補間

- **場面**：テクスチャを持つ被写体やパターンが前後フレーム間でサブピクセル微動〜±16px 以上（水平・斜め）移動する。
- **操作**：`estimate_optical_flow` で A→B フローを推定し、`interpolate_frame` で `t = 0.0`, `0.25`, `0.5`, `0.75`, `1.0` を生成する。
- **期待結果**：
  - `t == 0.0` は `frame_a` とビット完全一致、`t == 1.0` は `frame_b` とビット完全一致する。
  - `t = 0.5` の中間フレームは真値フレームに対して、単純クロスフェード（線形ブレンド）および最近傍コマ保持（hold）のいずれよりも MAE / RMSE が有意に低く、PSNR が大幅に高い（最低 +3 dB 以上の改善を目安とし、実測値を出力・アサートする）。
  - 同一輝度で色のみ異なる被写体（等輝度クロマエッジ）もマルチチャネル構造テンソルにより破綻せず追従する。

### シナリオ 2: 背景テクスチャ上を移動する前景オブジェクトのオクルージョン検出と二重残像回避

- **場面**：模様のある静止背景の前を、別の質感を持つ前景オブジェクトが横切る。
- **操作**：`estimate_optical_flow`（A→B / B→A）、`compute_occlusion_mask`、`interpolate_frame` を実行する。
- **期待結果**：
  - 前景が覆う領域・出現する領域で `occluded_pixels > 0` が検出される。
  - `t = 0.5` での補間結果が真値に対してクロスフェード・最近傍保持より大幅に低い MAE / RMSE と高い PSNR を達成し、静止背景や前景輪郭の二重ゴーストを抑えられる。
  - 統計情報 `stats.pyramid_levels >= 1`、`stats.mean_motion_px > 0.0`、`stats.max_motion_px > 0.0`、`stats.scene_cut_detected == false` が整合している。

### シナリオ 3: カメラパン（画面全体の並進移動）と反対方向へすれ違う 2 物体

- **場面**：(a) 豊かなテクスチャ背景全体がパン移動する映像、(b) 2 つの異なるテクスチャ物体が反対方向へすれ違う映像。
- **操作**：各ペアについて `interpolate_frame`（`t = 0.5`）を実行し、クロスフェードおよび最近傍保持と比較する。
- **期待結果**：
  - カメラパンおよび反対方向すれ違いの双方で、真値フレームに対する MAE / RMSE がクロスフェード・最近傍保持より大幅に改善し、PSNR が大きく向上する。

### シナリオ 4: Straight Alpha 安全（透明領域の隠し RGB 滲み防止・摂動不変性）

- **場面**：透過領域を含むフレームで、透明画素（`alpha == 0`）に異なる隠し RGB 値（例：`[255, 0, 0, 0]` と `[0, 255, 0, 0]`）が入っている。
- **操作**：同一の透過シルエット・不透明部に対して隠し RGB のみを差し替えた 2 組のフレームペアで `estimate_optical_flow` および `interpolate_frame` を実行する。
- **期待結果**：
  - 出力の `alpha == 0` 画素はすべて厳密に `[0, 0, 0, 0]` である。
  - 隠し RGB のみを差し替えた 2 組で、推定フロー場・オクルージョン判定・統計値・出力 RGBA がビット完全一致する（透明側の隠し色が境界・穴へ一切滲まない）。

### シナリオ 5: ハードカット（シーン切替）自動保護

- **場面**：平均輝度・色分布が大きく異なる 2 シーンの切り替わりペアを補間しようとする。
- **操作**：`detect_scene_cut_score` と `interpolate_frame`（`t = 0.25`, `0.5`, `0.75`）を実行する。
- **期待結果**：
  - `scene_cut_detected == true` が返り、`scene_cut_score >= config.scene_cut_threshold` である。
  - `t < 0.5` では `frame_a` とビット完全一致、`t >= 0.5` では `frame_b` とビット完全一致し、破綻したモーフィングや二重残像が発生しない。
  - `scene_cut_threshold` の境界直下では通常補間、境界以上ではハードカット保護が作動する（偽陽性なし）。

### シナリオ 6: シーケンス・フレームレート変換・スローモーション計画（`plan_retime_frames`）

- **場面**：2x スローモーション（`speed_factor = 0.5`）、4x スローモーション（`speed_factor = 0.25`）、フレームレート変換（`24fps -> 60fps`）、倍速再生（`speed_factor = 2.0`）、単一フレーム入力（`input_frame_count = 1`）。
- **操作**：`plan_retime_frames` を呼び出す。
- **期待結果**：
  - 出力サンプル数・各 `(frame_a_idx, frame_b_idx, t)` が決定論的に算出され、全要素で `0 <= frame_a_idx <= frame_b_idx < input_frame_count` および `0.0 <= t <= 1.0` を満たす。
  - 24fps→60fps（`speed_factor = 1.0`）では `0.4` 刻みの期待ケイデンスと一致し、2x/4x スローモーションでは出力本数が期待倍率になる。

### シナリオ 7: 決定論性・異常入力拒否・画素予算上限ガード

- **場面**：空寸法（`0×0`）、バッファ長不一致、非有限 `t`（`NaN`/`Inf`）、範囲外 `t`（`-0.01`, `1.01`）、画素予算上限超過（`width * height > 16_777_216`）、乗算オーバーフロー寸法（例：`u32::MAX × 2`）、不正な `OpticalFlowConfig`（負・非有限・範囲外パラメータ）、フロー場と画像の寸法不一致、不正な `plan_retime_frames` 引数（0 フレーム・0/負/非有限 FPS・0/負/非有限速度倍率・出力本数上限超過）。
- **操作**：各異常入力で公開関数を呼び出す。また正常入力で同一入力を複数回実行する。
- **期待結果**：
  - すべての異常入力がパニックせず明確な `Err(TimelineError::InvalidSpec(_))` を返す。
  - 同一入力の複数回実行で、フロー場・統計値・出力 RGBA がビット完全一致する。
  - 全処理に外部 I/O・新規外部クレート・`std::fs` 等の禁止依存がないこと（`arch-check.py` 合格）。
