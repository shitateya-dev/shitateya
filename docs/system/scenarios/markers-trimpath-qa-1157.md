# 利用者シナリオ：タイムラインマーカー管理とトリムパス演出の境界値・数値安全・仕様整合 QA（Issue #1157）

## 対象者と目的
- **対象者**：映像・モーショングラフィックス担当者（タイムラインへ手動／セクション／自動検出ビートマーカーを配置する制作者、および手書き風ライン・枠線を伸ばすトリムパス演出を設定・確認・書き出しする制作者）。
- **状況**：
  - 手動・セクション・拍マーカーの識別子・ラベル・色・拍番号・小節番号の検証や、PCM 音声からの自動ビート／小節頭（ダウンビート）検出を行う場面。
  - トリムパス演出の識別子・名称・時刻区間・描き切り尺・トリミング範囲・アンカー座標・制御点・線幅・破線設定・色・先端追従印・回転角の検証や、任意フレーム／時刻での幾何評価・アクティブフレーム範囲算出を行う場面。
- **目的**：制御文字・前後空白識別子・色文字列混入・弱起と小節頭の矛盾・時刻桁あふれ・非有限値（`NaN` / `±Inf`）・負のゼロ（`-0.0`）・極端有限値・最小ビート間隔違反が混入しても、無言すり抜け・桁あふれ・異常終了・描画消失・不要な書き出しストリーム確保を起こさず、安全な拒否または妥当な正規化・フォールバックで既存正常動作を損なわず作業を続けられること。

## ボーイスカウト整理判断
- **結論**：局所対応のみ（先行別 Issue 切り出し不要）。
- **根拠**：修正はすべて `markers.rs` と `trim_path.rs` の 2 モジュール内部に閉じており、公開 API・`serde` JSON 形式・他ファイルへの波及がない。`pro_edits.rs` の `validate_hex_color` 共有改修や `TimelineSequence::add_marker` の識別子正規化は本丸 PR の変更対象外（かつ別 PR と衝突するため今回は触らず、`markers.rs` 側で事前検査して防御する）。
- **後続整理候補（本丸スコープ外）**：
  - `pro_edits::validate_hex_color` の制御文字検査統一（PR #1155 側と分離）
  - `TimelineSequence::add_marker`（`timeline/domain/mod.rs`）でのトリム済み識別子重複検査統一

## 変更許可ファイル（厳密 4 ファイル）
1. `docs/system/scenarios/markers-trimpath-qa-1157.md`
2. `crates/shitateya-core/src/features/timeline/domain/markers.rs`
3. `crates/shitateya-core/src/features/timeline/domain/trim_path.rs`
4. `crates/shitateya-core/tests/markers_trimpath_qa_1157_scenarios.rs`

## 既存契約と実コード根拠（偽グリーン排除・前提整理）
- `markers.rs` には CSV/EDL/テキスト書出関数は存在しないため、架空のエスケープ仕様は追加せず、正当なマーカーラベル（例：`"-12dB"`、`"+1サビ"`、`"A=B"`）を壊さない。
- `parse_trim_path_hex_rgba(" #38BDF8 ")`（ASCII 半角スペース付き）は既存シナリオ `timeline_pro_engine_qa_841_scenarios.rs` が受理を期待しているため、スペースの `trim()` は維持しつつ制御文字（`\n`、`\r`、`\t`、`\0`、`\x0b`、`\x0c` 等）を含む入力を拒否する。
- `TrimPathOverlay::end_ms()` / `end_frame_index_rational()` / `completion_frame_index_rational()` / `evaluate_trim_path_at_frame_rational()` の飽和安全動作は未検証データ向けに維持しつつ、`TrimPathOverlay::validate()` では `start_ms.checked_add(duration_ms).is_none()` となる桁あふれ区間を拒否する。
- `TimelineMarker::beat_in_bar` は 3/4・5/4・6/8 等の拍子を踏まえ `Some(0)` のみ拒否（`Some(1..=255)` 受理）を維持する。一方 `bar_number == Some(0) && beat_in_bar == Some(1)` は弱起（小節 0）と小節頭（1 拍目）の仕様矛盾であるため `validate()` で拒否する。
- 既存シナリオ（`beat_detection_409_scenarios.rs` / `beat_detection_nonfinite_pcm_779_scenarios.rs` / `sub_karaoke_markers_qa_879_scenarios.rs` / `trim_paths_485_scenarios.rs` / `trim_path_fractional_fps_737_scenarios.rs` / `timeline_pro_engine_qa_841_scenarios.rs`）と完全に整合する。

## 検証シナリオ

### シナリオ 1：マーカー検証の制御文字・前後空白識別子・弱起矛盾・色文字列防御（`markers.rs`）
1. **前後空白・制御文字を含む `id` の拒否**：
   - `" m1 "`、`"m1 "`、`" m1"`、`"m1\n"`、`"m1\r\n"`、`"m1\t"`、`"m1\0"` を持つ `TimelineMarker` が `validate()` で `Err` になること。
2. **制御文字を含む `label` の拒否と正当な記号ラベルの受理**：
   - `"Intro\nDrop"`、`"Intro\r"`、`"Intro\t"`、`"Intro\0"`、`"Intro\x7f"` を持つ `TimelineMarker` が `validate()` で `Err` になること。
   - `"-12dB"`、`"+1サビ"`、`"A=B"`、`"小節1 (1拍目)"` などの通常記号ラベルは `Ok(())` であること。
3. **制御文字を含む色文字列の拒否**：
   - `TimelineMarker::color_hex` および `BeatDetectionOptions::marker_color_hex` が `"#38bdf8\n"`、`"\t#38bdf8"`、`"#38bdf8\r\n"`、`"#38bdf8\0"` を `validate()` で `Err` にすること。
   - 正当な `"#38bdf8"`、`"#f59e0b"` は `Ok(())` であること。
4. **弱起（`bar_number == Some(0)`）と小節頭（`beat_in_bar == Some(1)`）矛盾の拒否**：
   - `bar_number == Some(0), beat_in_bar == Some(1)` は `validate()` で `Err` になること。
   - `bar_number == Some(0), beat_in_bar == Some(2)`（または `Some(3)`, `Some(4)`）の弱起、および `bar_number == Some(1), beat_in_bar == Some(1)` の小節頭は `Ok(())` であること。
   - 5/4・6/8 等の拍子表現として `bar_number == Some(2), beat_in_bar == Some(5)` は `Ok(())` であること。
5. **非退行・後方互換**：
   - `beat_in_bar` / `bar_number` 省略の旧 JSON が `serde` デシリアライズできて `validate()` を通過すること。
   - `TimelineMarker::new_beat` のラベル形式（`小節1 (1拍目)`、`弱起・4拍目`、`小節1・2拍目`）と `is_downbeat()` が変わらないこと。

### シナリオ 2：自動ビート検出の最小不応間隔・極端値・非有限値防御（`markers.rs`）
1. **`min_beat_interval_ms` 最小間隔制約の DP ビート追跡反映**：
   - 120 BPM（500ms 周期）のパーカッシブ音声に `min_beat_interval_ms = 600`（上限 100 BPM 相当）を与えたとき、または `min_beat_interval_ms = 400` を与えたとき、および 180 BPM（333ms 周期）のパーカッシブ音声に既定 `min_beat_interval_ms = 250` を与えたとき、連続する `beat_times_ms` の最小差分が極端な二重拍に崩れないこと（DP 遷移および結果が `min_beat_interval_ms` 制約を遵守し、極端値 `min_beat_interval_ms = 1_001`〜`2_000` では安全な空結果になること）。
   - ※ 120 BPM＋既定 `min_beat_interval_ms = 250` では `estimated_bpm` が 120 BPM ± 2.0 以内、拍・ダウンビートが揃うこと（非退行）。
2. **極端な振幅（`f32::MAX` スパイク・極小値 `1e-3`・`-0.0` 埋め・超低サンプルレート `1`/`4`/`10`・極高サンプルレート `192_000`/`u32::MAX`）**：
   - すべてパニックせず `Ok(DetectedBeats)` を返し、`estimated_bpm` が有限かつ `>= 0.0`（`-0.0` でない）、`beat_times_ms` / `beat_positions_in_bar` / `bar_numbers` の長さが完全一致し、`beat_times_ms` が非減少で `<= analyzed_duration_ms`、`downbeat_times_ms` が `beat_times_ms` の部分列であること。
3. **非有限値防御・正常系決定性**：
   - 全 `NaN` / `±Inf` 入力で空の正常結果（`estimated_bpm == 0.0`）を返すこと。
   - `f32::MAX` 単独スパイク混入の 120 BPM 音声でもパニックせず有限な安全結果を返すこと。
   - `min_beat_interval_ms = 1_000`（上限ちょうど 60 BPM）・`sensitivity = 0.5` / `10.0` 境界値が `validate()` を通過すること。
   - 同一 120 BPM 入力を 2 回実行して完全一致すること。

### シナリオ 3：トリムパス検証・制御文字・桁あふれ・非有限破線防御（`trim_path.rs`）
1. **`parse_trim_path_hex_rgba` の制御文字拒否とスペース許容維持**：
   - `"#38bdf8\n"`、`"\t#38bdf8"`、`"#38bdf8\r\n"`、`"#38bdf8\0"`、`"#38bdf880\n"`、`"#38bdf8\x0b"` が `None` になること。
   - `" #38BDF8 "`（ASCII 半角スペース）と `"#38bdf880"` は引き続き `Some(...)` になること。
   - マルチバイト UTF-8 不正色（`"#ああ"`、`"#１２"` 等）がパニックせず `None` になること。
2. **`TrimPathOverlay::validate` の識別子・名称・時刻桁あふれ・破線・印検証**：
   - `id` の前後空白（`" tp1 "`、`"tp1 "`、`" tp1"`）および制御文字（`"tp1\n"`、`"tp1\0"`、`"tp1\t"`）が `Err` になること。
   - `name` の制御文字（`"ルート\n線"`、`"ルート\0"`、`"ルート\r"`）が `Err` になること。
   - `start_ms.checked_add(duration_ms).is_none()`（例：`start_ms = u32::MAX, duration_ms = 1_000`、`start_ms = u32::MAX - 500, duration_ms = 501`）が `validate()` で `Err` になること。
   - 境界正当値（`start_ms = u32::MAX - 1_000, duration_ms = 1_000`）は `Ok(())` であること。
   - `dashed == false` の場合でも、`dash_length_px` / `dash_gap_px` が `NaN` / `±Inf` であれば `Err` になること（`dashed == false` かつ有限値 `0.0` 等は既存互換のため受理してもよいが、非有限値は必ず拒否）。`dashed == true` では `[0.5, 10_000.0]` 外を拒否。
   - `marker.image_path` に制御文字（`"a\nb.png"`、`"a\0b.png"`、`"a\rb.png"`）が含まれる場合、`kind == Image` だけでなく他の `kind` でも `Err` になること。
   - `marker.border_color_hex` が `Some("\n")`、`Some("#ffffff\n")`、`Some("\t#ffffff")`、`Some("#ffffff\0")` の場合に `Err` になること。
   - `marker.rotation_offset_deg` が `NaN` / `±Inf` の場合に `Err` になること。
   - `stroke_color_hex` / `marker.color_hex` に制御文字が含まれる場合に `Err` になること。

### シナリオ 4：トリムパス評価・`-0.0` 正規化・極端回転角・アクティブ範囲整合（`trim_path.rs`）
1. **`trim_paths_active_frame_span_rational` と `evaluate_trim_path_at_frame_rational` の非有限アンカー整合**：
   - `anchors` に `NaN` や `±Inf`（本体座標および `handle_in_*` / `handle_out_*`）を含むオーバーレイのみを渡した場合、`trim_paths_active_frame_span_rational` が `None` を返し、`evaluate_trim_path_at_frame_rational` も `None` を返すこと。
   - 有効オーバーレイと `NaN` アンカーオーバーレイが混在する場合は、有効オーバーレイだけのフレーム範囲を返すこと。
2. **`-0.0`（負のゼロ）符号正規化**：
   - `trim_start_pct = -0.0`、`trim_end_pct = 1.0`、`marker.rotation_offset_deg = -0.0` で開始フレームを評価したとき、`raw_progress`、`eased_progress`、`trim_start_frac`、`trim_end_frac`、`tip_angle_rad`、`marker_angle_rad` のすべてが有限かつ `!v.is_sign_negative()` であること（`-0.0` が漏れないこと）。
3. **極端有限 `rotation_offset_deg`（`1e300`、`-1e300`、`f64::MAX`、`-f64::MAX`）の安全正規化**：
   - `evaluate_trim_path_at_frame_rational` が `Some` を返し、`marker_angle_rad` が有限かつ `[-2π, 2π]` 付近（`f32` 変換しても有限）に収まること。
   - 通常範囲（`-90.0`、`0.0`、`90.0`、`180.0`、`360.0`）の角度計算が従来と一致すること。
4. **未検証 `start_ms = u32::MAX` オーバーレイの飽和安全動作**：
   - `validate()` を経ずに `start_ms = u32::MAX, duration_ms = 1_000` を与えても、`end_ms() == u32::MAX`、`end_frame_index_rational > start_frame_index_rational`、`start_frame_index_rational <= completion_frame_index_rational < end_frame_index_rational` が保たれ、`evaluate_trim_path_at_frame_rational` がパニックせず `start_frame` で `raw_progress == 1.0`・`is_complete == true` となること。
5. **極端座標・曲線・ゼロ長パス・非退行確認**：
   - 大きな有限アンカー座標で `cumulative` が `Inf` になるケースは `None` を返すこと。
   - `s0`〜`s1` 補間が巨大座標でも `NaN` にならないこと（非退行の L 字・3 次ベジェ曲線・閉パス・`trim_start_pct == trim_end_pct` も検証）。
   - `TrimPathOverlay` の `serde` ラウンドトリップ（省略可能フィールドなし旧 JSON 互換を含む）が保たれること。
