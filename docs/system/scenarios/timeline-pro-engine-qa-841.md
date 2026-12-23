# 利用者シナリオ: 高度編集・場面切替・描き進み線・自動編集取消の異常入力防御と整合保証（Issue #841）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**:
  - `crates/shitateya-core/src/features/timeline/domain/pro_edits.rs`
  - `crates/shitateya-core/src/features/timeline/domain/transitions.rs`
  - `crates/shitateya-core/src/features/timeline/domain/trim_path.rs`
  - `crates/shitateya-core/src/features/timeline/domain/idempotent_tx.rs`
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 対象 4 ファイルはいずれも外部 I/O・アダプタ・Tauri・FFmpeg へ依存しない純粋ドメイン計算モジュールであり、クリーンアーキテクチャ境界を満たしている。
  - 検出した不具合はすべて各モジュール内部の非有限値ガード、UTF-8 境界安全性、未検証重なり区間の単調正規化、破線間隔下限、付帯音声の指紋反映、依頼識別子の空白正規化、強制取り消し時のトラック復元といった局所不変条件に閉じており、ファイル分割・層移動・公開契約変更を伴わない。
  - オープン中の他 PR と対象ファイルの重複はない。
  - 既存の回帰テスト群（`timeline_pro_ceiling_scenarios.rs`, `speed_ramp_parity_scenarios.rs`, `trim_paths_485_scenarios.rs`, `trim_path_fractional_fps_737_scenarios.rs`, `idempotent_auto_edit_481_scenarios.rs`, `idempotent_tx_side_table_hash_749_scenarios.rs`）はそのまま保持し、重複を避けつつ Issue #841 で新たに確認した不具合・境界条件を `crates/shitateya-core/tests/timeline_pro_engine_qa_841_scenarios.rs` に集約する。

## 登場人物と目的

- **利用者**: 動画クリップに速度変化・調整区間・音声の前後出し（J/L カット）、場面切替演出、描き進む線と先端の印、および自動編集の再実行・一括取り消しを組み合わせて仕上げる映像制作者。
- **目的**: 非有限値（`NaN` / `±Inf`）・範囲外の値・重なり合う区間・日本語などの多バイト文字を含む不正色文字列・極小破線間隔・付帯音声の手直し・空白差のある再送依頼といった境界条件でも、強制終了や表示破綻、人の手直し上書き、別トラック取り残しを起こさず、安全かつ予測どおりに編集・プレビュー・書き出し・取り消しを行えること。

## 共通前提と検証原則

- **非破壊・後方互換**: 正常な高度編集・場面切替・描き進み線・自動編集の既存テスト、および `src/generated/bindings.ts` を完全に維持する。付帯音声の前後出し設定（`audio_split_edits`）を持たないクリップの状態指紋は既存形式とビット単位で一致させる。
- **非空虚・実値検証**:
  - すべての数値出力が `is_finite()` であることを直接検査し、異常値の拒否／安全な既定値へのフォールバックを確認する。
  - 正常入力に対して単調性・境界値・配置復元・無関係クリップ非干渉を定量的に検証する。
- **高速・外部通信なし**: すべてメモリ上で決定的に実行し、新設テストスイート単体で 15 秒未満で完了する構成にする。

---

## シナリオ 1: 高度編集（速度変化・調整区間・音声前後出し）の異常入力防御と単調正規化（クローズ条件 1）

1. **周辺減光角度算出（`vignette_angle_for_intensity`）**:
   - `f64::NAN` / `±f64::INFINITY` を渡した場合、`NaN` を漏らさず安全な無減光値（`0.0`）を返すこと。
   - 正常範囲（`0.0`, `0.5`, `1.0`）は有限かつ単調非減少であること。
2. **音声の前後出し（`AudioSplitEdit::resolve_audio_window`）**:
   - リンク先クリップに `intensity = f64::NAN` 等の非有限速度エフェクトが付いていても、`source_in_ms` や時間窓が破綻せず `1.0x` 相当の安全計算となること。
   - 正常な J/L カット・分離音声配置の結果は変わらないこと。
3. **速度変化の節目点生成（`SpeedRampSpec::from_keyframes`）**:
   - `NaN`・`±Inf`・`0.0`・負数・`MAX_SPEED_MULTIPLIER` 超の速度を持つ節目点を含む場合、黙って `[0.1, 8.0]` へクランプせず `Err(TimelineError::InvalidSpec)` で明示的に拒否すること。
   - 特に極小間隔（例: `0ms -> 1ms`）でも不正速度の節目点が見落とされずに拒否されること。
4. **速度区間の正規化と時間写像（`SpeedRampSegment` / `SpeedRampSpec` / `speed_ramp_segments_for_output` / `map_clip_output_to_source_*`）**:
   - 未検証の `SpeedRampSegment` が `speed = f64::NAN` を持つ場合でも、`source_duration_ms()` は `1ms` ではなく `1.0x` 相当の `output_duration_ms.max(1)` を返すこと。
   - 未検証の `SpeedRampSpec` に `speed = f64::NAN` が混入しても、`resolved_segments_for_output`・`total_source_duration_for_output_ms`・`map_output_to_source_ms` が後続区間を `NaN` や `0` で汚染せず、`1.0x` として有限かつ単調非減少の積分結果を返すこと。
   - `speed_ramp_segments_for_output` に `constant_speed = f64::NAN` を渡しても `src_end_sec` が有限（`1.0x` 相当）であること。
   - 未検証の重なり合う・入れ子区間（例: `[1000, 3000]` と `[1200, 1500]` と `[2500, 4000]`）を `resolved_segments()` に渡しても、出力が常に時間順に単調・非重複・隙間なしであること（カーソルが巻き戻って偽の隙間区間を挿入しないこと）。
   - `map_clip_output_to_source_sec` / `map_clip_output_to_source_ms` に `NaN`・`±Inf`・`f64::MAX` 等の極端な `local_output_sec` を渡してもパニック・`NaN` を起こさないこと。
5. **調整区間の対象トラック解決（`AdjustmentClip::resolve_placement`）**:
   - `target_track_ids` の要素に前後の空白（例: `" v1 "`）が含まれていても、`apply_below_track_id` と同様にトリムした上で正しく対象トラックに一致すること。

---

## シナリオ 2: 場面切替演出の非有限値・ゼロ除算防御（クローズ条件 1）

1. **基本補間・ワイプ・色差計算**:
   - `slide_in_x_px`: `progress`・`canvas_w`・`base_x` に `NaN`/`±Inf` が混入しても `NaN` を返さないこと（非有限 `progress` は `0.0` 扱い、非有限座標は有限な安全値へフォールバック）。
   - `ffmpeg_slide_in_x_expr`: `start_sec` に `NaN`/`±Inf` を渡しても式文字列に `NaN` や `inf` を含めないこと。
   - `dip_to_color_channel`: `progress = f64::NAN` で黒（`0`）へ黙って潰れず、開始基準色 `dip`（`progress = 0.0` 相当、例: 白 `255` なら `255`）を返すこと。
   - `angled_wipe_mask_alpha`: `x`/`y`/`width`/`height`/`angle_deg`/`progress` に `NaN`/`±Inf` を渡しても有限値 `[0.0, 1.0]` を返すこと。
   - `ffmpeg_angled_wipe_alpha_expr`: `tr_sec <= 0.0` や非有限 `tr_sec`・`angle_deg` を渡しても `T/0.000`（ゼロ除算）・`NaN`・`inf` を式に含めないこと。
   - `hex_to_colorbalance_deltas`: `strength` が `NaN` や `±Inf` のとき `(0.0, 0.0, 0.0)` を返すこと。
2. **スタイル切替曲線パラメータ**:
   - `styled_transition_fade_duration_sec`、`styled_motion_blur_sigma`、`whip_zoom_amount`、`whip_zoom_in_factor`、`whip_zoom_out_factor`、`spin_angle_rad_at`、`glitch_rgb_shifts`、`film_burn_grain_strength`、`StyledPreviewTransitionEffect::fade_alpha` に非有限値を与えても `NaN`/`±Inf` を漏らさないこと。
   - 特に `styled_transition_fade_duration_sec(f64::INFINITY)` が `+Inf` を返して演出が永続的に透明にならないこと。
3. **遷移正規化・プレビュー指示変換（`resolve_incoming_transition` / `to_preview_transition*`）**:
   - `DipToColor` で `hold_ratio = 1.0`（ゼロ除算）や `hold_ratio > 1.0`、`hold_ratio = f64::NAN` の場合でも、`ActiveLayerTransition.progress` が有限かつ `[0.0, 1.0]` に収まること（`hold_ratio >= 1.0` 時は `progress < 1.0` で `0.0`、`progress >= 1.0` で `1.0`）。
   - `to_preview_transition` / `to_preview_transition_at` に非有限 `progress`、または未検証の非有限 `blur_sigma` / `angle_deg` / `intensity` を渡しても、出力の全数値フィールドが有限であること。
   - `resolve_incoming_transition` に未検証の非有限 `intensity` / `angle_deg` を持つ `StyledTransitionSpec` を渡しても、正規化結果が有限な安全既定値になること。
   - 正常な `CrossDissolve` / `DipToColor` / `AngledWipe` / `WhiteFlash` / `LightLeak` / `FilmBurn` / `Spin` / `GlitchRgb` / `WhipZoomIn` / `WhipZoomOut` の計算結果とペア計画は維持されること。

---

## シナリオ 3: 描き進む線と先端の印の多バイト文字安全・破線下限・非有限値防御（クローズ条件 1・2）

1. **色文字列解析の強制終了防止（`parse_trim_path_hex_rgba`）**:
   - バイト長が 6 または 8 になる多バイト文字混入文字列（例: `"#ああ"`、`"#aあいa"`、`"#１２"`、`"#ａｂ"`）を渡しても**パニックせず** `None` を返すこと。
   - 正常な `#RRGGBB` / `#RRGGBBAA`（前後空白・大小文字含む）は従来どおり正しく RGBA を返すこと。
2. **破線間隔の極小値拒否（`TrimPathOverlay::validate`）**:
   - `dashed = true` で `dash_length_px` または `dash_gap_px` が `0.0`、負数、非有限、または極小値（例: `1e-12`、`0.1` — `MIN_TRIM_PATH_DASH_PX = 0.5` 未満）の場合、`Err(TimelineError::InvalidSpec)` で拒否すること。
   - 正常な破線設定（例: `18.0`, `12.0`）および `0.5` 以上は受理されること。
3. **未検証データでの評価防御（`evaluate_trim_path_at_frame_rational`）**:
   - `trim_start_pct` / `trim_end_pct` が `NaN`/`±Inf` の場合でも、`tip` が `(NaN, NaN)` にならず有限座標を返すこと。
   - `marker.rotation_offset_deg` が `NaN`/`±Inf` の場合でも、`marker_angle_rad` が有限であること。
   - アンカー座標やベジェ制御点に `NaN`/`±Inf` が混入している場合、`NaN` 座標・角度を返さず安全に `None` を返すこと。
   - 全アンカー同一（長さゼロ）のパスでは、`total_arc_length_px == 0.0`、`polyline` 空、有限な `tip` と `tip_angle_rad == 0.0` を返すこと。
   - 正常な折れ線・ベジェ曲線・有理数 fps での弧長・先端位置・接線角度の精度は維持されること。

---

## シナリオ 4: 自動編集の付帯音声手直し保護・依頼識別子空白正規化・強制取消復元（クローズ条件 3・4）

1. **付帯音声（J/L カット・分離音声）の手直し検知（`compute_clip_state_hash` / `execute_idempotent_transaction` / `undo_edit_transaction`）**:
   - `audio_split_edits` が付いていないクリップの指紋は既存形式と一致すること（後方互換）。
   - 自動編集後に人が対象クリップへ `AudioSplitEdit` を追加・変更した場合、`compute_clip_state_hash` が変化すること。
   - その状態で (a) 旧指紋を付けた `execute_idempotent_transaction` を実行すると競合停止（`conflicted = true, applied = false`）し、(b) `undo_edit_transaction(..., force: false)` を実行するとエラー停止し、クリップ本体も人の `AudioSplitEdit` も一切書き換わらないこと。
2. **対象作品識別子の前後空白差を跨いだ重複防止（`compute_request_digest`）**:
   - 初回実行で `expected_project_id: Some("proj_x")` とし、同一 `idempotency_key`・同一操作内容で `expected_project_id: Some(" proj_x ")` を再送したとき、誤った内容不一致エラーではなく `deduplicated = true, applied = false` として同一依頼扱いになり、重複変更や重複履歴が発生しないこと。
3. **複合クリップ名変更時の空・空白識別子拒否**:
   - `EditTransactionStep::RenameCompoundClip` で `compound_id` が `""` または `"   "` の場合、トランザクション全体が原子的に拒否され、先行ステップの変更も一切残らないこと。
4. **強制取り消し時のトラック移動復元と無関係場面の保護（`restore_targets_into` / `undo_edit_transaction(..., force: true)`）**:
   - 自動編集（例: `v1` 上の `clip_a` の名前変更）の適用後、人が `clip_a` を別トラック（`v2`）へ移動させ、さらに無関係な `clip_b` を編集・新規追加した状態で `undo_edit_transaction(..., force: true)` を実行したとき:
     - `clip_a` が元のトラック `v1` へ戻り、`v2` 上に重複も取り残しも生じないこと。
     - `clip_a` の名前が適用前の値へ戻っていること。
     - 無関係な `clip_b` の編集と新規追加クリップは一切変化せずそのまま残っていること。
5. **履歴上限超過（eviction）後の取引 ID 単調性**:
   - `MAX_EDIT_TRANSACTION_RECORDS`（128 件）を超えて履歴が押し出されても、新しい `tx_id` が既存の ID と衝突せず単調増加し、押し出されていない最新取引は引き続き `undo_edit_transaction` で取り消せること。
