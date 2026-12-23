# 利用者シナリオ: プレビューキャッシュ管理と 2.5D カメラ演出の全面境界・数値安全・仕様整合 QA（Issue #1114）

本書は Issue #1114 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`crates/shitateya-core/tests/cache_camera_qa_1114_scenarios.rs`）および実装前後の独立レビューの正本とする。

> 既存の検証（`compound-cache-engine-qa-811.md`・`motion-depth-engine-qa-802.md`）で網羅済みの観点は再定義せず、今回の全行精査で新たに特定した実不具合・境界欠陥と既存正常動作の非退行に絞る。

---

## 登場人物と目的

- **長尺編集と 2.5D 奥行き表現を行う映像編集担当者**: スマートレンダーキャッシュ（固定窓 MP4 区画）を用いた確認再生と、共有 2.5D カメラ・奥行き面・被写界深度演出（ピント追従・ボケ量計算）を組み合わせて編集・書き出しを行う担当者。
- **目的**:
  1. 計測データ破損・危険な識別子・不正な MP4 見出し・空白パス・区間境界の切り出し・`Hold` 混在キーフレームによって、偽の合格判定・安全でない配信 URL・映像／画像連番の先頭コマ巻き戻り・補間カーブの歪みが起きないこと。
  2. カメラ設定や奥行き面の極端な数値（`NaN`・`±Inf`・`-0.0`・`f64::MAX` 級オーバーフロー・巨大回転角）・空白の追従対象 ID・一部頂点の投影オーバーフローが混入しても、不正設定の通過・ゼロ除算・方向崩壊・過小クリッピング・ボケ量 `0.0` 崩壊を起こさず、安全に拒否または有限値へ収まること。
  3. 通常の有効範囲におけるキャッシュ計画・選択的無効化・カメラ投影・錯乱円計算・プレビュー拡大倍率などの既存契約を退行させないこと。

---

## シナリオ 1: プレビューキャッシュ計測・識別子・MP4 見出し・素材収集の境界防御

1. **キャッシュヒット率 100% 超と破損計測サンプルの拒否（`CacheMetricsSample::cache_hit_ratio` / `PreviewCachePlanner::evaluate_benchmark_report`）**:
   - `cached_segment_hits > total_segment_count`（例: `hits = 10, total = 5`）のサンプルに対し、`cache_hit_ratio()` は `[0.0, 1.0]` に収まり `1.0` を超えないこと（`200.0%` を返さないこと）。
   - `after.cached_segment_hits > after.total_segment_count` または `before.cached_segment_hits > before.total_segment_count` を含むベンチマーク評価では、`evaluate_benchmark_report()` が `passed == false` かつ `cache_hit_ratio` の `within_budget == false` を返し、全 `verdicts` の数値フィールドが有限であること。
   - 正常値（例: `hits = 4, total = 5`）では従来どおり `cache_hit_ratio() == 0.8` となり、他指標が基準内なら `passed == true` となること。
2. **安全でない識別子での配信 URL 抑制（`PreviewCachePlanner::build_plan` / `is_safe_cache_identifier`）**:
   - `project_id` にディレクトリ脱出や危険文字（`"../evil"`, `"a/b"`, `"proj id"`, `""`, 129 文字 ASCII）を含むシーケンスでは、`resolve_state` が `Ready` を返しても `seg.media_url` が `None` となり、配信可能 URL のない区画を数えないよう **`ready_count == 0`** となること（`seg.state` 自体は `resolve_state` の戻り値を維持）。
   - 安全な `project_id`（例: `"proj_01-abc"`）では、`Ready` セグメントのみ `Some("shitateya-media://localhost/preview-cache/proj_01-abc/<hash>.mp4")` が付与されて `ready_count` に計上され、`Pending`・`Error` では `None` となること。
   - 併せて `sequence.fps == 0` を渡した場合でも `plan.fps == 1` に正規化されゼロ除算しないこと。
3. **MP4 ボックス見出しの全空白 FourCC 拒否（`parse_mp4_box_header` / `is_valid_mp4_header_bytes`）**:
   - 全空白 FourCC（`b"    "`）を含むボックスヘッダを `parse_mp4_box_header()` が `None` で拒否すること。
   - 通常の FourCC（`b"ftyp"`, `b"moov"`, `b"mdat"`, `b"a   "` など空白を一部含む非全空白印字可能 ASCII）や拡張サイズ（`size32 == 1, size64 >= 16` かつ `<= remaining_bytes`）は受理され、`size32 == 1` かつ `size64 < 16`・`size64 > remaining_bytes`・`header.len() < 16`・非 ASCII FourCC は `None` で拒否されること。
4. **視覚素材パス収集の空白除外（防御パリティ・非退行: `collect_visual_source_paths`）**:
   - 画像連番仕様に空文字・空白のみ（`""`, `"   "`）のパスが混在していても、返却一覧に含まれないこと（`ImageSequenceClipSpec::all_referenced_paths()` 側の既存フィルタに加え、呼び出し側でも `collect_segment_dependencies` と同様の空白除外ガードを持たせて防御パリティを維持）。

---

## シナリオ 2: 区間切り出し時の入力開始コマ前進と `Hold` 混在キーフレーム末尾補間

1. **先頭トリム時の `source_in_frame` および画像連番 `source_in_ms` 前進（`slice_sequence_for_preview_segment`）**:
   - `has_frame_timing()` が真（`start_frame`・`duration_frames` を保持）かつ `source_in_frame` を持つ長尺動画クリップが、再生速度（`1.0` および `2.0`）で区間境界を跨ぐとき、先頭トリムされた後半区画（例: `[4000, 6000)`）で `source_in_frame` が元値のまま据え置かれず、`元 source_in_frame + round(先頭カットコマ数 * speed)` へ前進すること（`source_in_ms` も従来どおり前進すること）。
   - 静止画拡張子（例: `frame_0001.png`）を `source_path` に持つ画像連番クリップが先頭トリムされる場合も、`source_in_ms` と `source_in_frame`（`has_frame_timing()` 真時）の双方が再生速度に応じて前進し（`(!is_still_image_path || has_image_sequence) && model3d.is_none()` の統一条件）、切り出し後に連番の先頭コマへ巻き戻らないこと。
   - 画像連番仕様を持たない通常の静止画クリップでは、従来どおり `source_in_ms` と `source_in_frame` を変更しないこと。
   - 極端なコマ番号境界（`start_frame` が `u64::MAX` 付近）および異常な再生速度（`NaN`・`±Inf`・負・極大値）でもパニック・整数ラップアラウンドを起こさず有限かつ安全な範囲へ収まること。
   - 動画トラックと異なり、`speed_ramp` 付きクリップやアクティブ遷移区間は従来どおり先頭トリムしないこと。
2. **`Hold` 混在キーフレームで区間終端を跨ぐ末尾区間の曲線保持（`slice_sequence_for_preview_segment`）**:
   - 長尺クリップに `Hold` キーフレームを含むプロパティを設定し、区間終端を跨ぐ非 `Hold` 区間を持つ 2 ケースを切り出す:
     - ケース A: `[0ms=0 Hold, 2500ms=0 EaseInOut, 4500ms=100 Hold]` を区間 `[2500, 4000)` へ切り出し。
     - ケース B: `[0ms=0 Hold, 2500ms=0 Linear, 4500ms=100 EaseInOut]` を区間 `[2500, 4000)` へ切り出し。
   - 切り出し後のローカル時刻 `0, 50, 500, 1000, 1500` ms の評価値と、元クリップのグローバル時刻 `2500, 2550, 3000, 3500, 4000` ms の評価値が一致すること（端点 `0`・`1500` は誤差 `1e-6` 以内、中間点 `50`・`500`・`1000` は誤差 `1.5` 以内。またローカル `t = 0` の `tail_start` キーフレームの `easing` が `EasingKind::Linear` へ正規化され、末尾 `EaseInOut` の短縮歪み・緩急消失・先頭 100ms 内の曲率ズレがないこと）。
3. **区画分割・キャッシュ解像度・2.5D 選択的無効化の境界非退行**:
   - `partition_preview_segments(0, 2000)` が空配列、`partition_preview_segments(500, 0)` が `250ms` 下限で 2 区画、`partition_preview_segments(u32::MAX, u32::MAX)` が 1 区画 `(0, 0, u32::MAX)` を返すこと。
   - `resolve_preview_cache_dimensions` が `(0, 0)`・`(u32::MAX, u32::MAX)`・`(959, 959)`・`(1920, 1080)` のいずれでも `64px` 以上かつ偶数の寸法を返すこと。
   - `depth_camera` 有効時に `eval_time_offset_ms` のみが変化してもハッシュは不変である一方、`camera_fov_y_deg` 変更および対象区画と重なる `clip_depth_planes` 変更では対象区画が無効化され、重ならない区画は再利用されること。

---

## シナリオ 3: 2.5D カメラ設定検証・極値基底耐性・キーフレーム補間安全化

1. **検証でのオーバーフロー距離・非有限ラジアン・空白追従 ID 拒否（`DepthCameraSpec::validate` / `DepthCameraKeyframe::validate`）**:
   - 位置と注視点の差分が非有限になる組（`[f64::MAX, 0.0, 0.0]` と `[-f64::MAX, 0.0, 0.0]`）および距離二乗が `+Inf` に溢れる組（`[1e200, 0.0, 0.0]` と `[0.0, 0.0, 0.0]`）を `Err` で拒否すること（カメラ仕様・キーフレーム双方）。
   - `camera_roll_deg` / `roll_deg` に精度が完全喪失する許容上限超（`[-MAX_CAMERA_ROLL_DEG, MAX_CAMERA_ROLL_DEG]`、例: `MAX_CAMERA_ROLL_DEG = 36_000.0` で 100 回転相当）の極大値（例: `36_001.0`, `1e308`, `-1e308`）を指定した場合に `Err` で拒否する一方、通常の多回転ロール（例: `720.0`, `-1080.0`, `±10_000.0`, `±36_000.0`）は `Ok(())` のまま受理すること。
   - `dof_focus_target_clip_id` および `focus_keyframe.focus_target_clip_id` が `Some("")` または `Some("   ")` の場合に `Err` で拒否し、`None` および `Some("clip_main")` は `Ok(())` であること。
   - 各種最小・最大境界値（`MIN_*`・`MAX_*`）が `Ok(())`、範囲外・`NaN`・`±Inf` が `Err` である既存制約を維持すること。
2. **ベクトル長・正規化・巨大対称座標の方向保持（`DepthCameraBasis::from_pose`）**:
   - 検証を通らない極大対称座標（`position = [f64::MAX, 0.0, 0.0], target = [-f64::MAX, 0.0, 0.0]`）や巨大座標（`position = [1e200, 0.0, 0.0], target = [0.0, 0.0, 0.0]`）を渡しても、`forward` が `[-1.0, 0.0, 0.0]`（誤差 `1e-6` 以内）を保持し、基底が正規直交かつ全成分有限であること（既定の `[0.0, 0.0, -1.0]` へ誤崩壊しないこと）。
3. **補間前サニタイズ・オーバーフロー時有限維持・前後空白 ID 追従・非有限時刻（`evaluate_camera_pose_at_ms` / `evaluate_at_ms` / `slice_for_window`）**:
   - 未検証の片側キーフレームに範囲外 `fov_y_deg = 999.0` または `NaN`、他方に既定値 `45.0` 以外の有効値 **`65.0`** を置いたとき、中点 `t=500` の結果がサニタイズ済み端点同士の補間値（`999.0 -> 175.0` と `65.0` で `120.0`、`NaN -> 45.0` と `65.0` で **`55.0`**）になること（修正前は `NaN` 側が `lerp` を汚染して `45.0` へ崩壊する）。
   - 非退行・飽和確認: `CubicBezier` オーバーシュート（例: `y1 = 3.0`）と極大有限端点（`position = [1e308, 0.0, 0.0]` / `[-1e308, 0.0, 0.0]`、`roll_deg = 1e308` / `-1e308`）の組み合わせでも、補間結果が全成分有限であること（`lerp_finite` での非有限時は有限端点へフォールバックし、極端な `±1e308` の座標を無関係な既定 `[0, 0, 5]` へ飛ばさないこと）。
   - `dof_focus_target_clip_id` または `focus_keyframe.focus_target_clip_id` に前後空白（例: `" clip_subj "`）がある場合でも、`plane_depths_by_clip` の `"clip_subj"` の奥行きへ追従できること。
   - `time_ms` に `NaN`・`-Inf`・`-0.0` を渡した場合は先頭側（`0.0`）、`+Inf` を渡した場合は末尾キーフレームを全成分有限で返すこと。
   - `slice_for_window(u32::MAX, u32::MAX)` を連続呼び出ししても `eval_time_offset_ms` が `u32::MAX` で飽和しパニックしないこと。

---

## シナリオ 4: 2.5D 奥行き面の回転クランプ・`sin_cos` 隔離・投影範囲漏れ防止・錯乱円オーバーフロー防止

1. **奥行き面回転角クランプと軸別 `sin_cos` 隔離（`DepthPlaneGeometry::from_spec`）**:
   - 未検証の範囲外回転角（例: `rotation_x_deg = 120.0`, `rotation_y_deg = -120.0`, `rotation_z_deg = 720.0`）を渡した結果は、境界値（`89.0`, `-89.0`, `360.0`）でクランプした仕様から生成した幾何と一致すること。
   - 防御パリティ・非退行: 回転角 1 軸のみ非有限値（例: `rotation_x_deg = f64::NAN, rotation_y_deg = 30.0, rotation_z_deg = 0.0`）の場合でも、有効な Y 軸回転 `30.0°` の法線・基底軸が保持され、全軸単位行列へ丸ごとリセットされないこと（`from_spec` での事前 `0.0` 化に加え、内部 `rotate_basis_euler_deg` でも各軸の `(sin, cos)` を個別に有限化する）。
   - 有効範囲内（`±89.0°`, `±360.0°`）の通常回転結果が変わらないこと。
2. **一部前方頂点の投影オーバーフロー時の全画面フォールバック（`DepthPlaneGeometry::projected_screen_bounds`）**:
   - 4 頂点すべてがカメラ前方（`z_cam > DEPTH_CAMERA_NEAR`）にあるものの、少なくとも 1 頂点が極端座標等で `project_world_point` から `None` を返す状態では、投影できた一部頂点だけの過小矩形を返さず全画面 `(0, 0, width, height)` を返すこと。
   - 一方で、4 頂点すべてが投影不能（例: 破損した `basis.tan_half_fov_y = 0.0`）な場合や `width == 0` / `height == 0` の場合は `None` を返すこと。
   - 全 4 頂点が正常に投影可能な場合は従来どおり余白付き最小矩形を返し、完全に画面外の場合は `None` を返すこと。
3. **錯乱円分母 `+Inf` オーバーフロー防止と有限上限保証（`compute_depth_coc_px`）**:
   - `focus_range = 1.7e308`, `linear_depth = 1.79e308`, `focus_distance = 0.0`, `blur_radius = 12.0` のように `excess` は有限だが `scale + 0.35 * excess` が `+Inf` に溢れる入力で、ボケ量 `0.0` へ崩壊せず、正規化式 `1.0 / (scale / excess + 0.35) * blur_radius` に一致する有限かつ正の錯乱円半径（約 `5.56` px、`[0.0, blur_radius]`）を返すこと。
   - `blur_radius = f64::MAX` 等の極大値でも出力が常に有限かつ `[0.0, blur_radius]` に収まること。
   - 合焦帯内（`0.0`）・負の `linear_depth`（`0.0`）・`NaN`/`±Inf`（`0.0`）・プレビュー拡大倍率（`blur_radius = 48.0`）の既存契約が維持されること。
