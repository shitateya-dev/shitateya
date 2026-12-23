# 利用者シナリオ: 定型編集レシピ生成と音声信号処理ドメインの境界・文字列衛生・数値安全性強化（Issue #1197）

本書は Issue #1197 の利用者体験・境界条件・外部観測結果を定義し、自動化シナリオテスト（`crates/shitateya-core/tests/recipes_audiodsp_qa_1197_scenarios.rs`）および実装前後の独立レビューの正本とする。

> 既存の検証（`agent_batch_scenarios.rs`・`agent_bridge_engine_qa_901_scenarios.rs`・`audio_dsp_scenarios.rs`・`audio_dsp_engine_qa_769_scenarios.rs`・`audio_mix_nan_guard_1009_scenarios.rs`）で網羅済みの観点は再定義せず、今回の精査で特定した実欠陥・境界保護欠落と既存正常出力の非退行に絞る。

---

## 登場人物と目的

- **定型編集レシピを取得・検証して自動編集を組み立てる AI エージェント／制作者**、および **イコライザー・ダイナミクス・音量計測・オートメーションで音声仕上げを行う音響担当者**。
- **目的**:
  1. 定型編集レシピの分類キー解析およびレシピ構造・キャンバス・引数検証に、空・空白のみ・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}`・非 ASCII 空白・極端な解像度/FPS/尺/フォントサイズ/座標・`NaN`/`±Inf`/`-0.0`・整数オーバーフロー・重複 ID/ステップ順が混入しても、すり抜けやパニックを起こさず決定的に拒否・管理できること。
  2. 音声信号処理ドメイン（6 バンド EQ 有効判定・範囲検証・オートメーション補間・dB 変換・PCM 解析）に、非有限値・`-0.0`・極小ナイキスト周波数・逆転検証範囲・超巨大値・空/端数/極端チャンネル/サンプルレート 0 バッファが混入しても、無音化・オーバーフロー・符号ビット汚染・非単調な異常 dB 値・パニックを起こさず安全に処理または拒否できること。
  3. 通常の定型編集レシピ出力、全 6 種の内蔵音声 DSP プリセットのフィルタチェーン、EQ 周波数応答、通常音声 PCM 解析、通常オートメーション補間が変更前（`origin/main`）と一致し退行しないこと。

---

## シナリオ 1: 定型編集レシピ分類キーの文字列衛生（`EditingRecipeCategory::parse_key`）

1. **既存正常入力・無効入力の維持**:
   - `" Photo "`・`"TIMELINE"`・`"Audio"`・`" subtitle\n"`・`"photo"`・`"  timeline\r\n"` は従来どおり対応する `Some(EditingRecipeCategory)` を返すこと。
   - `""`・`"   "`・`"写真"`・`"subtitles"`・`"🎬"` は従来どおり `None` を返すこと。
2. **不可視文字・非 ASCII 空白・制御文字・途中空白の拒否**:
   - 行/段落区切り文字を含む `"photo\u{2028}"`・`"\u{2029}timeline"`・`"\u{2028}"` は `None` を返すこと（`str::trim()` による暗黙受理を防ぐ）。
   - BOM を含む `"\u{feff}photo"`・`"photo\u{feff}"`・`"\u{feff}"` は `None` を返すこと。
   - 非 ASCII 空白を含む `"\u{00a0}audio\u{00a0}"`・`"\u{3000}subtitle\u{3000}"` は `None` を返すこと。
   - 標準 ASCII 改行・タブ以外の制御文字を含む `"\0photo"`・`"ph\x07oto"`・`"\x0bphoto"`・`"\x0cphoto"` は `None` を返すこと。
   - 語中に空白を含む `"ph oto"`・`"sub\ttitle"`・`"au\ndio"` は `None` を返すこと。

---

## シナリオ 2: 定型編集レシピの構造・キャンバス・引数検証と通常出力一致

デシリアライズ由来や外部から受け取った `EditingRecipe` / `RecipeCanvasPreset` を安全に検証するためのドメイン検証契約（`RecipeCanvasPreset::validate`・`EditingRecipe::validate`・`validate_editing_recipes_catalog`）を定義する。

1. **キャンバス解像度・FPS 境界と整数オーバーフロー防止（`RecipeCanvasPreset::validate`）**:
   - `width == 0`・`height == 0`・`fps == 0` を `Err(AgentBridgeError::InvalidRequest(_))` で拒否すること。
   - `width > 16_384`・`height > 16_384`・`fps > 240` を拒否すること。
   - `checked_mul` を用いて画素数オーバーフロー・上限超過（例: `u32::MAX x 2`、`16_384 x 16_384` が上限 `16_384 * 8_640` を超過）を拒否すること。
   - 境界上の正当値（`1x1 @ 1`・`1920x1080 @ 30`・`1080x1920 @ 60`・`16_384x8_640 @ 240`）は `Ok(())` を返すこと。
2. **文字列衛生・ステップ順序・JSON 引数検証（`EditingRecipe::validate`）**:
   - `id`・`title`・`summary`・`tips[]`・`steps[].tool`・`steps[].purpose` の空・空白のみ・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を拒否すること。識別子（`id`・`steps[].tool`）は前後空白および非 ASCII 空白も拒否すること。
   - `steps` が空、`order == 0`、重複 `order`、または単調増加でない `order`（例: `[1, 3, 2]`）を拒否すること。
   - `steps[].sample_arguments` が JSON オブジェクト以外（配列・文字列・数値・null 等）の場合に拒否すること。
   - `sample_arguments` 内のオブジェクトキーは空・空白・制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を拒否し、文字列値は制御文字・`\u{2028}`・`\u{2029}`・`\u{feff}` を拒否すること（ただし複数行 SRT 形式が必要な `"srt"` キーに限り `\n`・`\r` を許可し、`\0`・`\x07`・`\u{2028}`・`\u{2029}`・`\u{feff}` は引き続き拒否する）。
   - `sample_arguments` 内の数値に非有限値（`serde_json::Number` 上で `!is_finite()` の場合）または負のゼロ `-0.0`（`to_bits() == (-0.0_f64).to_bits()`）が含まれる場合に拒否すること。
   - 既知の数値引数（ネストされた `style` 等を含む）が極端値・不正範囲の場合に拒否すること:
     - `width` / `height`: `1..=16_384`（同一オブジェクトに両方ある場合は `checked_mul` で画素数 `<= 16_384 * 8_640` も検証）
     - `fps`: `1..=240`
     - `duration_ms` / `default_image_duration_ms`: `1..=86_400_000`
     - `start_ms` / `end_ms` / `time_ms` / `source_in_ms`: `0..=86_400_000`（同一オブジェクトに `start_ms` と `end_ms` がある場合は `end_ms > start_ms`）
     - `font_size`: `(0.0, 2_000.0]`
     - `opacity` / `background_opacity` / `intensity`: `[0.0, 1.0]`
     - `offset_x` / `offset_y` / `pan_x` / `pan_y`: `[-16_384.0, 16_384.0]`
     - `scale_x` / `scale_y` / `zoom`: `(0.0, 100.0]`
3. **カタログ重複 ID 検証（`validate_editing_recipes_catalog`）と通常 5 レシピ出力一致**:
   - カタログ内に同一 `id` のレシピが重複する場合に `Err` で拒否すること。
   - `build_editing_recipes()` が返す標準 5 レシピすべてが `validate_editing_recipes_catalog` および個別 `validate()` を通過し、出力順序が決定的（全件一意 ID・`order` は 1 始まり連番・`create_project` ステップの解像度/FPS が `recommended_canvas` と一致）であり、JSON シリアライズの FNV-1a ハッシュが変更前（`origin/main`）と完全一致すること。

---

## シナリオ 3: 音声信号処理ドメインの EQ 有効判定・極小ナイキスト／逆転範囲防御

1. **非有限・非正パラメータに対する `EqBand::is_effective()` 保護**:
   - `HighPass` であっても `frequency_hz` が `NaN`・`±Inf`・`0.0`・`-0.0`・負値、`q` が `NaN`・`±Inf`・`0.0`・`-0.0`・負値、または `gain_db` が `NaN`・`±Inf` の場合は `false` を返すこと。
   - `LowShelf`・`Peak`・`HighShelf` において `gain_db` が `±Inf`・`NaN`、または `frequency_hz`・`q` が非有限・非正の場合は `false` を返すこと。
   - 通常の有効な `HighPass` および `|gain_db| > 1e-4` の有効な `LowShelf`・`Peak`・`HighShelf` は引き続き `true` を返し、無効または `|gain_db| <= 1e-4` のバンドは `false` を返すこと。
2. **極小ナイキスト周波数と範囲逆転の明示的拒否（`EqBand::validate` / `AutomationCurve::validate`）**:
   - `EqBand::validate(0, nyquist_hz)` で `nyquist_hz * 0.95 < MIN_EQ_FREQ_HZ` となる正の有限値（例: `nyquist_hz = 10.0`、`20.0`）を渡した場合、`"20..=9.5"` のような逆転範囲ではなく「ナイキスト周波数が低すぎる」旨の `Err(AudioDspError::InvalidConfig(_))` を返すこと。
   - `ParametricEq6Band::validate` および `AudioDspChain::validate` が `sample_rate_hz = 0`・`7_999`・`192_001`・`u32::MAX` を引き続き拒否すること。
   - `AutomationCurve::validate` が非有限または逆転した境界（`min_val > max_val`・`min_val = NaN`・`max_val = INFINITY`）を `Err(AudioDspError::InvalidConfig(_))` で拒否すること。
   - `CompressorConfig`・`LimiterConfig`・`NoiseGateConfig`・`NoiseReductionConfig`・`ReverbConfig`・`DelayConfig`・`PitchTimeConfig`・`AudioDspChain` の `NaN`・`±Inf`・範囲外拒否および境界値許容が引き続き保たれること。

---

## シナリオ 4: オートメーション補間のオーバーフロー・`-0.0` 保護、PCM 解析の dB 上限・破損バッファ安全性、および通常出力一致

1. **オートメーション補間のオーバーフロー回避・`-0.0` 正規化・端点正確性（`AutomationCurve::evaluate_at_ms`）**:
   - 大振幅有限端点 `[0 ms: -1e308, 1000 ms: +1e308]` の中点 `500 ms` 評価が、`b - a` のオーバーフローによる偽の `None` にならず `Some(0.0)`（正零 `0.0_f64.to_bits()`）を返すこと。
   - 単一点 `[0 ms: -0.0]`、クランプ端点、および補間結果がゼロになる入力 `[0 ms: -0.0, 1000 ms: -0.0]`（`500 ms`）のいずれも `to_bits() == 0.0_f64.to_bits()` の正零 `+0.0` を返すこと。
   - 端点一致（`time_ms == a.time_ms` / `b.time_ms`）および同値端点（`a.value == b.value`）で浮動小数点丸めドリフトを起こさず正確な端点値を返すこと。
   - 極端な `u64` 時刻（`0`・`u64::MAX / 2`・`u64::MAX`）でパニック・オーバーフローせず有限値を返すこと。
   - 未整列・重複時刻・一部/全部 `NaN`/`±Inf` の既存フォールバック契約が退行しないこと。
2. **PCM 解析の dB 単調上限と破損/極端バッファ安全性（`analyze_pcm_signal`）**:
   - 内部の `linear_to_db` が `[-120.0, 120.0]` dB に単調クランプされること（外部観測として、超巨大有限サンプル `[1e20_f32; 4096]` および `[f32::MAX; 4096]` を `analyze_pcm_signal` に渡した際、`rms_db`・`peak_db`・`left_rms_db`・`right_rms_db` がすべて有限かつ `<= 120.0` dB に収まり、`400.0` や `770.68` のような天井超過値を返さないこと）。
   - 空バッファ `&[]`、`sample_rate_hz = 0`、`channels = 0`、`channels = usize::MAX`、端数チャンネル長（ステレオで `4097` サンプル）、`[-0.0_f32; 4096]`、`NaN`/`±Inf`/`-0.0`/正常値の混在入力で、パニック・非有限値・`[-120.0, 120.0]` 外の dB 値が発生しないこと。
   - 内部ヘルパ `db_to_linear` についても、`NaN`/`-Inf` は `0.0`、`+Inf` およびオーバーフロー（例: `10_000.0` dB）は無音 `0.0` に落ちず `+120.0 dB` 相当の有限上限 `1_000_000.0` へ飽和する防御を維持する（`[-120.0, 120.0]` の通常範囲は不変）。
3. **通常音声処理・解析出力の完全一致（ベースライン照合）**:
   - 内蔵全 6 プリセット（`builtin_audio_dsp_presets()`）に対する `build_ffmpeg_audio_filter_chain()` の出力ハッシュが変更前（`origin/main`）と完全一致すること。
   - `VoiceClarity` / `Podcast` プリセットの `compute_eq_frequency_response()`（48 kHz・`standard_log_frequency_grid(64)`）出力ハッシュが変更前と完全一致すること。
   - 通常の 440 Hz ステレオ正弦波（48 kHz）に対する `analyze_pcm_signal()` 出力ハッシュが変更前と完全一致すること。
   - 通常の多点 `AutomationCurve::evaluate_at_ms()` 評価列の出力ハッシュが変更前と完全一致すること。
