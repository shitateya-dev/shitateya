# 利用者シナリオ: 被写体追尾・手ぶれ補正・動き推定・奥行きカメラの異常入力防御と計算正確性（Issue #802）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**:
  - `crates/shitateya-core/src/features/timeline/domain/motion_tracking.rs`
  - `crates/shitateya-core/src/features/timeline/domain/depth_camera.rs`
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 対象 2 ファイルはいずれも外部 I/O・アダプタ・他 feature への依存を持たない純粋ドメイン計算モジュールであり、クリーンアーキテクチャ境界を満たしている。
  - 検出した不具合はすべて各ファイル内の非有限値ガード、未整列データ処理、回転角度・シフト符号の境界計算、特定色テクスチャ判定、錯乱円／透視投影／平面交差の安全性といった局所計算に閉じており、ファイル分割・層移動・公開契約変更を伴わない。
  - オープン中の他 PR（`audio_dsp`, `color_pipeline`, `advanced_color`, `karaoke`, `subtitles`, `asset_library`, `src/*`, `src-tauri/*`）と一切重複しない。
  - 既存の回帰テスト群（`motion_tracking_qa_643_scenarios.rs`, `motion_tracking_stab_450_scenarios.rs`, `track_override_487_scenarios.rs`, `depth_camera_496_scenarios.rs`）はそのまま保持し、本 Issue では重複を避けつつ Issue #802 で新たに判明した不具合・境界条件・定量検証を `crates/shitateya-core/tests/motion_depth_engine_qa_802_scenarios.rs` にまとめる。

## 登場人物と目的

- **利用者**: 動画クリップに対して被写体追尾・モザイク追従・オーバーレイピン留め・手ぶれ補正・2.5D 奥行きカメラ・被写界深度ぼかしを適用して仕上げる映像制作者。
- **目的**: 未整列な記録データ、欠落・非有限値（`NaN` / `±Inf`）を含む設定や映像サンプル、特定色チャンネルのみの映像、極端な回転角・画角・オーバーシュート緩急、カメラ位置と重なる奥行き面といった境界条件でも、強制終了や異常値の伝播・黒縁・過度な拡大・誤った静止判定を起こさず、通常の編集・プレビュー・書き出しで期待どおりの追尾精度・手ぶれ低減・視差・ボケを得られること。

## 共通前提と検証原則

- **非破壊・後方互換**: 正常な追尾・手動補正・ピン留め・手ぶれ補正・奥行きカメラ・被写界深度の既存テストおよび `src/generated/bindings.ts` を完全に維持する。`CameraLock` 時に `strength = 0.0` でも `lock_blend = strength_ratio.max(0.95)` とする既存仕様は維持し、本 Issue では変更しない。
- **非空虚・実値検証**:
  - すべての出力数値（座標、オフセット、回転角、分散、ズーム倍率、投影座標、UV、奥行き、錯乱円半径）が `is_finite()` であることを直接検査する。
  - 異常値の拒否／一意なフォールバックだけでなく、有効な合成映像・合成手ぶれ軌跡・合成奥行き平面に対して**定量的な正確性**（実変位回収精度、件数一致、手ぶれ分散／RMS 低減率と補正符号一致、回転時の無黒縁ズーム十分性、領域内外のモザイク差分、視差と投影サイズの単調性、合焦面でのゼロボケと上限付き単調ボケ）を検証する。
- **高速・外部通信なし**: すべてのフレーム・サンプル・カメラ設定をメモリ上で決定的に生成し、新設テストスイート単体で数秒〜15 秒未満で完了する構成にする。

---

## シナリオ 1: 手動補正・追尾点・ピン留めの異常境界・未整列データ防御と追従維持（クローズ条件 1）

1. **手動補正（`MotionTrackManualOverrideSpec::evaluate_at`）**:
   - `start_ms` / `end_ms` が `NaN`・`±Inf`・負数・`start_ms > end_ms` の場合（特に既定の `feather_ms = 0.0` で範囲チェックをすり抜ける既存不具合）は必ず `None` を返すこと。
   - `feather_ms` が `NaN`・`±Inf`・負数の場合（`NaN.min(half_span)` で暗黙フェザーが作られる既存不具合）も必ず `None` を返すこと。
   - `keyframes` に非有限 `time_ms` や非有限 `offset_x` / `offset_y` のキーが混在する場合: **非有限のキーはスキップ**し、残りの有効キーから有限な補間結果を返すこと。有効キーが 0 件なら `None` を返すこと。
   - 有効な隣接キーが極大有限値（例: `-f64::MAX` と `+f64::MAX` で差分 `b - a` が `Inf` へ溢れる組）の場合: オーバーフローしない線形補間 `a * (1.0 - u) + b * u` により有限な中間値を返すこと（万一出力が非有限になれば `None` を返すこと）。
2. **未整列・重複・非有限を含む追尾点列（`evaluate_tracked_position_with_overrides`）**:
   - `points` が時刻順で並んでいない（例: `[1000ms, 0ms, 500ms]`）場合でも、時刻 `250ms`・`500ms`・`750ms` で正しい時系列区間の補間値を返すこと。
   - 重複 `time_ms` の点が存在する場合、`frame_index` 昇順（同一なら元配列順）で決定的に扱われること。
   - `points` に非有限値（`NaN`/`Inf`）を含むサンプルが混在していても、非有限サンプルを除外して残りの有効サンプルから有限な補間結果を得られること。すべて非有限または空の場合は `None` を返すこと。
   - `AbsoluteOffset` / `RelativeOffset` の手動補正適用後（複数補正・フェザーあり・未整列キー含む）も、出力の全数値フィールドが有限であること（極大有限値によるオーバーフロー時は非有限値を漏らさず、当該補正を適用せず安全にスキップまたは `None` を返すこと）。
   - 手動補正区間外では原軌跡と一致し、区間内では `RelativeOffset` 加算・`AbsoluteOffset` 置換が正確に反映されること。
3. **ピン留め（`evaluate_track_pin_offset`）**:
   - `pin.offset_x` / `pin.offset_y` に `NaN` または `±Inf` が混入した場合: その無効なオフセット成分を厳密に **`0.0`** として扱い（`±2.0` への誤クランプや `NaN` 漏出を禁止）、有効な追尾変位のみを反映した有限値を返すこと。
   - `source_track.ref_width == 0` / `ref_height == 0`、空 `points`、負の `timeline_time_ms`、`timeline_time_ms > duration`、`timeline_time_ms = NaN/±Inf` でもパニックせず有限値を返すこと。
   - 正常な `source_track` に対して `lock_x` / `lock_y` と有限の `offset_x` / `offset_y` および手動補正が正確に反映されること。

---

## シナリオ 2: 手ぶれ補正・自動拡大クロップの異常値隔離、未整列対応、大角度黒縁ゼロ、定量低減（クローズ条件 1）

1. **自動拡大クロップ倍率（`compute_required_auto_crop_zoom`）**:
   - 負のシフト量（例: `max_shift_x = -20.0, max_shift_y = -15.0`）でも正のシフト量（`+20.0, +15.0`）と同一の安全余白（1px パディング）を含めた倍率を返すこと。
   - `90°` を超える回転角（第 2・3・4 象限: **`135°`・`225°`・`315°`**）および **非正方形フレーム（例: `1920x1080` での `45°`・`90°`・`135°`・`225°`・`315°`）** において、矩形回転後の外接が元フレーム内に収まる倍率（4 桁切り上げで真の必要倍率 `>= max(|cos| + (h/w)|sin|, |cos| + (w/h)|sin|)` 以上）を返すこと（符号付き `cos`/`sin` により `1.0` に潰れて四隅に黒三角が残る既存不具合の修正）。
   - `max_shift_x` / `max_shift_y` / `max_rotation_deg` に `NaN`・`±Inf` を渡した場合: 非有限の成分を厳密に **`0.0`** として扱い、全成分非有限なら厳密に **`1.0`** を返すこと（`0.42 * safe_w` への誤クランプ `6.25` を禁止）。
2. **手ぶれ補正計算（`compute_stabilization_offsets`）**:
   - `strength` が `NaN` / `±Inf` の場合: 安全側（無効）として **`0.0`** にフォールバックし、補正量ゼロ・`applied_zoom = 1.0` とすること（非 `CameraLock` 時）。
   - `max_zoom` が `NaN` / `±Inf` の場合: 安全側として **`1.0`** にフォールバックし、`applied_zoom == 1.0` となること（`required_zoom` が無制限に採用されないこと）。
   - サンプル座標 `x`/`y`/`rotation_deg` や `time_ms` に `NaN`/`±Inf` が混入しても、全フレームの `offsets`・`raw_variance`・`stabilized_variance`・`variance_reduction_percent`・`required_zoom`・`applied_zoom` がすべて有限であること。
   - `CameraLock` モードで途中サンプルに `NaN` が 1 件混入しても、全フレームが `NaN` に汚染されないこと。
   - 極大有限座標（`1e308`）でも `raw_variance` / `stabilized_variance` / `max_correction_*` が `Inf`/`NaN` を漏らさないこと。
   - 未整列・重複時刻の `samples` を渡しても、時系列順に整列したうえで平滑化・補間が行われ、整列済み入力と同じ結果を返すこと。
   - `spec.samples` が空・1 件のみ・`strength = 0.0`・`bypassed = true` でもパニックせず有限値を返すこと。
   - **定量低減・符号・翻訳モード検証**:
     - 合成された高周波手ぶれ軌跡（直線パン＋振動＋回転）に対し、`Gaussian` および `MovingAverage` の両カーネルで `stabilized_variance` / ジッター RMS が明確に低減（50% 以上低減）し、**全フレームで `(raw_x + correction_x - smooth_x).abs() < 1e-9` かつ `(raw_y + correction_y - smooth_y).abs() < 1e-9` の符号一致**を満たし、`required_zoom >= applied_zoom >= 1.0` であること。
     - `StabilizationMode::Translation` では全フレームで `correction_rotation_deg == 0.0` であり、回転由来のズーム加算が行われないこと。
3. **補正変換評価（`evaluate_stabilization_transform`）**:
   - `base` の `zoom` / `pan_x` / `pan_y` / `rotation_deg` に `NaN`/`±Inf` が混入しても、非有限値を出力へ漏らさないこと（非有限の `base` 成分は安全な既定値 `zoom = 1.0, pan_x/y = 0.0, rotation_deg = 0.0` で扱う）。
   - 未整列 `samples` でも正しい時刻の補正変換が選ばれること。
   - `auto_crop = true` かつ `max_zoom < required_zoom` でズーム倍率に上限がかかる場合、シフト量（`pan_x` / `pan_y`）が黒縁の出ない安全範囲内へクランプされること。
   - `local_time_ms` が負・末尾超過・`NaN`・`±Inf` でもパニックせず有限な変換値を返すこと。

---

## シナリオ 3: 追従モザイク・映像動き推定・領域追尾の実フレーム検証と境界防御（クローズ条件 1）

1. **追従モザイク（`apply_tracked_mosaic_blur_rgba`）**:
   - `width == 0` / `height == 0`、短すぎるバッファ、`width * height * 4` 溢れ相当の寸法、`region.width <= 0.0` / `region.height <= 0.0`、`NaN`/`±Inf` の各種パラメータで、バッファを一切書き換えずにパニックせず戻ること。
   - 正常系（ブロックモザイク分岐 `mosaic_block_px >= 3` およびボックスブラー分岐 `mosaic_block_px <= 2` の**両方**）で、追尾ボックス内の画素が確実に変化し、ボックス外の画素はビット単位で無変更であること。
   - `points` が未整列・先頭配列要素が非有限であっても、`lock_x` / `lock_y` は時系列先頭の**有効な**追尾点基準で固定され、モザイク領域が対象へ正しく追従すること。
2. **カメラ動き推定（`estimate_camera_motion_across_rgba_frames`）**:
   - 一様単色フレーム（分散ゼロ）ではパニック・`NaN`・誤ドリフトなく `(0.0, 0.0)` の移動量を返すこと。
   - **赤のみ／青のみ高コントラスト（緑チャンネル一定）のテクスチャ映像**（ピラミッド経路を通る `w >= 120 && h >= 80`）を **X・Y 両軸**へ平行移動させた場合、緑チャンネルのみを見る既存不具合で `(0.0, 0.0)` に誤判定されず、実移動量を誤差 `<= 1.5 px` 以内で回収できること。
   - `frame.time_ms` に `NaN`/`±Inf`/負数が混入しても、出力サンプルの `time_ms` と座標はすべて有限・非負であること。
   - `width == 0` / `height == 0` / 小サイズ（`< 16`）/ 解像度違いの途中フレームでもパニックせず有限値を返すこと（途中フレームの短バッファ防御は既存 `motion_tracking_qa_643_scenarios.rs` と重複させない）。
3. **領域追尾（`track_region_across_rgba_frames`）**:
   - 高コントラストな移動ターゲットを合成フレーム列で追跡したとき（粗密探索 `coarse_step = 2` を通る `search_radius > 12` で確認）、**`points.len() == frames.len()`** であり、全フレームで実変位を誤差 `<= 1.5 px` 以内で回収し、`lost == false` かつ高信頼度（`confidence >= 0.8`）を保つこと。
   - 完全にフレーム外の ROI（`f64` 領域で `x >= w` / `x + width <= 0.0` / `y >= h` / `y + height <= 0.0`、および `x = 1e20` のような巨大座標で飽和キャストをすり抜ける値）は端へ無言クランプして誤追尾せず空結果を返すこと。
   - 部分的に重なる ROI（例: `x = -10.0, y = 16.0, width = 30.0, height = 24.0`）は正常にクランプして追跡を継続できること。
   - 一様単色フレーム、`frame.time_ms = NaN` / `±Inf` / 負数、極小フレーム（`< 4`）でもパニックや `NaN`/`Inf` 漏れを起こさないこと。

---

## シナリオ 4: 2.5D 奥行きカメラ・平面投影・視差単調性・被写界深度ボケの安全性と正確性（クローズ条件 2）

1. **カメラ姿勢・被写界深度評価（`DepthCameraSpec::evaluate_camera_pose_at_ms` / `evaluate_at_ms`）**:
   - キーフレームが空・単一・区間外（先頭前／末尾後）のいずれの場合も、`camera_position` / `camera_target` / `camera_fov_y_deg` / `camera_roll_deg` に `NaN`/`±Inf` や範囲外画角（`<= 0°`, `>= 180°`）が入っていればサニタイズされ、評価結果はすべて有限かつ `fov_y_deg ∈ [MIN_FOV_Y_DEG, MAX_FOV_Y_DEG]` に収まること。
   - `CubicBezier` の有効なオーバーシュート（例: `y1 = -2.0, y2 = 3.0`）で `fov_y_deg` を補間しても、`[MIN_FOV_Y_DEG, MAX_FOV_Y_DEG]` の範囲外へ逸脱しないこと。また **`camera_keyframes` と `focus_keyframes` の両方**で `CubicBezier` 制御点に `NaN` が混入しても全評価値が有限であること。
   - `dof_focus_distance` / `dof_focus_range` / `dof_blur_radius` やフォーカスキーフレームに `NaN`/`±Inf` が混入しても、`NaN.clamp(...)` によるリークを起こさずすべて有限かつ有効範囲内に収まること。
   - `FollowClip` および `focus_target_clip_id` において、`plane_depths_by_clip` に `NaN`/`±Inf` や **カメラ後方（`<= DEPTH_CAMERA_NEAR`）** が入った場合は `0.1` へ誤クランプせず無効扱いとし、フォールバック距離（`dof_focus_distance` / `kf.focus_distance`）を用いること。
   - 未整列・重複時刻のカメラキー／フォーカスキーでも、時系列順・`Hold` 保持・区間外クランプ・単一キーが正しく評価されること。
2. **カメラ基底・透視投影・レイ生成（`DepthCameraBasis`）**:
   - `from_pose` に `NaN`/`±Inf` の位置・注視点・画角・ロール、`position == target`、`0°` / `180°` / `200°` の画角、`width == 0` / `height == 0`、極端なロール角（`±10_000°`）を渡しても、基底ベクトルはすべて有限かつ正規直交（長さ `1.0 ± 1e-6`、内積 `< 1e-6`）であり、`fov_y_deg = NaN` で `tan_half_fov_y` が `1e-5` へ崩壊せず既定画角（`45°`）相当になること。
   - `project_world_point` にカメラ後方（`z >= cam_z`）、カメラ直上（`z == cam_z`）、`z_cam = +Inf`、極大有限座標（`1e308` で `Inf / Inf` を生む入力）、および `NaN`/`±Inf` 座標を渡すと `Some((NaN, ...))` ではなく必ず `None` を返すこと。
   - `pixel_ray_world` に `NaN`/`±Inf` の画素座標を渡しても、返却 `[f64; 3]` の全成分が有限であること。
3. **奥行き平面幾何・レイ交差・投影範囲（`DepthPlaneGeometry`）**:
   - `from_spec` に `NaN`/`±Inf`・極大有限（`1e308`）の `depth_z`/`offset_x`/`offset_y`/`scale`/`rotation_*_deg`、およびカメラ位置と一致・背後の `depth_z`（`>= 5.0`）を渡しても、全フィールドが有限かつ `axis_u`/`axis_v`/`normal` が単位直交基底であり、`half_width`/`half_height > 0` であること。
   - `intersect_ray` に `NaN`/`±Inf` の `cam_pos` や `ray_world`、ゼロサイズの平面、平行レイを渡すと必ず `None` を返すこと。
   - `projected_screen_bounds` に `width == 0` / `height == 0`（背面頂点混在時を含む）、および一部頂点のみ `NaN` となる幾何条件を渡してもパニックせず `None` を返すこと。
   - **視差と投影サイズの単調性検証**: 同じワールドサイズの平面を前景・中景・背景（例: `z = +2.0, 0.0, -3.0`）に置き `auto_scale_for_depth = false` で投影したとき、(a) カメラに近い面ほど画面上の見かけ幅が大きいこと、(b) カメラを `+X` 方向へ横移動したとき全層が `-X` へ動き、手前ほど画面上の移動量 `|dx|` が大きいこと。
   - **注記**: レンダリング時の奥行きソートは `adapters/depth_camera_renderer.rs` 側で `total_cmp` 実装済みのため、`depth_camera.rs` を対象とした本シナリオで空虚な標準ライブラリ単体ソート検証は行わない。
4. **被写界深度錯乱円（`compute_depth_coc_px`）**:
   - 合焦距離付近（`|linear_depth - focus_distance| <= focus_range * 0.5`）では厳密に `0.0` を返すこと。
   - 合焦帯から離れるにつれて単調非減少となり、常に有限かつ `[0.0, blur_radius]` に厳密に収まること。
   - `linear_depth`・`focus_distance`・`focus_range`・`blur_radius` のいずれかに `NaN`/`±Inf`、負の `linear_depth`（カメラ後方）、または差が `Inf` へ溢れる極大有限値（例: `1.7e308` と `-1.7e308`）を渡しても、`NaN`/`Inf` を返さず `0.0` または有限上限内に収まること。
   - プレビュー拡大倍率適用時（`blur_radius = 48.0` など `MAX_BLUR_RADIUS = 24.0` 超）は既存の拡大ボケ上限を不当に切り詰めないこと。
