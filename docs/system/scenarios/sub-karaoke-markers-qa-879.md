# 利用者シナリオ: 字幕入出力・歌詞演出・拍検出と目印管理の境界品質検証（Issue #879）

## 対象範囲・背景

- 対象 Issue: #879
- ボーイスカウト整理判断: **不要**（対象 3 モジュールはいずれも純粋ドメイン層として責務別に分割されており、ファイル分割や層移動などの構造変更なしで局所的な不具合修正と検証のみで完結するため）。
- 変更対象範囲（厳守）:
  - `crates/shitateya-core/src/features/timeline/domain/subtitles.rs`
  - `crates/shitateya-core/src/features/timeline/domain/karaoke.rs`
  - `crates/shitateya-core/src/features/timeline/domain/markers.rs`
  - 本シナリオ文書および `crates/shitateya-core/tests/sub_karaoke_markers_qa_879_scenarios.rs`
- 非変更範囲: 上記以外の `timeline/` 全ファイル、`project/`・`scene3d/`・`presets/`・`render/`・`app/`・フロントエンド・IPC 生成型（`src/generated/bindings.ts`）・`Cargo.toml`・`Cargo.lock`・`package.json`。
- 関連する既存シナリオ（回帰確認対象）:
  - `srt_import_whitespace_fractional_777_scenarios.rs`
  - `beat_detection_nonfinite_pcm_779_scenarios.rs`
  - `beat_detection_409_scenarios.rs`
  - `typewriter_reveal_482_scenarios.rs`
  - `timeline_subtitle_parity_scenarios.rs`
  - `subtitle_wrapping_parity_62_63_scenarios.rs`
  - `subtitle_fractional_fps_684_scenarios.rs`

---

## 利用者像と目的

映像制作者が、字幕ファイル（SRT）の読み込み・書き出し、タイプライター・カラオケ歌詞字幕の文字送り・ハイライト・描画合成、および音楽の拍検出とタイムライン目印の管理を行う際、正常な制作データでは毎回決定的な結果が得られ、極端・不正・特殊な入力（空白行入り複数行本文、時刻上限超過や符号付き表記、非有限なスタイル／演出値、重複した色記号、結合文字・ZWJ 絵文字・国旗絵文字、表示時間より多い語数、`u32::MAX` 付近の時刻、不一致サイズの合成バッファ、長い最小拍間隔、0 番目の拍番号など）に対してもパニック・`NaN` 流出・時刻逆転・文字分裂・条件違反を起こさず安全に振る舞うようにする。

---

## シナリオ 1: 字幕 SRT 入出力の往復整合・時刻検証・スタイル描画安全化（S1）

### 状況と操作の流れ
1. 制作者が以下の時刻表記を含む SRT を `import_cues_from_srt` へ渡す:
   - 上限超過時刻: `1193:02:47,296 --> 1193:02:48,000` および `9999:00:00,000 --> 9999:00:05,000`
   - 先頭 `+` 符号付き時刻: `+00:00:01,000 --> 00:00:02,000`、`00:+00:01,000 --> 00:00:02,000`、`00:00:+01,000 --> 00:00:02,000`
   - 境界有効時刻: `1193:02:47,294 --> 1193:02:47,295`（`u32::MAX - 1 .. u32::MAX`）
2. 内部に空行・空白のみ行・CRLF 混在を含む複数行本文（`"一行目\r\n   \r\n\n二行目\t\r\n\u{3000}\r\n三行目"`）を持つ `SubtitleCue` を `export_cues_to_srt` で書き出し、そのまま `import_cues_from_srt` で再読み込みする。
3. 未検証の `SubtitleStyle` に非有限値（`NaN`, `+Inf`, `-Inf`）を `offset_x` / `offset_y` / `outline_width` / `background_opacity` / `letter_spacing` として設定し、および異常・省略形の色指定（`"###ff0000"`, `"0x0x00ff00"`, `"0X00ff00"`, `"#f0a"`, `"#FFF"`）を設定して `build_subtitle_overlay_svg` を呼ぶ。
4. 日本語の NFD 結合濁点（`"か\u{3099}"`）・肌色修飾子付き絵文字（`"👍🏽"`）・ZWJ 家族絵文字（`"👨‍👩‍👧"`）・国旗絵文字（`"🇯🇵"`）・連続国旗（`"🇯🇵🇺🇸"`）に対して `split_typewriter_graphemes` を呼ぶ。
5. `resolve_typewriter_visible_count_for_total` を大きな語数と `elapsed_ms = u32::MAX` で呼ぶ。

### 期待する結果
- 上限超過時刻および先頭 `+` 符号付き時刻はすべて `Err(TimelineError::InvalidSpec(_))` で明確に拒否され、境界有効時刻（`u32::MAX - 1 .. u32::MAX`）は受理される。
- `export_cues_to_srt` は内部の CRLF/CR を LF へ統一し、空白のみ行を除去して出力する。そのため `import_cues_from_srt` による再読み込みが 1 件のまま成功し、本文の各行が欠落せず順序通りに保たれる（元の空行付き本文と無関係に分裂・失敗しない）。
- 非有限なスタイル値を含む SVG 出力には `"NaN"` や `"inf"` が一切現れず、有限な座標・線幅・不透明度が維持される。
- 色指定の正規化は、重複プレフィックス（`"###ff0000"`, `"0x0x00ff00"`）を既定色へフォールバックし、単一の `"#"` / `"0x"` / `"0X"` と 3 桁短縮（`"#f0a"` → `"#ff00aa"`, `"#FFF"` → `"#FFFFFF"`）を正しく扱う。
- `split_typewriter_graphemes` は NFD 濁点・肌色修飾子・ZWJ 家族絵文字・各国旗絵文字（`"🇯🇵"` は 1 要素、`"🇯🇵🇺🇸"` は 2 要素）をそれぞれ 1 つの視覚文字として分割せず保持する。
- `resolve_typewriter_visible_count_for_total` はオーバーフローやパニックせず `0..=total_graphemes` の範囲に収まる決定的な値を返す。

---

## シナリオ 2: カラオケ歌詞字幕の時刻単調性・文字クラスタ・非有限防御・合成境界（S2）

### 状況と操作の流れ
1. 制作者が `start_ms = u32::MAX, end_ms = u32::MAX` の `SubtitleCue` に対して `playhead_ms = u32::MAX`（および `u32::MAX - 10`）で `evaluate_karaoke_cue_state` を呼ぶ。
2. 非常に短い表示時間（例: `start_ms = 1000, end_ms = 1002`、および `start_ms = u32::MAX - 1, end_ms = u32::MAX`）に 6 個以上の語・文字を含む字幕へ `tokenize_subtitle_for_karaoke` を `Word` / `Char` / `Sweep` の各モードで呼ぶ。
3. `KaraokeMode::Char` で NFD 日本語（`"か\u{3099}んばろう"`）・ZWJ 家族絵文字（`"👨‍👩‍👧"`）・肌色修飾子（`"👍🏽"`）・異体字セレクタ（`"❤\u{FE0F}"`）・国旗絵文字（`"🇯🇵"`）を `tokenize_subtitle_for_karaoke` へ渡す。
4. `KaraokeSubtitleSpec` の `active_scale` / `unreached_opacity` / `active_pill_opacity` / `letter_spacing_em` と `SubtitleStyle` の `offset_x` / `offset_y` / `outline_width` / `background_opacity` / `letter_spacing` に `NaN`・`+Inf`・`-Inf` を入れ、`active_highlight_color` / `active_pill_color` 等に重複 `#`（`"###00ff00"`）を入れた状態で、`Off` / `Word` / `Char` / `Sweep` の各モードの `build_karaoke_subtitle_svg_with_font` および `build_karaoke_sweep_render_plan` を呼ぶ。
5. `composite_karaoke_sweep_frame_rgba` を以下の異常条件で呼ぶ:
   - `base_rgba`・`highlight_rgba`・`out_rgba` の長さが一致しない場合
   - `width * height * 4` がスライス長より大きい場合
   - `width` または `height` が `u32::MAX` の場合
   - `lines` に `NaN` / `±Inf` / 画面外座標が含まれる場合
6. 通常の `KaraokeMode::Sweep` 2 行字幕で `0% -> 50% -> 100%` の進行合成と、正常な `Word` / `Char` の進行評価（`0% -> 中間 -> 100%`）を実行する。
7. 非有限・ゼロ・負・極大（`NaN`, `+Inf`, `-Inf`, `0.0`, `-5.0`, `1e308`）を含む `custom_token_weights` を渡す。

### 期待する結果
- `start_ms == u32::MAX` の `evaluate_karaoke_cue_state` は `cue_progress` が有限（`NaN` でない）であり、`0.0..=1.0` の範囲に収まる。
- 短時間多トークンの `tokenize_subtitle_for_karaoke` は全トークンで `start_ms >= cue.start_ms`、`end_ms <= cue.end_ms`、`start_ms <= end_ms`、かつ隣接トークン間で `prev.start_ms <= next.start_ms` を厳密に満たし、時刻逆転や上限超過が一切起きない。
- `Char` モードのトークン分割は結合濁点・異体字セレクタ・肌色修飾子・ZWJ 絵文字・国旗絵文字を分裂させない（孤立結合文字や裸の `\u{200D}` がトークンに現れない）。
- 全 4 モードの SVG 生成出力およびスイープ計画に `"NaN"` や `"inf"` が一切含まれず、重複 `#` 色指定は既定色へフォールバックされる。
- `composite_karaoke_sweep_frame_rgba` は異常サイズ・オーバーフロー・非有限行座標のいずれでもパニックせず安全に完了し、正常な 2 行スイープでは `0%` がベース色、`100%` がハイライト色、中間時刻が単調に左から右へ切り替わる。
- 異常な `custom_token_weights` でも全トークン重みが有限かつ正（`0.1..=20.0` または既定文字重み）になり、進行と終了時刻が保証される。

---

## シナリオ 3: 拍検出の最小拍間隔契約・非有限防御・目印の拍番号検証（S3）

### 状況と操作の流れ
1. クリーンな 60 BPM（1000ms 間隔）の打楽器トラックを合成し、`BeatDetectionOptions { min_beat_interval_ms: 1000, .. }` を指定して `estimate_beats_from_mono_pcm` を呼ぶ。
2. クリーンな 120 BPM トラックを合成し、`BeatDetectionOptions { min_beat_interval_ms: 1200, .. }` および `1500`・`2000` を指定して `estimate_beats_from_mono_pcm` を呼ぶ。
3. 以下の極端・異常 PCM 入力に対して `estimate_beats_from_mono_pcm` を呼ぶ:
   - `sample_rate = 0`
   - `sample_rate = 1` および `sample_rate = u32::MAX`
   - 空バッファ、極短バッファ（3 サンプル）、完全無音、一定 DC オフセット（`vec![0.5; 22050 * 4]`）、単一インパルス
   - `BeatDetectionOptions` の `sensitivity` が `NaN` / `+Inf` / `-Inf` / `0.0` / `10.1`、`min_beat_interval_ms` が `79` / `2001`、`max_duration_ms` が `Some(0)`
4. `TimelineMarker` に対して以下を `validate()` で検証する:
   - `beat_in_bar = Some(0)`（不正な 0 拍目）
   - `beat_in_bar = Some(1)`・`Some(4)`・`None`（正当値／レガシー互換）
   - 空白のみの `id`、不正な `color_hex`
5. 既存の `beat_detection_nonfinite_pcm_779_scenarios` および `beat_detection_409_scenarios` を回帰確認する。

### 期待する結果
- `min_beat_interval_ms: 1000` の 60 BPM トラックでは、これまで `search_hi <= lag_min` で 0 件になっていた不具合が解消され、有限な `~60 BPM`（誤差 ±2 BPM 以内）と拍時刻列が正しく返る。
- `min_beat_interval_ms > 1000`（`1200`, `1500`, `2000`）では、最小拍間隔制約に違反する 60 BPM（1000ms 間隔）の拍を返さず、空結果（`estimated_bpm == 0.0`, `beat_times_ms.is_empty()`）を返す。
- `sample_rate = 0` および不正な `BeatDetectionOptions` は `Err(TimelineError::InvalidSpec(_))` を返す。
- 極端サンプルレート・空・極短・無音・DC・単一インパルスはパニックせず、`estimated_bpm` が有限（`0.0`）かつ拍時刻が空配列になる。
- `TimelineMarker::validate()` は `beat_in_bar == Some(0)`、空白 `id`、不正 `color_hex` を `Err(TimelineError::InvalidSpec(_))` で拒否し、`beat_in_bar` が `Some(1)` / `Some(4)` / `None` の有効マーカーを受理する。
- 既存の `beat_detection_nonfinite_pcm_779_scenarios` および `beat_detection_409_scenarios` が引き続き全件通過する。
