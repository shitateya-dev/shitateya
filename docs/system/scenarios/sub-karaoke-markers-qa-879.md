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
   - 上限超過時刻（乗算・加算の両経路および片側飽和を必ず踏むこと）:
     - `00:00:00,000 --> 1193:02:47,296`（`millis` 加算での `u32::MAX + 1` オーバーフロー）
     - `00:00:00,000 --> 1194:00:00,000`（`hours` 乗算でのオーバーフロー）
     - `1193:02:47,294 --> 1193:02:47,296`（`start_ms = u32::MAX - 1`, `end_ms` 飽和）
     - `00:00:00,000 --> 9999:00:00,000`（大幅超過）
   - 先頭 `+` 符号付き時刻: `+00:00:01,000 --> 00:00:02,000`、`00:+00:01,000 --> 00:00:02,000`、`00:00:+01,000 --> 00:00:02,000`
   - 境界有効時刻: `1193:02:47,294 --> 1193:02:47,295`（`u32::MAX - 1 .. u32::MAX`）
2. 内部に空行・空白のみ行・CRLF 混在を含む複数行本文（`"一行目\r\n   \r\n\n二行目\t\r\n\u{3000}\r\n三行目"`、`start_ms = 1_000, end_ms = 4_000`）を持つ `SubtitleCue` を `export_cues_to_srt` で書き出し、そのまま `import_cues_from_srt` で再読み込みする。
3. `"nan"`・`"inf"` を含まない日本語本文（例: `"字幕確認"`）の未検証 `SubtitleStyle` に非有限値（`NaN`, `+Inf`, `-Inf`）を `offset_x` / `offset_y` / `outline_width` / `background_opacity` / `letter_spacing` として設定して `build_subtitle_overlay_svg` を呼ぶ。あわせて色指定として以下を個別に渡す:
   - 重複プレフィックス（`"###ff0000"`, `"0x0x00ff00"`）を `color_hex` / `outline_color_hex` / `background_hex` に設定
   - 単一プレフィックス（`"0X12ab34"`）および 3 桁短縮（`"#f0a"`, `"#FFF"`）を設定
4. 日本語の NFD 結合濁点（`"か\u{3099}"`）・肌色修飾子付き絵文字（`"👍🏽"`）・ZWJ 家族絵文字（`"👨‍👩‍👧"`）・国旗絵文字（`"🇯🇵"`）・連続国旗（`"🇯🇵🇺🇸"`）に対して `split_typewriter_graphemes` を呼ぶ。
5. `resolve_typewriter_visible_count_for_total` を早期リターンを避ける条件（`elapsed_ms < effective_reveal_ms`）で呼ぶ:
   - 例: `total_graphemes = (1usize << 40) + 1`, `elapsed_ms = u32::MAX - 1`, `cue_duration_ms = u32::MAX`, `reveal_duration_ms = Some(u32::MAX)`

### 期待する結果
- 上限超過時刻 4 件（乗算・加算・片側飽和）および先頭 `+` 符号付き時刻 3 件はすべて `Err(TimelineError::InvalidSpec(_))` で明確に拒否され、エラー内容が時刻超過／不正表記を示すこと（`end_ms <= start_ms` による副次エラーで偽陽性にならないこと）。境界有効時刻（`u32::MAX - 1 .. u32::MAX`）は受理される。
- `export_cues_to_srt` の出力文字列に `\r` が含まれず、本文ブロック内に空行・空白のみ行が存在しないこと。再読み込み結果は 1 件で、`text == "一行目\n二行目\n三行目"`、`start_ms == 1_000`、`end_ms == 4_000` が厳密に一致すること。
- 非有限なスタイル値を含む SVG 出力には `"NaN"` / `"inf"`（大文字小文字非区別）が一切含まれず、`offset_x`/`offset_y` 非有限時も有限な `x=`/`y=` 座標が出力され、`outline_width` 非有限時は `stroke-width="NaN"` を出さず安全に線幅 `0` 相当（または有限値）になり、`background_opacity` 非有限時は背景矩形が異常な `fill-opacity` を出さないこと。
- 色指定の正規化は、重複プレフィックス時に不正色文字列（`"#ff0000"`, `"#00ff00"`）が出力に現れず、かつ各既定色（`color_hex`→`"#ffffff"`、`outline_color_hex`→`"#000000"`、`background_hex`→`"#000000"`）が出力に現れること。単一 `"0X12ab34"` → `"#12ab34"`、3 桁短縮 `"#f0a"` → `"#ff00aa"`、`"#FFF"` → `"#FFFFFF"` がそのまま出力されること。
- `split_typewriter_graphemes` は `"か\u{3099}"`→1 要素、`"👍🏽"`→1 要素、`"👨‍👩‍👧"`→1 要素、`"🇯🇵"`→1 要素、`"🇯🇵🇺🇸"`→2 要素（`["🇯🇵", "🇺🇸"]`）を返すこと。
- `resolve_typewriter_visible_count_for_total` は `u64` オーバーフローによる折り返しを起こさず、`u128` 厳密計算値（`1 + (((elapsed_ms as u128) * (total_graphemes - 1) as u128) / effective_reveal_ms as u128) as usize`）と一致すること。

---

## シナリオ 2: カラオケ歌詞字幕の時刻単調性・文字クラスタ・非有限防御・合成境界（S2）

### 状況と操作の流れ
1. 制作者が `start_ms = u32::MAX, end_ms = u32::MAX` の `SubtitleCue`（複数トークン本文）に対して `playhead_ms = u32::MAX` および `u32::MAX - 10` で `evaluate_karaoke_cue_state` を呼ぶ。
2. 非常に短い表示時間（例: `start_ms = 1000, end_ms = 1002`、および `start_ms = u32::MAX - 1, end_ms = u32::MAX`）に 6 個以上の語・文字を含む字幕へ `tokenize_subtitle_for_karaoke` を `Word` / `Char` / `Sweep` の各モードで呼ぶ。
3. `KaraokeMode::Char` で以下の入力を `tokenize_subtitle_for_karaoke` へ渡す:
   - `"🇯🇵"`、`"🇯🇵🇺🇸"`、`"👨‍👩‍👧"`、`"👍🏽"`、`"❤\u{FE0F}"`、`"か\u{3099}んばろう"`
4. `"nan"`・`"inf"` を含まない日本語 3 語以上の本文（例: `"今日|も|晴れた"`）で、`KaraokeSubtitleSpec` の `active_scale` / `unreached_opacity` / `active_pill_opacity` / `letter_spacing_em` と `SubtitleStyle` の `offset_x` / `offset_y` / `outline_width` / `background_opacity` / `letter_spacing` に `NaN`・`+Inf`・`-Inf` を入れ、さらに `active_highlight_color`・`active_pill_color`・`passed_color` に重複 `#`（`"###00ff00"` / `"###ff0000"`）を入れた状態で、`Off` / `Word` / `Char` / `Sweep` の各モードの `build_karaoke_subtitle_svg_with_font`（**`time_ms` はキュー中間時刻に固定**し、`Passed`・`Active`・`Upcoming` の全分岐を通す）および `build_karaoke_sweep_render_plan` を呼ぶ。
5. `composite_karaoke_sweep_frame_rgba` を以下の異常条件で呼ぶ:
   - `base_rgba`・`highlight_rgba`・`out_rgba` のいずれかの長さが一致しない各パターン（`out_rgba` には事前センチネル値を詰めておく）
   - `width * height * 4` がスライス長より大きい場合
   - `width` または `height` が `u32::MAX` の場合（乗算オーバーフロー）
   - `lines` の `left_x` / `right_x` / `top_y` / `bottom_y` のいずれかが `NaN` / `+Inf` / `-Inf` の場合
6. 通常の `KaraokeMode::Sweep` 2 行字幕で `0%`（開始前）・1 行目中間・2 行目中間・`100%`（終了後）の進行合成を実行する。
7. 6 トークン以上の字幕（例: `"一|二|三|四|五|六"`）に `custom_token_weights = Some(&[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -5.0, 1e308])` を渡して `tokenize_subtitle_for_karaoke` を呼ぶ。

### 期待する結果
- `start_ms == u32::MAX` の `evaluate_karaoke_cue_state` は `cue_progress`・全 `token.progress`・全 `line.sweep_progress` がすべて有限（`NaN` でない）かつ `0.0..=1.0` に収まること。
- 短時間多トークンの `tokenize_subtitle_for_karaoke` は以下をすべて厳密に満たすこと:
  - `tokens[0].start_ms == cue.start_ms`
  - `tokens.last().unwrap().end_ms == cue.end_ms`
  - 全トークンで `cue.start_ms <= token.start_ms <= token.end_ms <= cue.end_ms`
  - 全隣接トークンで `prev.start_ms <= next.start_ms` かつ `prev.end_ms <= next.end_ms`
- `Char` モードのトークン分割は期待どおりのトークン数・内容となること:
  - `"🇯🇵"` → 1 件 (`["🇯🇵"]`)
  - `"🇯🇵🇺🇸"` → 2 件 (`["🇯🇵", "🇺🇸"]`)
  - `"👨‍👩‍👧"` → 1 件 (`["👨‍👩‍👧"]`)
  - `"👍🏽"` → 1 件 (`["👍🏽"]`)
  - `"❤\u{FE0F}"` → 1 件 (`["❤\u{FE0F}"]`)
  - `"か\u{3099}んばろう"` → 5 件（先頭が `"か\u{3099}"`）
- 全 4 モードの SVG 出力およびスイープ計画に `"NaN"` / `"inf"`（大文字小文字非区別）が一切含まれず、`Word`/`Char` の中間時刻 SVG に有限な `font-size`・`x`・`y`・`width`・`height` が出力されること。重複 `#` 色指定時は不正色文字列（`"#00ff00"`, `"#ff0000"`）が現れず、各既定色（`active_highlight_color`→`"#ffe436"`、`active_pill_color`→`"#2563eb"`、`passed_color`→`"#ffffff"`）が出力に現れること（`Off` では本文色/枠色/背景色、`Sweep` ではハイライト色/本文色、`Word`/`Char` ではハイライト色/ピル色/通過色が検証されること）。
- `composite_karaoke_sweep_frame_rgba` はサイズ不一致・乗算オーバーフロー時にパニックせず `out_rgba` を変更しない（部分書き込みしない）こと。非有限座標を含む行はスキップされ、`out_rgba == base_rgba` を保つこと。通常の 2 行スイープでは **1 行目・2 行目の両方**で `0%` がベース色、中間時刻が左半分ハイライト／右半分ベース、`100%` がハイライト色になること。
- 異常な `custom_token_weights` 6 種では、先頭 5 トークン（`NaN`, `+Inf`, `-Inf`, `0.0`, `-5.0`）が既定文字重み（1 文字漢字 = `1.0`）にフォールバックし、6 トークン目（`1e308`）が上限 `20.0` にクランプされること。

---

## シナリオ 3: 拍検出の最小拍間隔契約・非有限防御・目印の拍番号検証（S3）

### 状況と操作の流れ
1. クリーンな 60 BPM（1000ms 間隔）の打楽器トラックを合成し、`BeatDetectionOptions { min_beat_interval_ms: 1000, .. }` を指定して `estimate_beats_from_mono_pcm` を呼ぶ。
2. クリーンな 120 BPM トラックを合成し、`BeatDetectionOptions { min_beat_interval_ms: 1001, .. }` および `1200`・`1500`・`2000` を指定して `estimate_beats_from_mono_pcm` を呼ぶ。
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
- `min_beat_interval_ms: 1000` の 60 BPM トラックでは、有限な `~60 BPM`（誤差 ±2 BPM 以内）と複数個の拍時刻が返り、隣接する拍間隔が `~1000ms`（例: `900..=1100ms`）であること（倍テンポや早期打ち切りでないこと）。
- `min_beat_interval_ms > 1000`（境界 `1001` を含む `1001`, `1200`, `1500`, `2000`）では、最小拍間隔制約に違反する 60 BPM の拍を返さず、`estimated_bpm == 0.0` かつ `beat_times_ms`・`downbeat_times_ms`・`beat_positions_in_bar`・`bar_numbers` のすべてが空配列であること。
- `sample_rate = 0` および不正な `BeatDetectionOptions` は `Err(TimelineError::InvalidSpec(_))` を返す。
- 極端サンプルレート・空・極短・無音・DC・単一インパルスはパニックせず、`estimated_bpm == 0.0` かつ全出力配列（`beat_times_ms`, `downbeat_times_ms`, `beat_positions_in_bar`, `bar_numbers`）が空であること。
- `TimelineMarker::validate()` は `beat_in_bar == Some(0)`、空白 `id`、不正 `color_hex` を `Err(TimelineError::InvalidSpec(_))` で拒否し、`beat_in_bar` が `Some(1)` / `Some(4)` / `None` の有効マーカーを受理する。
- 既存の `beat_detection_nonfinite_pcm_779_scenarios` および `beat_detection_409_scenarios` が引き続き全件通過する。
