# 利用者シナリオ: 精密編集・場面転換トランジションの境界・数値安全・整合保証（Issue #1153）

## 初期調査とボーイスカウト整理の判断

- **対象範囲（厳密 4 ファイル制限）**:
  - `crates/shitateya-core/src/features/timeline/domain/pro_edits.rs`
  - `crates/shitateya-core/src/features/timeline/domain/transitions.rs`
  - `docs/system/scenarios/proedits-transitions-qa-1153.md`
  - `crates/shitateya-core/tests/proedits_transitions_qa_1153_scenarios.rs`
- **対象外・後続整理候補の明記**:
  - Issue 本文に挙がっている編集操作名のうち、リップル・ロール・スリップ・スライド・隙間詰めに相当する専用ドメイン関数は本対象 2 モジュール内に存在しない。また `trim_clip` / `split_clip`（`crates/shitateya-core/src/features/timeline/domain/mod.rs`）および重複している 16 進色正規化（`crates/shitateya-core/src/features/timeline/domain/render_plan.rs`・`crates/shitateya-core/src/features/timeline/adapters/adjustment_clip_renderer.rs`）は本 PR の厳密 4 ファイル許可範囲外であるため、**後続整理 Issue 候補**として分離し、本 PR では `pro_edits.rs` および `transitions.rs` の 2 モジュールに対する境界・数値安全・仕様整合 QA を完遂する。
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 対象 2 モジュールはいずれも外部 I/O・アダプタ・Tauri・FFmpeg へ依存しない純粋ドメイン計算であり、クリーンアーキテクチャ境界を満たしている。
  - 検出した不具合は、いずれも各関数内の `u32` 時刻加算オーバーフロー検査・整合保証、逆転／ゼロ長区間の扱い、`-0.0`（および `-0.000` 丸め）正規化、浮動小数点差／除算／加算オーバーフロー防御、フレーム数計算の `u64` 拡張、16 進色接頭辞検証整合、空白・重複識別子の防御という局所不変条件に閉じており、ファイル分割・層移動・公開 API／serde 形式変更を伴わない。
  - オープン中の他 PR と対象ファイルの衝突はない。
  - 既存の回帰テスト群（`timeline_pro_engine_qa_841_scenarios.rs`、`timeline_pro_ceiling_scenarios.rs`、`timeline_transition_parity_scenarios.rs`、`styled_transitions_preview_parity_scenarios.rs`）はそのまま保持し、重複を避けつつ Issue #1153 で新たに特定した欠陥と境界条件を `crates/shitateya-core/tests/proedits_transitions_qa_1153_scenarios.rs` で検証する。

## 登場人物と目的

- **利用者**: タイムライン上で調整区間・音声の前後出し（J/L カット・分離音声）・可変速度ランプなどの精密編集、およびクリップ間の場面転換トランジション（スライド・角度付きワイプ・急拡大／縮小・回転・単色ディップ・色演出等）を行う映像編集担当者。
- **目的**: 極端な時刻・尺（`u32::MAX` 付近）・ゼロ尺／逆転区間・巨大座標・`-0.0` / `-0.0001`・極端なフレームレート・多重 `#` 色文字列・空白／重複 ID などの境界・異常入力に直面しても、尺消失や不整合な時刻ウィンドウ、透明化・`NaN`/`±Inf` 漏出、自己遷移や空白 ID 混入、不正な FFmpeg 式生成を起こさず、安全かつ予測どおりに編集・プレビュー・書き出しを行えること。

## 共通前提と検証原則

- **公開契約・後方互換の維持**: 既存の公開型・関数シグネチャ・serde 表現・正常入力に対する計算結果を破壊しない。`required_source_duration_ms` の最小読込下限（`100ms`）など既存呼び出し元が前提とする契約も維持する。
- **非空虚・実値検証**:
  - 不正設定の拒否（`Err(TimelineError::InvalidSpec)`）と、境界値の厳密な許容を対で検証する。
  - 数値計算は有限性だけでなく、期待する具体的な値（中間点含む）・単調性・正負ゼロの符号ビット・不変条件を直接検査する。
  - 修正前から成立していた振る舞い（Rust の飽和キャストなど）は新規欠陥と区別して非退行確認として明記する。
- **修正前失敗・修正後成功の確認**: 実装前に新設シナリオテストで不具合の再現（期待理由での失敗）を確認し、修正後に同じテストと既存関連テストが全件成功することを確認する。

---

## シナリオ 1: 調整区間・音声前後出しにおける時刻桁あふれ拒否と尺整合保証

1. **調整区間の検証（`AdjustmentClip::validate`）**:
   - `start_ms + duration_ms` が `u32::MAX` を超える調整区間（例: `start_ms = u32::MAX, duration_ms = 1_000` および `start_ms = u32::MAX - 10, duration_ms = 11`）を `Err(TimelineError::InvalidSpec)` で拒否すること（検証を通過して `overlaps_time` が全時刻で `false` になり尺が消失する事態を防ぐ）。
   - 境界ぴったりの `start_ms = u32::MAX - 10, duration_ms = 10`（終了時刻 `u32::MAX`）は受理され、`overlaps_time(u32::MAX - 1) == true`・`overlaps_time(u32::MAX) == false` で 10ms ぶん有効であること。
2. **分離音声の検証（`AudioSplitEdit::validate`）**:
   - 既存の `detached_duration_ms == Some(0)` 無条件検査（`detached` の真偽を問わない）と方針を揃え、以下のいずれかを `Err(TimelineError::InvalidSpec)` で拒否すること:
     - `detached_start_ms` と `detached_duration_ms` の双方が `Some` で和が `u32::MAX` を超える場合（例: `Some(u32::MAX), Some(500)` および `Some(u32::MAX - 10), Some(11)`）。
     - `detached_start_ms = Some(u32::MAX)` かつ `detached_duration_ms = None` の場合（`resolve_audio_window` が最小 1ms 以上の `default_duration` を加えるため必ず `u32::MAX` を超える）。
   - 境界ぴったりの `Some(u32::MAX - 10), Some(10)`（および `Some(u32::MAX - 1), None`）は受理されること。
3. **音声前後出しウィンドウ解決（`AudioSplitEdit::resolve_audio_window`）**:
   - `start_ms < u32::MAX` で加算が溢れる場合（例: `clip.start_ms = u32::MAX - 500, clip.duration_ms = 3_000`、または `audio_trail_out_ms = u32::MAX`、または未検証の `detached_start_ms = Some(u32::MAX - 100), detached_duration_ms = Some(500)`）:
     - `end_ms == u32::MAX` かつ `duration_ms == end_ms - start_ms > 0`（非ゼロ尺を保ったまま `start_ms + duration_ms == end_ms` が厳密一致すること）。
   - 未検証で `start_ms == u32::MAX` が直接渡された退化ケースでは、`start_ms` を黙って過去方向へずらさず `end_ms == u32::MAX`・`duration_ms == 0`（`start_ms + duration_ms == end_ms` の整合を保ち、`end_ms == start_ms` なのに正尺を名乗る矛盾を防ぐ）とすること。なお正規経路では上記 `validate()` により事前に拒否される。
   - **元音声オフセット計算（非退行＋飽和実値確認）**:
     - 通常非飽和ケース（`clip.start_ms = 2_000, clip.source_in_ms = 2_000, audio_lead_in_ms = 500, speed = 2.0`）で `source_in_ms == 1_000` を返すこと。
     - 飽和ケース（`clip.start_ms = u32::MAX / 4, clip.source_in_ms = 10_000, audio_lead_in_ms = u32::MAX / 4, speed = 8.0`）で `lead_in_source` が `u32::MAX` へ飽和し `source_in_ms == 0` を返すこと（非退行確認）。

---

## シナリオ 2: 可変速度ランプのゼロ長・逆転区間正規化と符号安全

1. **ゼロ長／逆転区間の消費元尺（`SpeedRampSegment::source_duration_ms`）**:
   - `end_ms <= start_ms`（出力尺 0ms）の未検証区間では、偽の `1ms` ではなく `0ms` を返すこと。
   - 有効な正尺区間（`end_ms > start_ms`）は従来どおり `[1, u32::MAX]` の範囲で丸めた消費元尺を返すこと（`speed = f64::NAN` は `1.0x` 扱い）。
2. **逆転／ゼロ長区間を含む出力タイムライン正規化（`SpeedRampSpec::resolved_segments_for_output`）**:
   - 先行する逆転区間やゼロ長区間（例: `[1000, 500]` や `[1000, 1000]`）と後続の有効区間（例: `[1200, 2000]`）が混在していても、無効区間の開始時刻で `1.0x` 補完区間を無駄に分割せず、`resolved_segments()` と同様に `[0..1200 @ 1.0x, 1200..2000 @ 2.0x]` の 2 本へ正規化すること。
   - 無効区間のみ（例: `[500, 400]` のみ、`output_duration_ms = 1_000`）の場合でも、不要に分割されず単一の `[0..1000 @ 1.0x]` 1 本にまとまること。
   - **非退行**: `total_source_duration_for_output_ms(u32::MAX)`（`8.0x`）が `u32::MAX` に飽和すること（`as u32` 既定挙動＋明示クランプの非退行確認）。
3. **非退行（負ゼロの非伝播: `map_clip_output_to_source_sec`）**:
   - `local_output_sec = -0.0` を `source_in_ms = 0` のクリップへ与えたとき、結果の符号が正の `+0.0`（`!is_sign_negative()`）であること（防御的正規化＋IEEE 754 `(+0.0) + (-0.0) == +0.0` の非退行確認）。

---

## シナリオ 3: 場面転換補間・ワイプ・色・式の数値安全と `-0.0` 正規化

1. **スライド補間オーバーフロー防御（`slide_in_x_px`）**:
   - `canvas_w - base_x` が `f64` を桁あふれする極大座標（例: `canvas_w = 1e308, base_x = -1e308`）に対し、端点ハードコードで通らないよう 5 点すべてを検証すること:
     - `progress = 0.0` → `1e308`（`NaN` にしない）
     - `progress = 0.25` → `5e307`（相対誤差 `< 1e-12`）
     - `progress = 0.5` → `0.0`（`-Inf` にしない）
     - `progress = 0.75` → `-5e307`（相対誤差 `< 1e-12`）
     - `progress = 1.0` → `-1e308`（`-Inf` にしない）
   - 通常座標の線形補間結果は従来どおり一致すること。
2. **角度付きワイプの遠方座標反転防止（`angled_wipe_mask_alpha`）**:
   - 除算・加算オーバーフローを実際に起こす入力で、既に切り替え済みの遠方座標が透明（`0.0`）へ反転せず不透明（`1.0`）を返すこと:
     - `x = -1e308, y = 0.0, w = 1.0, h = 1.0, angle_deg = 0.0, progress = 0.5` → `1.0`
     - `x = -2e307, y = 0.0, w = 1.0, h = 1.0, angle_deg = 0.0, progress = 0.5` → `1.0`
     - 加算オーバーフロー: `x = -f64::MAX, y = -f64::MAX, w = 1.0, h = 1.0, angle_deg = 45.0, progress = 0.5` → `1.0`
   - 未到達の遠方座標（`x = 1e308` および `x = f64::MAX, y = f64::MAX, angle_deg = 45.0, progress = 0.5`）では `0.0` を返すこと。
   - 通常座標のフェザー遷移と単調性が維持されること。
3. **負ゼロ（`-0.0` / `-0.0001` 丸め）の正規化と空白式防御**:
   - `slide_in_x_px(-0.0, -0.0, -0.0)`、`spin_angle_rad_at(0, 500, -0.0)`、`hex_to_colorbalance_deltas("#808080", -0.0)`、`StyledPreviewTransitionEffect::fade_alpha()`（`-0.0` 入力）のいずれも正の `+0.0`（`!is_sign_negative()`）を返すこと。
   - `ffmpeg_slide_in_x_expr("0", -0.0, 500)` および `ffmpeg_slide_in_x_expr("0", -0.0001, 500)` のいずれも `t--0.000` ではなく `t-0.000` を生成すること（小数第 3 位丸めで `-0.000` になる微小負値を含む）。
   - `ffmpeg_slide_in_x_expr("   ", 1.0, 500)` が不正な `W-()` を生成せず既定の `0` へフォールバックすること。
4. **16 進色接頭辞の検証整合（`normalize_dip_hex` 経由の `resolve_incoming_transition` / `hex_to_colorbalance_deltas`）**:
   - 多重 `#` を持つ不正色文字列（例: `"##ff0000"`、`"# #ff0000"` の非退行、`"###00ff00"`）は `validate_hex_color` と同様に不正扱いとしてフォールバック色へ倒れ、多重 `#` を黙って剥がして受理しないこと。
   - 正常な `"#ff0000"` や `"ff0000"`（前後空白含む）は従来どおり受理されること。

---

## シナリオ 4: 急拡大／急縮小の極端なフレームレート耐性と同トラック遷移ペア整合

1. **極端な尺 × フレームレートでのズーム曲線維持（`whip_zoom_in_factor` / `whip_zoom_out_factor`）**:
   - `duration_ms * fps` が `u32::MAX` を超える条件（例: `duration_ms = 10_000, fps = u32::MAX, intensity = 1.0`）で、フレーム数の `u32` 飽和によって遷移途中で倍率 `1.0` へ急落せず、二次曲線どおりの倍率を返すこと:
     - 10% 時点（`local_time_ms = 1_000`）: `whip_zoom_in_factor` ≈ `1.0 + amt * 0.2^2`、`whip_zoom_out_factor` ≈ `1.0 + amt * 0.9^2`
     - ピーク時点（`local_time_ms = 5_000`）: `whip_zoom_in_factor` ≈ `1.0 + amt`
     - 終端時点（`duration_ms = u32::MAX, fps = u32::MAX, local_time_ms = u32::MAX`）: 双方 `1.0`
   - 通常の 24/30/60fps 条件での倍率は従来どおり一致すること。
2. **同トラック遷移ペア計画の空白・重複 ID 防御（`plan_same_track_transitions`）**:
   - `track_id` または `clip_id` が空文字・空白のみの入力クリップをスキップし、空白 ID を持つ遷移ペアを生成しないこと。
   - `clip_id` の重複比較は前後空白をトリムした値で行い、同一トラック上に同じ `clip_id`（例: `"c1"` と `"c1"`、および `"c1"` と `" c1 "`）を持つ重複入力が存在しても、`outgoing_clip_id.trim() == incoming_clip_id.trim()` となる自己遷移ペアを生成しないこと。
   - 重複 `clip_id` の間に別 ID のクリップがある場合（例: `[("c1", 0..1000), ("c2", 200..1200), ("c1", 1000..2000)]`）は、`incoming = "c1"` が別 ID の直近有効クリップ `"c2"` を `outgoing` として正しく選ぶこと（直前が `"c1"` しかない場合はスキップすること）。
   - `incoming.start_ms = u32::MAX` の場合は `window_end_ms <= window_start_ms` として安全にスキップされること（非退行確認）。
   - 正常な隣接／重なりクリップ間の遷移ペア計画、隙間あり非ペア化、単色ディップ非ペア化が維持されること。

---

## シナリオ 5: 既存正常編集・書き出し整合・後方互換の非退行

1. **既存関連シナリオテスト全件通過**:
   - `timeline_pro_engine_qa_841_scenarios`、`timeline_pro_ceiling_scenarios`、`timeline_transition_parity_scenarios`、`styled_transitions_preview_parity_scenarios` を含む既存関連テストが全件成功すること。
2. **構造・整形・静的解析・serde 互換**:
   - `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings` がすべて通過すること。
   - `StyledTransitionSpec`、`AdjustmentClip`、`AudioSplitEdit`、`SpeedRampSpec`、`ActiveLayerTransition` の既存 JSON 形式に対する往復シリアライズ／デシリアライズが変わらないこと。
