# 利用者シナリオ: 複合クリップ再編集と被写体追従・手ブレ補正の境界・数値安全・仕様整合保証（Issue #1073）

## 対象者・利用状況

映像編集担当者が複数クリップをネスト（複合クリップ）へまとめて再編集・展開・トリム・共有複製・独立化・シリアライズ往復を行う場面、および被写体追従モザイク・ピン留め・手ブレ補正（スタビライズ）の解析結果や手動補正キーフレームを適用する場面を対象とする。極端な境界値・非数値・無限大・負のゼロ・ゼロ除算誘発値・循環入れ子・空集合・逆転区間・重複識別子・重複タイムスタンプ・未ソート時刻が混入した場合でも、パニック・非数値出力・無言破綻・意図しない全体加工・既存状態破壊を起こさず、規定どおりの拒否または安全なクランプ・有限出力・往復一致を保証する。

### 対象 4 ファイル（厳密スコープ・他 PR 非重複）

| 分類 | 対象ファイル |
| :--- | :--- |
| 複合クリップ中核ドメイン | `crates/shitateya-core/src/features/timeline/domain/compound.rs` |
| 被写体追従・手ブレ補正ドメイン | `crates/shitateya-core/src/features/timeline/domain/motion_tracking.rs` |
| 利用者シナリオ正本 | `docs/system/scenarios/compound-tracking-qa-1073.md` |
| 境界・数値安全シナリオ検証 | `crates/shitateya-core/tests/compound_tracking_qa_1073_scenarios.rs` |

※ 他の Rust モジュール・`Cargo.toml`・`lib.rs`・TS ファイル・`Cargo.lock` は変更しない。

### ボーイスカウト整理の判断

不要（局所対応のみ）。構造変更・ファイル分割・層移動を伴わず、対象 2 ドメインモジュール内部の入力検証強化・負のゼロ正規化・数値オーバーフロー防止・区間交差厳密化・分解前検証に閉じた修正で安全に解決できる。

### 既存テストとの互換制約（厳守）

1. **既存関連シナリオ全互換**：`compound_clip_477_scenarios`、`linked_compound_478_scenarios`、`compound_cache_engine_qa_811_scenarios`、`compound_fractional_fps_723_scenarios`、`motion_tracking_stab_450_scenarios`、`motion_tracking_qa_643_scenarios`、`motion_depth_engine_qa_802_scenarios`、`track_matte_497_scenarios`、`track_matte_fractional_fps_672_scenarios`、`track_matte_nan_guard_1024_scenarios`、`track_override_487_scenarios` のすべてが退行なく通過すること。
2. **部分的にキャンバス外へはみ出す追従領域の許容**：`TrackingRegionSpec::validate` は負の `x`/`y`（フレーム端から進入・退出する被写体）を引き続き許容し、非有限値および幅・高さ 2px 未満のみを拒否する。
3. **未ソート解析サンプル・手動キーフレームのランタイム整列互換**：`ClipStabilizationSpec::samples` および `MotionTrackManualOverrideSpec::keyframes` は実行時に整列・補正して評価する契約を維持する（`validate` で既知テストが許容する未ソート列を破壊しない）。
4. **公開 API 互換**：`compound.rs` と `motion_tracking.rs` の公開構造体・関数シグネチャ・serde 形式を変更せず、既存 `.sht` プロジェクトとの後方互換を維持する。

### 調査で確認された実不具合・境界穴（`origin/main` 時点）

#### `compound.rs`
1. **`-0.0` の未正規化**：`finite_or`・`clamp_finite_sum`・`clamp_finite_product`・`compose_clip_transform`・`compose_clip_adjustment`・`update_compound_nested_clip` において、Rust IEEE 754 の `(-0.0_f64).clamp(0.0, max)` が `-0.0` をそのまま保持し、`crop_x`・`pan_x`・`opacity`・`volume_db`・`audio_gain_db` 等へ `-0.0` が流出・シリアライズされる。
2. **定義検証の識別子・トラック一意性漏れ**：`CompoundClipDefinition::validate` が `self.id.trim() != expected_id` の比較しかせず前後空白を含む `self.id` を受理し、さらに内部 `tracks` の空 `track.id` や重複 `track.id` を検出しない（後続の `find_clip`・挿入・更新が先頭トラックのみへ黙って当たる）。
3. **極大時刻での `u32` 飽和による区間判定歪み**：`build_flattened_leaf_clip`・`flatten_compound_clips`・`decompose_compound_clip` で `win_end`・`child_end`・`adj_end` が `u32::saturating_add` されており、合計が `u32::MAX` を超えた場合に `clamped_end == child_end` が偽陽性となり、フェードアウトやフレームタイミング引き継ぎの判定が歪む。また `source_in_ms` 進行量の `as u32` キャスト前の上限明示が欠けている。
4. **分解時の事前検証欠落**：`decompose_compound_clip` が親プロキシクリップを削除した後に子クリップを展開し、さらに破損した `CompoundClipDefinition` 内に 2 段目ネスト／自己参照の複合クリップが含まれていても拒否・スキップせず親タイムラインへ戻してしまう。
5. **内部クリップ更新時の 0 フレームリスク**：`update_compound_nested_clip` が `duration_frames = Some(rate.duration_ms_to_frame_count(duration_ms))` としており、`sync_untrimmed_proxy_durations` の `.max(1)` 防御と不整合。
6. **音声トラック統合時の非有限値・`-0.0` 比較不整合**：`flatten_compound_clips` の音声トラック統合判定が `existing.volume_db`・`existing.gain_db`・`existing.pan` に `finite_or` を使わず直接減算している。
7. **明示識別子のネスト内衝突漏れ**：`create_compound_clip`・`resolve_new_compound_id`・`resolve_new_proxy_clip_id` が親タイムライン上の `clip_id_exists` のみ検査し、既存複合クリップ内部の `clip_id_exists_anywhere` を検査していないため、別定義の内部クリップと ID が衝突し得る。

#### `motion_tracking.rs`
1. **`-0.0` の未正規化**：`round_to`・`round_up_to`・`lerp_finite`・`smooth_series_1d`・`compute_detrended_variance_1d`・`sanitize_ordered_motion_samples`・`compute_stabilization_offsets`・`evaluate_stabilization_transform`・`MotionTrackManualOverrideSpec::evaluate_at`・`interpolate_override_keyframes`・`evaluate_tracked_position_with_overrides`・`evaluate_track_pin_offset`・`parabolic_subpixel_min`・`parabolic_subpixel_max`・`sanitize_time_ms` から `-0.0` が流出する。
2. **`round_to` / `round_up_to` の極大有限値崩壊**：`value = 1e305` のように `value * 10^digits` が `±Inf` へ溢れると、`round_to` が `0.0`、`round_up_to` が `1.0` へ潰れてしまう。
3. **`lerp_finite` の補間境界・非有限ガード不足**：`u` の有限性・`[0, 1]` クランプ・`u == 0.0` / `u == 1.0` / `a == b` 短絡・オーバーフロー時の安全フォールバックがない。
4. **`smooth_series_1d` / `compute_detrended_variance_1d` の極大値オーバーフロー**：`smooth_series_1d` は重み和 1.0 でも丸め誤差で `f64::MAX` を超えて `±Inf` になり得る。`compute_detrended_variance_1d` は `values.iter().sum::<f64>()` が `[1e308, 1e308]` 等で `+Inf` に溢れてしまう。
5. **検証範囲の抜け漏れ**：
   - `TrackPointSpec::validate` が `confidence` の `[0.0, 1.0]` 範囲を検査していない。
   - `ClipStabilizationSpec::validate` が `applied_zoom`・`required_zoom` の `>= 1.0` を検査していない（`0.0` や負値を通す）。
   - `ClipMotionTrackSpec::validate` が `manual_overrides` 内の重複 `id` を拒否していない。
6. **`evaluate_tracked_position_with_overrides` の `AbsoluteOffset` 中間オーバーフロー**：`((ov_x - pt.dx) * weight)` の減算が反対符号の極大値（例: `-1e308` と `1e308`）で `+Inf` に溢れ、本来有限値になる補間結果まで丸ごとスキップされる。
7. **`evaluate_stabilization_transform` の回転角クランプ漏れ**：`base.rotation_deg + corr_rot` を `[-3600.0, 3600.0]` にクランプしておらず、結果の `ClipTransform::validate()` が失敗する。
8. **`apply_tracked_mosaic_blur_rgba` の領域幅・高さオーバーフローによる全画面モザイク化**：`region.width = 1e308` × `scale_multiplier = 4.0` で `bw` が `+Inf` になると、`cx - bw * 0.5 = -Inf` → `x0 = 0`、`cx + bw * 0.5 = +Inf` → `x1 = width` となり、対象領域をスキップせず画面全体へモザイク／ぼかしを塗ってしまう。
9. **`parabolic_subpixel_min` / `parabolic_subpixel_max` の `NaN` 透過**：`denom` が `NaN` のとき比較条件がすべて `false` になり `NaN` をそのまま返す。
10. **フレーム番号キャストの安全性**：解析関数 2 種の `frame_index: i as u32` を `u32::try_from(i).unwrap_or(u32::MAX)` へ安全化する。

## 利用者シナリオ

### シナリオ 1: 複合クリップの循環・多段ネスト・識別子重複・破損定義の無破壊拒否
1. 自己参照（`A -> A`）、2 段相互循環（`A -> B -> A`）、多段循環（`A -> B -> C -> A`）、および空白混入 ID の循環はいずれも `detect_compound_cycle` と `validate_compound_clips` で確実に検出・拒否される。
2. 空白・前後スペースを含む `CompoundClipDefinition.id`、空 `track.id`、重複 `track.id` を持つ定義は `CompoundClipDefinition::validate` で拒否される。
3. 既存複合クリップ内部に存在するクリップ ID と同じ明示 `compound_id` やプロキシ `clip_id` による `create_compound_clip`・`duplicate_compound_clip_independent`・`place_compound_clip_reference` は拒否され、呼び出し前のタイムライン状態が一切変化しない。
4. 破損して内部にネスト複合クリップ（自己参照／2 段目）を含む定義を `decompose_compound_clip` しても、エラーを返して親プロキシクリップとメタデータを一切削除しない。
5. 空の `selections`、存在しない子クリップ／トラック参照、0 尺クリップ、`speed = 0 / NaN / ±Inf` を含むクリップも、パニックせず規定どおり拒否または安全値へ補正される。

### シナリオ 2: 複合クリップ展開・分解・更新の極端時刻・非有限値・`-0.0`・往復整合
1. `compose_clip_transform` と `compose_clip_adjustment` に `NaN`・`±Infinity`・`-0.0`・極大値（`±1e308`）を渡しても、すべての出力が有限・範囲内・`to_bits() != (-0.0f64).to_bits()` となり `validate()` を通過する。
2. `source_in_ms` や `start_ms` が `u32::MAX` 付近で `start_ms + duration_ms > u32::MAX` となる区間を `flatten_compound_clips`・`decompose_compound_clip` しても、`u64` 厳密区間交差により真のクリップ末尾とウィンドウ末尾が正しく判定され、不要なフェードアウト／フレームタイミング誤継承やオーバーフロー・パニックが起きない。
3. `head_cut` と `speed` の積が `u32::MAX` を超える極端ケースでも `source_in_ms` が飽和安全に収まり、`speed = 0 / NaN / ±Inf` では既定範囲（`NaN`/`±Inf` は `1.0`、`0.0` は `0.1`）で計算される。
4. 音声トラックの `volume_db`・`gain_db`・`pan` に `NaN`・`±Inf`・`-0.0` が混入した親／ネスト定義を展開しても、出力トラック・クリップの値が有限・規定範囲内・`+0.0` 正規化済みとなり、不要な誤統合が起きない。
5. `update_compound_nested_clip` でフレームタイミング付きクリップを `duration_ms = 1` へ短縮しても `duration_frames >= 1` が保たれ、`-0.0` の `volume_db`/`audio_gain_db` は `+0.0` へ正規化される。
6. 正常な複合クリップの作成 → `.sht` JSON シリアライズ往復 → 展開評価（`expanded_for_evaluation`）→ 分解（`decompose_compound_clip`）で、クリップ配置・音声同期・レイヤー順・`-0.0` 不在・シーン設定参照が完全に一致する。

### シナリオ 3: 手ブレ補正・追従評価・手動補正・ピン留めの数値安全と検証契約
1. `TrackPointSpec::validate` は `confidence < 0.0`、`confidence > 1.0`、`NaN`、`±Inf` を拒否し、境界値 `0.0`・`1.0` を受理する。
2. `ClipStabilizationSpec::validate` は `applied_zoom < 1.0` または `required_zoom < 1.0`（`0.0`・負値・`NaN`・`±Inf`）を拒否し、`1.0` 以上（極端アスペクト比＋回転の `> 10.0` を含む）を受理する。
3. `ClipMotionTrackSpec::validate` は `manual_overrides` 内の重複 `id` を拒否し、逆転区間（`end_ms < start_ms`）・負の `start_ms` / `feather_ms`・区間外キーフレーム・`NaN` / `±Inf` を拒否する。
4. 空サンプル列・1 サンプル・重複タイムスタンプ・未ソート時刻・`[1e308, 1e308]` 等の極大座標を含む `ClipStabilizationSpec` に対し、`compute_stabilization_offsets` と `evaluate_stabilization_transform` がパニックや `NaN`/`±Inf`/`-0.0` を返さず、回転角は常に `[-3600.0, 3600.0]` に収まり `ClipTransform::validate()` を通過する。
5. `evaluate_tracked_position_with_overrides` において、`AbsoluteOffset` に反対符号の極大値（例: `pt.dx = -1e308, ov_x = 1e308`）と途中ウェイト（例: `0.25`）を与えても、中間オーバーフローでスキップせず有限値（`-0.5e308`）へ補間する。重複タイムスタンプ・未ソートキーフレーム・0 尺ポイント上書き区間（`start_ms == end_ms`, `feather_ms > 0`）でもゼロ除算・`NaN`・`-0.0` が発生しない。
6. `evaluate_track_pin_offset` において、`ref_width = 0` / `ref_height = 0`・`-0.0` オフセット・極大座標・`lock_x` / `lock_y` を与えても、常に `[-2.0, 2.0]` 内の有限値・`+0.0` 正規化済み `(dx_norm, dy_norm)` を返す。
7. 正常な `ClipMotionTrackingSpec`（手ブレ補正・追従ポイント・手動上書き・ピン留め）の `.sht` JSON 往復後も全フィールドが等価であり、`-0.0` が混入しない。

### シナリオ 4: 追従モザイク・カメラ動き解析・テンプレート追尾の境界・オーバーフロー防御
1. `apply_tracked_mosaic_blur_rgba` に `region.width = 1e308` や `region.height = 1e308`（`scale_multiplier` 乗算で `bw`/`bh` が `+Inf` へ溢れるケース）を与えても、画面全体を塗りつぶさず無変更で安全にスキップする。
2. ゼロサイズ画像・短すぎる RGBA バッファ・キャンバス完全外の追従領域・極大オフセット・`mosaic_block_px = 0 / 2 / 3` の境界でもパニックせず安全に処理またはスキップする。
3. `estimate_camera_motion_across_rgba_frames` と `track_region_across_rgba_frames` に空列・1 フレーム・幅高さ 0〜15px・短小バッファ・キャンバス外／ゼロサイズ／非有限 `initial_region`・`-0.0` 時刻を与えても、パニック・`NaN`・`±Inf`・`-0.0` を返さず有限な出力を返す。
4. 放物線サブピクセル補間（`parabolic_subpixel_min` / `max`）相当の境界（平坦面・`NaN`・`±Inf`）で常に有限値かつ `[-0.5, 0.5]`・`+0.0` 正規化済みとなる。

## 検証方針

- 低負荷ビルド（`CARGO_BUILD_JOBS=2 nice -n 10`）で以下をすべて実行し、作業ツリーに `Cargo.lock` の不要差分を残さない。
  1. `python3 scripts/arch-check.py`
  2. `cargo fmt --all -- --check`
  3. `cargo clippy --workspace --all-targets -- -D warnings`
  4. 新規 `compound_tracking_qa_1073_scenarios` テスト（実端末 `Terminal.app` で実行し、黒塗り・赤枠・吹き出し付き確認画像を `pr-media-attach` で PR 本文へ添付）
  5. 既存関連テスト一式（`compound_clip_477_scenarios`、`linked_compound_478_scenarios`、`compound_cache_engine_qa_811_scenarios`、`compound_fractional_fps_723_scenarios`、`motion_tracking_stab_450_scenarios`、`motion_tracking_qa_643_scenarios`、`motion_depth_engine_qa_802_scenarios`、`track_matte_497_scenarios`、`track_matte_fractional_fps_672_scenarios`、`track_matte_nan_guard_1024_scenarios`、`track_override_487_scenarios`）
