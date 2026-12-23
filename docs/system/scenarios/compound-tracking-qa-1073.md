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

※ 他の Rust モジュール（`mod.rs`・`rational_time.rs` 等）・`Cargo.toml`・`lib.rs`・TS ファイル・`Cargo.lock` は変更しない。非公開の純粋数値ヘルパー（`parabolic_subpixel_min`/`max`、`round_to`/`round_up_to`、`lerp_finite`、`smooth_series_1d`、`compute_detrended_variance_1d`）は公開 API 互換を崩さないよう `motion_tracking.rs` 内の `#[cfg(test)] mod tests` で直接検証する。

### ボーイスカウト整理の判断

不要（局所対応のみ）。構造変更・ファイル分割・層移動を伴わず、対象 2 ドメインモジュール内部の入力検証強化・負のゼロ正規化・数値オーバーフロー防止・区間交差厳密化・分解前検証に閉じた修正で安全に解決できる。

### 既存テストとの互換制約（厳守）

1. **既存関連シナリオ全互換**：`compound_clip_477_scenarios`、`linked_compound_478_scenarios`、`compound_cache_engine_qa_811_scenarios`、`compound_fractional_fps_723_scenarios`、`motion_tracking_stab_450_scenarios`、`motion_tracking_qa_643_scenarios`、`motion_depth_engine_qa_802_scenarios`、`track_matte_497_scenarios`、`track_matte_fractional_fps_672_scenarios`、`track_matte_nan_guard_1024_scenarios`、`track_override_487_scenarios` のすべてが退行なく通過すること。
2. **部分的にキャンバス外へはみ出す追従領域の許容**：`TrackingRegionSpec::validate` は負の `x`/`y`（フレーム端から進入・退出する被写体）を引き続き許容し、非有限値および幅・高さ 2px 未満のみを拒否する。
3. **未ソート解析サンプル・手動キーフレームのランタイム整列互換**：`ClipStabilizationSpec::samples` および `MotionTrackManualOverrideSpec::keyframes` は実行時に整列・補正して評価する契約を維持する（`validate` で既知テストが許容する未ソート列を破壊しない）。
4. **公開 API・スコープ外契約の互換**：`compound.rs` と `motion_tracking.rs` の公開構造体・関数シグネチャ・serde 形式を変更せず、既存 `.sht` プロジェクトとの後方互換を維持する。また `TimelineClip::effective_speed()`（`mod.rs`、スコープ外）は `effect.intensity.clamp(0.1, 8.0)` を返すため、`build_flattened_leaf_clip` の実契約は `NaN -> 1.0`、`0.0 / -Inf -> 0.1`、`+Inf -> 8.0` とする（`±Inf -> 1.0` 化は `mod.rs` 変更が必要なため本 PR スコープ外）。

### 調査で確認された実不具合・境界穴（`origin/main` 時点）

#### `compound.rs`
1. **`-0.0` の未正規化**：`finite_or`・`clamp_finite_sum`・`clamp_finite_product`・`compose_clip_transform`・`compose_clip_adjustment`・`update_compound_nested_clip`・`decompose_compound_clip`（`is_untrimmed_default_proxy` の直接クローン経路含む）において、`-0.0` が `+0.0` へ正規化されず、`crop_x`・`pan_x`・`opacity`・`volume_db`・`audio_gain_db` 等へ `-0.0` が流出・シリアライズされる。
2. **定義検証の識別子・トラック一意性漏れ**：`CompoundClipDefinition::validate` が `self.id.trim() != expected_id` の比較しかせず前後空白を含む `self.id` を受理し、さらに内部 `tracks` の空 `track.id` や `trim()` 後重複 `track.id`（例: `"v1"` と `"v1 "`）を検出しない。
3. **極大時刻での `u32` 飽和による区間判定歪み**：`build_flattened_leaf_clip`・`flatten_compound_clips`・`decompose_compound_clip` で `win_end`・`child_end`・`adj_end` が `u32::saturating_add` されており、合計が `u32::MAX` を超えた場合に `clamped_end == child_end` が偽陽性となり、フェードアウトやフレームタイミング引き継ぎの判定が歪む。また `source_in_ms` 進行量の `as u32` キャスト前の上限明示がない。
4. **分解時の事前検証欠落**：`decompose_compound_clip` が親プロキシクリップを削除した後に子クリップを展開し、さらに破損した `CompoundClipDefinition`（ネスト複合クリップ、重複 `track.id`、不正サイドテーブル等）を事前検証なしで処理して親プロキシを失う。
5. **映像・音声トラック統合時の非有限親トラック誤吸収**：`flatten_compound_clips` の映像 `can_merge_into_base` が `finite_or(parent_track.volume_db, 0.0)` 等で比較しているため、非有限（`NaN` / `±Inf`）の `volume_db`・`gain_db`・`pan` を持つ破損親トラックが `0.0` 扱いで一致し子クリップを吸収する。音声 `merged_into` も非有限判定なしの直接減算となっており、単純に `finite_or` 比較へ変えると破損親トラックへの同じ誤吸収を招く。両者とも「親／既存トラックの `volume_db`・`gain_db`・`pan` がすべて有限のときのみ統合を許可」とし、非有限ならサニタイズ済みの合成トラックへ分離する。
6. **明示・自動識別子のネスト内衝突漏れ**：`create_compound_clip`・`resolve_new_compound_id`・`resolve_new_proxy_clip_id`・`next_unique_compound_id` が親タイムライン上の `clip_id_exists` のみ検査し、既存複合クリップ内部の `clip_id_exists_anywhere` を検査していないため、別定義の内部クリップと ID が衝突し得る。
7. **（冗長防御メモ）`update_compound_nested_clip` の `duration_frames`**：`RationalFps::duration_ms_to_frame_count`（`rational_time.rs`）は既に `.max(1)` を返すため現状でも 0 フレームにはならないが、`sync_untrimmed_proxy_durations` と揃えた局所防御 `.max(1)` を併記する（主修正は `-0.0` 正規化）。

#### `motion_tracking.rs`
1. **`-0.0` の未正規化**：`round_to`・`round_up_to`・`lerp_finite`・`smooth_series_1d`・`compute_detrended_variance_1d`・`sanitize_ordered_motion_samples`・`compute_stabilization_offsets`・`evaluate_stabilization_transform`・`MotionTrackManualOverrideSpec::evaluate_at`・`interpolate_override_keyframes`・`evaluate_tracked_position_with_overrides`・`evaluate_track_pin_offset`・`parabolic_subpixel_min`・`parabolic_subpixel_max`・`sanitize_time_ms` から `-0.0` が流出する。
2. **`round_to` / `round_up_to` の極大有限値崩壊**：`value = 1e305` のように `value * 10^digits` が `±Inf` へ溢れると、`round_to` が `0.0`、`round_up_to` が `1.0` へ潰れて元の大きさを失う（有限値オーバーフロー時は `normalize_zero(value)` を保持し、非有限時は `0.0` / `1.0` を返す）。
3. **`lerp_finite` の補間境界・非有限ガード不足**：`u` の有限性・`[0, 1]` クランプ・`u == 0.0` / `u == 1.0` / `a == b` 短絡・非有限端点／オーバーフロー時の安全フォールバックがない。
4. **`smooth_series_1d` / `compute_detrended_variance_1d` の極大値オーバーフロー**：`smooth_series_1d` は重み和 1.0 でも丸め誤差で `f64::MAX` を超えて `±Inf` になり得る。`compute_detrended_variance_1d` は `values.iter().sum::<f64>()` が `[1e308, 1e308]` 等で `+Inf` に溢れてしまう。
5. **検証範囲の抜け漏れ**：
   - `TrackPointSpec::validate` が `confidence` の `[0.0, 1.0]` 範囲を検査していない。
   - `ClipStabilizationSpec::validate` が `applied_zoom`・`required_zoom` の `>= 1.0` を検査していない（`0.0` や負値を通す）。
   - `ClipMotionTrackSpec::validate` が `manual_overrides` 内の `trim()` 後重複 `id`（例: `"ov1"` と `"ov1 "`）を拒否していない。
6. **`evaluate_tracked_position_with_overrides` の `AbsoluteOffset` 中間オーバーフロー**：`((ov_x - pt.dx) * weight)` の減算が反対符号の極大値（例: `-1e308` と `1e308`）で `+Inf` に溢れ、本来有限値になる補間結果まで丸ごとスキップされる。
7. **`evaluate_stabilization_transform` の `base` 未サニタイズ・回転角クランプ漏れ**：早期 return 経路とアクティブ経路で `base` の `crop_*`・`opacity`・`zoom`・`pan_*`・`rotation_deg` が未サニタイズ／`-0.0` 未正規化であり、アクティブ経路では `base.rotation_deg + corr_rot` を `[-3600.0, 3600.0]` にクランプしておらず `ClipTransform::validate()` が失敗する。
8. **`apply_tracked_mosaic_blur_rgba` の領域サイズ・4 端加算オーバーフローによる全画面モザイク化**：`region.width * scale_multiplier`（`box_w_ref` / `box_h_ref`）、`bw` / `bh`、または 4 端（`cx - bw * 0.5`, `cx + bw * 0.5`, `cy - bh * 0.5`, `cy + bh * 0.5`）が `±Inf` に溢れると、`x0 = 0, x1 = width` 等となり画面全体へモザイク／ぼかしを塗ってしまう。
9. **`parabolic_subpixel_min` / `parabolic_subpixel_max` の `NaN` 透過**：`left`/`center`/`right` または `denom` が `NaN`/`±Inf` のとき比較条件がすべて `false` になり `NaN` をそのまま返す。
10. **フレーム番号キャストの安全性**：解析関数 2 種の `frame_index: i as u32` を `u32::try_from(i).unwrap_or(u32::MAX)` へ安全化する。

## 利用者シナリオ

### シナリオ 1: 複合クリップの循環・多段ネスト・識別子重複・破損定義の無破壊拒否
1. 自己参照（`A -> A`）、2 段相互循環（`A -> B -> A`）、多段循環（`A -> B -> C -> A`）、および空白混入 ID の循環はいずれも `detect_compound_cycle` と `validate_compound_clips` で確実に検出・拒否される。
2. 空白・前後スペースを含む `CompoundClipDefinition.id`、空／空白のみ `track.id`、`trim()` 後重複 `track.id`（`"v1"` と `"v1 "`）を持つ定義は `CompoundClipDefinition::validate` で拒否される。
3. 既存複合クリップ内部に存在するクリップ ID と同じ明示 `compound_id` やプロキシ `clip_id` による `create_compound_clip`・`duplicate_compound_clip_independent`・`place_compound_clip_reference` は拒否され、呼び出し前のタイムライン状態が一切変化しない。また自動採番（`next_unique_compound_id`）も既存ネスト内 ID を避けて一意 ID を割り当てる。
4. 破損定義（内部ネスト複合クリップ、重複 `track.id`、不正サイドテーブル等）を `decompose_compound_clip` しても、削除前に `def.validate(&compound_id)?` でエラーを返し、親プロキシクリップとメタデータを一切削除しない。
5. 空の `selections`、存在しない子クリップ／トラック参照、0 尺クリップを含む操作は、パニックせず規定どおり拒否され状態を保持する。

### シナリオ 2: 複合クリップ展開・分解・更新の極端時刻・非有限値・`-0.0`・往復整合
1. `compose_clip_transform` と `compose_clip_adjustment` に `NaN`・`±Infinity`・`-0.0`・極大値（`±1e308`）を渡しても、すべての出力が有限・範囲内・`to_bits() != (-0.0f64).to_bits()` となり `validate()` を通過する。
2. `source_in_ms` や `start_ms` が `u32::MAX` 付近で `start_ms + duration_ms > u32::MAX` となる区間を `flatten_compound_clips`・`decompose_compound_clip` しても、`u64` 厳密区間交差により真のクリップ末尾とウィンドウ末尾が正しく判定され、不要なフェードアウト／フレームタイミング誤継承やオーバーフロー・パニックが起きない。
3. `head_cut` と `speed` の積が `u32::MAX` を超える極端ケースでも `source_in_ms` が飽和安全に収まる。また `mod.rs` の `effective_speed()` 契約に従い、`speed = NaN` は `1.0`、`speed = 0.0 / -Inf` は `0.1`、`speed = +Inf` は `8.0` で進行量が算出される。
4. 音声・映像いずれの親トラックにおいても、`volume_db`・`gain_db`・`pan` に `NaN`・`±Inf` が混入している場合はネスト側クリップをその破損親トラックへ誤統合せず、サニタイズ済み（有限・規定範囲内・`+0.0` 正規化済み）の合成トラックへ分離する。正常な有限値同士の親／ネスト一致時のみ統合される。
5. `update_compound_nested_clip` で `-0.0` の `volume_db` / `audio_gain_db` を適用した場合は `+0.0` へ正規化され、フレームタイミング付きクリップを `duration_ms = 1` へ短縮しても `duration_frames >= 1` が保たれる。
6. `decompose_compound_clip` の `is_untrimmed_default_proxy` 経路でも、復元クリップの `transform`・`adjustment`・`volume_db`・`audio_gain_db` に含まれる `-0.0` は `+0.0` へ正規化される。
7. 正常な複合クリップの作成 → `.sht` JSON シリアライズ往復 → 展開評価（`expanded_for_evaluation`）→ 分解（`decompose_compound_clip`）で、クリップ配置・音声同期・レイヤー順・`-0.0` 不在・シーン設定参照が完全に一致する。

### シナリオ 3: 手ブレ補正・追従評価・手動補正・ピン留めの数値安全と検証契約
1. `TrackPointSpec::validate` は `confidence < 0.0`、`confidence > 1.0`、`NaN`、`±Inf` を拒否し、境界値 `0.0`・`1.0` を受理する。
2. `ClipStabilizationSpec::validate` は `applied_zoom < 1.0` または `required_zoom < 1.0`（`0.0`・負値・`NaN`・`±Inf`）を拒否し、`1.0` 以上（極端アスペクト比＋回転の `> 10.0` を含む）を受理する。
3. `ClipMotionTrackSpec::validate` は `manual_overrides` 内の `trim()` 後重複 `id`（`"ov1"` と `"ov1 "`）、逆転区間（`end_ms < start_ms`）、負の `start_ms` / `feather_ms`、区間外キーフレーム、`NaN` / `±Inf` を拒否する。
4. 空サンプル列・1 サンプル・重複タイムスタンプ・未ソート時刻・`[1e308, 1e308]` 等の極大座標を含む `ClipStabilizationSpec` に対し、`compute_stabilization_offsets` と `evaluate_stabilization_transform` がパニックや `NaN`/`±Inf`/`-0.0` を返さない。`evaluate_stabilization_transform` は早期 return 経路・アクティブ経路の両方で `base` の全 `ClipTransform` フィールド（`crop_*`・`opacity`・`zoom`・`pan_*`・`rotation_deg`）をサニタイズ＆`-0.0` 正規化し、回転角は常に `[-3600.0, 3600.0]` に収まり `ClipTransform::validate()` を通過する。
5. `evaluate_tracked_position_with_overrides` において、`AbsoluteOffset` に反対符号の極大値（例: `pt.dx = -1e308, ov_x = 1e308`）と途中ウェイト `weight = 0.25` を与えた場合、中間オーバーフローでスキップせず `pt.dx == -0.5e308`（および `pt.x` / `pt.center_x` が有限の `delta_x = +0.5e308` だけ加算された値）へ更新する。一方 `delta_x` が `±Inf` に溢れる極端ケース（例: `weight = 0.9` や `1.0` で `target_dx - pt.dx` が溢れる場合）は非有限座標を書き込まず安全にスキップし、元の有限値を保持する。重複タイムスタンプ・未ソートキーフレーム・0 尺ポイント上書き区間（`start_ms == end_ms`, `feather_ms > 0`）でもゼロ除算・`NaN`・`-0.0` が発生しない。
6. `evaluate_track_pin_offset` において、`ref_width = 0` / `ref_height = 0`・`-0.0` オフセット・極大座標・`lock_x` / `lock_y` を与えても、常に `[-2.0, 2.0]` 内の有限値・`+0.0` 正規化済み `(dx_norm, dy_norm)` を返す。
7. 正常な `ClipMotionTrackingSpec`（手ブレ補正・追従ポイント・手動上書き・ピン留め）の `.sht` JSON 往復後も全フィールドが等価であり、`-0.0` が混入しない。

### シナリオ 4: 追従モザイク・カメラ動き解析・テンプレート追尾・数値ヘルパーの境界防御
1. `apply_tracked_mosaic_blur_rgba` に `box_w_ref = region.width * scale_multiplier` が溢れるケース（例: `region.width = 1e308, scale_multiplier = 4.0`）、`bw`/`bh` が溢れるケース、および 4 端加算が溢れるケース（例: `cx = -1.5e308, bw = 1e308`）を与えても、画面全体を塗りつぶさず無変更で安全にスキップする。
2. ゼロサイズ画像・短すぎる RGBA バッファ・キャンバス完全外の追従領域・極大オフセット・`mosaic_block_px = 0 / 2 / 3` の境界でもパニックせず安全に処理またはスキップする。
3. `estimate_camera_motion_across_rgba_frames` と `track_region_across_rgba_frames` に空列・1 フレーム・幅高さ 0〜15px・短小バッファ・キャンバス外／ゼロサイズ／非有限 `initial_region`・`-0.0` 時刻を与えても、パニック・`NaN`・`±Inf`・`-0.0` を返さず有限な出力を返す。
4. `motion_tracking.rs` 内の `#[cfg(test)] mod tests` にて非公開数値ヘルパーを直接検証する：
   - `parabolic_subpixel_min` / `max`：平坦面・`NaN`・`±Inf` で常に有限値かつ `[-0.5, 0.5]`・`+0.0` 正規化済み。
   - `round_to` / `round_up_to`：`1e305` 等のスケール溢れ時に `0.0` / `1.0` へ潰さず `normalize_zero(value)` を保持し、`NaN` / `±Inf` 時のみ `0.0` / `1.0` を返す。
   - `lerp_finite`：`u = 0.0` で `a`、`u = 1.0` で `b`、`a == b` で `a`（非有限 `u` 時は有限なら `a` を返し非有限なら `0.0`）、`u` クランプ、反対極大値 `[−1e308, 1e308]` で有限補間、`-0.0` 正規化。
   - `smooth_series_1d`：`[1e308, 1e308, 1e308]` 等で `±Inf` へ溢れず有限値（`1e308`）を保持。
   - `compute_detrended_variance_1d`：`[1e308, 1e308]` で `mean_y` オーバーフローを起こさず `0.0`、`[1e308, -1e308]` では `err^2` 溢れを安全に `0.0` へフォールバック。

## 検証方針

- 低負荷ビルド（`CARGO_BUILD_JOBS=2 nice -n 10`）で以下をすべて実行し、作業ツリーに `Cargo.lock` の不要差分を残さない。
  1. `python3 scripts/arch-check.py`
  2. `cargo fmt --all -- --check`
  3. `cargo clippy --workspace --all-targets -- -D warnings`
  4. `motion_tracking` 内 `#[cfg(test)]` ユニットテスト＋新規 `compound_tracking_qa_1073_scenarios` 結合テスト（実端末 `Terminal.app` で実行し、黒塗り・赤枠・吹き出し付き確認画像を `pr-media-attach` で PR 本文へ添付）
  5. 既存関連テスト一式（`compound_clip_477_scenarios`、`linked_compound_478_scenarios`、`compound_cache_engine_qa_811_scenarios`、`compound_fractional_fps_723_scenarios`、`motion_tracking_stab_450_scenarios`、`motion_tracking_qa_643_scenarios`、`motion_depth_engine_qa_802_scenarios`、`track_matte_497_scenarios`、`track_matte_fractional_fps_672_scenarios`、`track_matte_nan_guard_1024_scenarios`、`track_override_487_scenarios`）
