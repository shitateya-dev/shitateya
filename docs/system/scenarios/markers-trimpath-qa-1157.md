# 利用者シナリオ：タイムラインマーカー管理とトリムパス演出の境界値・数値安全・仕様整合 QA（Issue #1157）

## 対象者と目的
- **対象者**：映像・モーショングラフィックス担当者（タイムラインへ手動／セクション／自動検出ビートマーカーを配置する制作者、および手書き風ライン・枠線を伸ばすトリムパス演出を設定・確認・書き出しする制作者）。
- **状況**：
  - 手動・セクション・拍マーカーの識別子・ラベル・色・拍番号・小節番号の検証や、PCM 音声からの自動ビート／小節頭（ダウンビート）検出を行う場面。
  - トリムパス演出の識別子・名称・時刻区間・描き切り尺・トリミング範囲・アンカー座標・制御点・線幅・破線設定・色・先端追従印・回転角の検証や、任意フレーム／時刻での幾何評価・アクティブフレーム範囲算出を行う場面。
- **目的**：制御文字・前後空白識別子・色文字列混入・弱起と小節頭の矛盾・時刻桁あふれ・非有限値（`NaN` / `±Inf`）・負のゼロ（`-0.0`）・極端有限値・最小ビート間隔違反が混入しても、無言すり抜け・桁あふれ・異常終了・描画消失・不要な透過フレームストリーム確保を起こさず、安全な拒否または妥当な正規化・フォールバックで既存正常動作を損なわず作業を続けられること。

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
- 色文字列の空白・制御文字契約：
  - `parse_trim_path_hex_rgba`（`trim_path.rs`）は既存シナリオ `timeline_pro_engine_qa_841_scenarios.rs` が `" #38BDF8 "`（ASCII 半角スペース付き）の受理を期待しているため、ASCII 半角スペースの `trim()` は維持しつつ、制御文字（`char::is_control()`）および Unicode 行／段落区切り（`\u{2028}`、`\u{2029}`）を含む入力を `None` で拒否する。
  - `TimelineMarker::color_hex`・`BeatDetectionOptions::marker_color_hex`（`markers.rs`）でも同じ方針で、ASCII 半角スペース付きの `" #38bdf8 "` は既存 `validate_hex_color` 互換のため受理しつつ、制御文字および `\u{2028}` / `\u{2029}` を含む入力を `Err` で拒否する。
- `TrimPathOverlay::end_ms()` / `end_frame_index_rational()` / `completion_frame_index_rational()` / `evaluate_trim_path_at_frame_rational()` の飽和安全動作は未検証データ向けに維持しつつ、`TrimPathOverlay::validate()` では `start_ms.checked_add(duration_ms).is_none()` となる桁あふれ区間を拒否する。
- `trim_paths_active_frame_span_rational` には `canvas_width` / `canvas_height` 引数が存在しないため、過大有限座標（例：`x = 1e308` がキャンバス幅乗算で `Inf` になるケース）の判定はスコープ外とし、`NaN` / `±Inf` アンカー座標・制御点（`has_finite_anchors`）の一貫除外のみを同関数と `evaluate_trim_path_at_frame_rational` の共通契約とする（過大有限座標の `Inf` 除外は `evaluate_trim_path_at_frame_rational` 側で保証する）。
- `TimelineMarker::beat_in_bar` は 3/4・5/4・6/8 等の拍子を踏まえ `Some(0)` のみ拒否（`Some(1..=255)` 受理）を維持する。一方 `bar_number == Some(0) && beat_in_bar == Some(1)` は弱起（小節 0）と小節頭（1 拍目）の仕様矛盾であるため `validate()` で拒否する。
- 既存シナリオ（`beat_detection_409_scenarios.rs` / `beat_detection_nonfinite_pcm_779_scenarios.rs` / `sub_karaoke_markers_qa_879_scenarios.rs` / `trim_paths_485_scenarios.rs` / `trim_path_fractional_fps_737_scenarios.rs` / `timeline_pro_engine_qa_841_scenarios.rs`）と完全に整合する。

## 検証シナリオ

### シナリオ 1：マーカー検証の制御文字・前後空白識別子・弱起矛盾・色文字列防御（`markers.rs`）
1. **前後空白（全角空白含む）・制御文字・行区切りを含む `id` の拒否**：
   - `" m1 "`、`"m1 "`、`" m1"`、`"\u{3000}m1"`、`"m1\u{3000}"`、`"m1\n"`、`"m\n1"`、`"m1\r\n"`、`"m1\t"`、`"m1\0"`、`"m1\u{2028}"` を持つ `TimelineMarker` が `validate()` で `Err` になること。
2. **制御文字・行区切りを含む `label` の拒否と正当な記号ラベルの受理**：
   - `"Intro\nDrop"`、`"Intro\r"`、`"Intro\t"`、`"Intro\0"`、`"Intro\x7f"`、`"Intro\u{2028}"`、`"Intro\u{2029}"` を持つ `TimelineMarker` が `validate()` で `Err` になること。
   - `"-12dB"`、`"+1サビ"`、`"A=B"`、`"小節1 (1拍目)"` などの通常記号ラベルは `Ok(())` であること。
3. **制御文字・行区切りを含む色文字列の拒否と半角スペース互換維持**：
   - `TimelineMarker::color_hex` および `BeatDetectionOptions::marker_color_hex` が `"#38bdf8\n"`、`"\t#38bdf8"`、`"#38bdf8\r\n"`、`"#38bdf8\0"`、`"#38bdf8\u{2028}"` を `validate()` で `Err` にすること。
   - 正当な `"#38bdf8"`、`"#f59e0b"` および既存 `validate_hex_color` 互換の半角スペース付き `" #38bdf8 "` は `Ok(())` であること。
4. **弱起（`bar_number == Some(0)`）と小節頭（`beat_in_bar == Some(1)`）矛盾の拒否**：
   - `bar_number == Some(0), beat_in_bar == Some(1)` は `validate()` で `Err` になること。
   - `bar_number == Some(0), beat_in_bar == Some(2)`（または `Some(3)`, `Some(4)`）の弱起、および `bar_number == Some(1), beat_in_bar == Some(1)` の小節頭は `Ok(())` であること。
   - 5/4・6/8 等の拍子表現として `bar_number == Some(2), beat_in_bar == Some(5)` は `Ok(())` であること。
5. **非退行・後方互換**：
   - `beat_in_bar` / `bar_number` 省略の旧 JSON が `serde` デシリアライズできて `validate()` を通過すること。
   - `TimelineMarker::new_beat` のラベル形式（`小節1 (1拍目)`、`弱起・4拍目`、`小節1・2拍目`）と `is_downbeat()` が変わらないこと。

### シナリオ 2：自動ビート検出の最小不応間隔・極端値・非有限値防御（`markers.rs`）
1. **`min_beat_interval_ms` 最小間隔制約の厳密保証（空振り禁止）**：
   - **オフビート／シンコペーション強打混入音声**（例：120 BPM 主拍＋16 分／8 分裏の強打クリック、または 180 BPM 主拍＋裏打クリック）を含めた 3 条件で検証する：
     - (a) 120 BPM（500ms 周期）＋`min_beat_interval_ms = 600`（上限 100 BPM 相当）：**非空の拍列が得られること（`beat_times_ms.len() >= 4`）**を必須とし、全隣接ペアで `pair[1] - pair[0] >= 600` であること。
     - (b) 120 BPM（500ms 周期）＋裏打強調＋`min_beat_interval_ms = 400`：**`beat_times_ms.len() >= 4`** を必須とし、全隣接ペアで `pair[1] - pair[0] >= 400` であること。
     - (c) 180 BPM（333ms 周期）＋裏打強調＋既定 `min_beat_interval_ms = 250`：**`beat_times_ms.len() >= 4`** を必須とし、全隣接ペアで `pair[1] - pair[0] >= 250` であること。
   - サブフレーム放物線補正後も `beat_times_ms` の隣接間隔が `options.min_beat_interval_ms` を下回らないこと（補正後に下回る場合は該当拍のサブフレームシフトを抑制する）。
   - 極端値 `min_beat_interval_ms = 1_001`〜`2_000`（上限 BPM < 60）では安全な空結果になること。
   - 120 BPM＋既定 `min_beat_interval_ms = 250` では `estimated_bpm` が 120 BPM ± 2.0 以内、拍・ダウンビートが揃うこと（非退行）。
2. **極端な振幅・サンプルレート・出力整合性**：
   - 対象：`f32::MAX` 単独スパイク混入、極小振幅 `1e-3`、`-0.0` 埋め、超低サンプルレート `1`/`4`/`10`、極高サンプルレート `192_000`/`u32::MAX`。
   - すべてパニックせず `Ok(DetectedBeats)` を返し、以下すべてを満たすこと：
     - `estimated_bpm` が有限かつ `>= 0.0` かつ `!estimated_bpm.is_sign_negative()`。
     - `beat_times_ms.len() == beat_positions_in_bar.len() == bar_numbers.len()`。
     - `beat_times_ms` が非減少で全要素 `<= analyzed_duration_ms`。
     - `beat_positions_in_bar` の全要素が `1..=4`（`0` を含まない）。
     - `beat_positions_in_bar[i] == 1` のとき `bar_numbers[i] >= 1` かつ単調増加（全体として `bar_numbers` は単調非減少）。
     - `beat_positions_in_bar` 中の `1` の件数と `downbeat_times_ms.len()` が一致し、`downbeat_times_ms` が該当拍の `beat_times_ms` と完全一致すること。
3. **非有限値防御・正常系決定性**：
   - 全 `NaN` / `±Inf` 入力で空の正常結果（`estimated_bpm == 0.0`）を返すこと。
   - `min_beat_interval_ms = 1_000`（上限ちょうど 60 BPM）・`sensitivity = 0.5` / `10.0` 境界値が `validate()` を通過すること。
   - 同一 120 BPM 入力を 2 回実行して完全一致すること。

### シナリオ 3：トリムパス検証・制御文字・桁あふれ・非有限破線防御（`trim_path.rs`）
1. **`parse_trim_path_hex_rgba` の制御文字・行区切り拒否と半角スペース許容維持**：
   - `"#38bdf8\n"`、`"\t#38bdf8"`、`"#38bdf8\r\n"`、`"#38bdf8\0"`、`"#38bdf880\n"`、`"#38bdf8\x0b"`、`"#38bdf8\x0c"`、`"#38bdf8\u{2028}"`、`"#38bdf8\u{2029}"` が `None` になること。
   - `" #38BDF8 "`（ASCII 半角スペース）と `"#38bdf880"` は引き続き `Some(...)` になること。
   - マルチバイト UTF-8 不正色（`"#ああ"`、`"#１２"` 等）がパニックせず `None` になること。
2. **`TrimPathOverlay::validate` の識別子・名称・時刻桁あふれ・破線・印検証**：
   - `id` の前後空白（全角含む：`" tp1 "`、`"tp1 "`、`" tp1"`、`"\u{3000}tp1"`、`"tp1\u{3000}"`）および制御文字・行区切り（`"tp1\n"`、`"tp\n1"`、`"tp1\0"`、`"tp1\t"`、`"tp1\u{2028}"`）が `Err` になること。
   - `name` の制御文字・行区切り（`"ルート\n線"`、`"ルート\0"`、`"ルート\r"`、`"ルート\u{2029}"`）が `Err` になること。
   - `start_ms.checked_add(duration_ms).is_none()`（例：`start_ms = u32::MAX, duration_ms = 1_000`、`start_ms = u32::MAX - 500, duration_ms = 501`）が `validate()` で `Err` になること。
   - 境界正当値（`start_ms = u32::MAX - 1_000, duration_ms = 1_000`）は `Ok(())` であること。
   - `dashed == false` の場合でも、`dash_length_px` / `dash_gap_px` が `NaN` / `±Inf` であれば `Err` になること（`dashed == false` かつ有限値は既存互換のため受理）。`dashed == true` では `[0.5, 10_000.0]` 外を拒否。
   - `marker.image_path` に制御文字・行区切り（`"a\nb.png"`、`"a\0b.png"`、`"a\rb.png"`、`"a\u{2028}b.png"`）が含まれる場合、`kind == Image` だけでなく他の `kind` でも `Err` になること。
   - `marker.border_color_hex` が `Some("\n")`、`Some("\t")`、`Some("\r\n")`、`Some("\x0c")`、`Some("#ffffff\n")`、`Some("\t#ffffff")`、`Some("#ffffff\0")`、`Some("#ffffff\u{2028}")` の場合に `Err` になること。
   - `marker.rotation_offset_deg` が `NaN` / `±Inf` の場合に `Err` になること。
   - `stroke_color_hex` / `marker.color_hex` に制御文字・行区切りが含まれる場合に `Err` になること。

### シナリオ 4：トリムパス評価・`-0.0` 正規化・極端回転角・アクティブ範囲整合（`trim_path.rs`）
1. **`trim_paths_active_frame_span_rational` と `evaluate_trim_path_at_frame_rational` の非有限アンカー整合**：
   - `anchors` に `NaN` や `±Inf`（本体座標および `handle_in_*` / `handle_out_*`）を含むオーバーレイのみを渡した場合、`trim_paths_active_frame_span_rational` が `None` を返し、`evaluate_trim_path_at_frame_rational` も `None` を返すこと。
   - 有効オーバーレイと `NaN` アンカーオーバーレイが混在する場合は、有効オーバーレイだけのフレーム範囲を返すこと。
   - ※ 過大有限座標（例：`x = 1e308`）はキャンバス寸法を引数に持たない `trim_paths_active_frame_span_rational` のスコープ外とし、`evaluate_trim_path_at_frame_rational` が `None` を返すことを検証する。
2. **`-0.0`（負のゼロ）符号正規化**：
   - **(a) `orient_to_path = false` かつ `rotation_offset_deg = -0.0`**：`marker_angle_rad` が `+0.0`（`!is_sign_negative()`）であること。
   - **(b) `orient_to_path = true` かつ `anchors[0] = (0.2, 0.0), anchors[1] = (0.8, -0.0)` かつ `rotation_offset_deg = -0.0`**：`dy = -0.0` 由来を含めて `tip_angle_rad` および `marker_angle_rad` が `!is_sign_negative()` であること。
   - **(c) `trim_start_pct = -0.0`・`trim_end_pct = 1.0`・開始フレーム（および `trim_start_pct = -0.0, trim_end_pct = -0.0`）**：`raw_progress`、`eased_progress`、`trim_start_frac`、`trim_end_frac`、`total_arc_length_px`、`drawn_arc_length_px`、`tip.x`、`tip.y`、`tip_angle_rad`、`marker_angle_rad` のすべてが有限かつ `!v.is_sign_negative()` であること。
3. **極端有限 `rotation_offset_deg` の安全正規化（`360.0` 互換明記）**：
   - `(-360.0..=360.0)` の通常値（`-90.0`、`0.0`、`90.0`、`180.0`、`360.0`）は従来どおり `deg.to_radians()` と完全一致すること（`360.0` は `2π` を維持）。
   - `abs() > 360.0` の極端有限値（`1e300`、`-1e300`、`f64::MAX`、`-f64::MAX`、および `-360.0` 超の倍数 `-720.0` 等）は `rem_euclid(360.0)` で `[0.0, 360.0)` へ折り返し、`-0.0` は `+0.0` へ正規化する。結果として `rotation_offset_rad` は `[0.0, 2π)`、`orient_to_path == true` 時の `marker_angle_rad` は `[-π, 3π)`（常に `f32` 変換しても有限）に収まり、`(-720.0)` で `marker_angle_rad` が `!is_sign_negative()` であること。
4. **未検証 `start_ms = u32::MAX` オーバーレイの飽和安全動作**：
   - `validate()` を経ずに `start_ms = u32::MAX, duration_ms = 1_000` を与えても、`end_ms() == u32::MAX`、`end_frame_index_rational > start_frame_index_rational`、`start_frame_index_rational <= completion_frame_index_rational < end_frame_index_rational` が保たれ、`evaluate_trim_path_at_frame_rational` がパニックせず `start_frame` で `raw_progress == 1.0`・`is_complete == true` となること。
5. **極端座標・曲線・ゼロ長パス・非退行確認**：
   - 過大有限座標（`anchors[1].x = 1e308` でキャンバス乗算が `Inf`、および `anchors = [(0.0, 0.0), (4e304, 0.0), (-4e304, 0.0)]`・幅 `1920` で各頂点座標および各単一セグメント長は有限のまま累積加算 `cumulative` のみが `Inf` になるケース）の双方で `evaluate_trim_path_at_frame_rational` が `None` を返すこと。
   - 有限ギリギリの 2 点直線（`anchors = [(0.0, 0.0), (1e304, 0.0)]`、幅 1000・高さ 1000 で `p1.x = 1e307`）のように `cumulative` が有限に収まるケースでは `Some` を返し、`tip.x` / `tip.y` / `tip_angle_rad` がすべて有限（`NaN` なし）であること。
   - 非退行の L 字・3 次ベジェ曲線・閉パス・`trim_start_pct == trim_end_pct`、および `TrimPathOverlay` の `serde` ラウンドトリップ（省略可能フィールドなし旧 JSON 互換を含む）が保たれること。
