# 利用者シナリオ: 音声ミックス計算・書き出しエンコード・音量検証の極端値／不正設定防御

- 関連 Issue: #1205
- 対象種別: CLI / ライブラリ呼び出し（音声ミックス計算および動画書き出しエンコード・ラウドネス検証のドメイン処理）

## 背景・目的

映像・音響担当者が外部連携や手編集データ、あるいは破損した測定結果を含むプロジェクトで音声ミックス計算・動画書き出し設定の検証・ラウドネス目標達成判定を行う場面において、以下の不具合・すり抜けが発生しうる。

1. 音声ミックス計算で、負のゼロ（`-0.0`）がそのまま出力サンプルへ残りうる。またステートフルな音声処理やマスター後処理（`master_voice_cleanup`）で非有限値（`NaN` / `±Inf`）や `-0.0` が混入すると、以降が永久無音化したり非有限サンプル・`-0.0` が出力へ漏れたりする。さらにゼロ長クリップや空クエリ窓（`frame_count == 0`）が `clips_overlapping_window` の重複判定に含まれたり、開始・終了時刻が逆転したダッキング区間が立ち上がり／立ち下がり減衰を生んだり、`u64::MAX` 付近の開始フレーム加算がオーバーフローしたり、`SHAU` バイナリパケットでサンプルレート 0・非有限／負ピーク・非有限 PCM サンプルが復号を通過したりする。
2. 書き出しエンコード設定とラウドネス判定で、UI プリセットキー解析（`parse_preset_key`）が `trim()` 前の制御文字（`\t`・`\n`・`\r`・`\x0b`・`\x0c`・`\u{0085}` など）や行・段落区切り（`\u{2028}`・`\u{2029}`）、非 ASCII 空白（`\u{00a0}`・`\u{3000}` など）を通過させてしまう。また `validate()` を経ない直接 `resolve()` / `resolve_rational()` 呼び出し時に、範囲外の `crf` / `video_bitrate_kbps`、非有限値・`-0.0`・範囲外のラウドネス目標、非有限・非正の `source_fps`、直接構築された異常な `RationalFps` が `ResolvedVideoEncoding` / `FrameRatePlan` にそのまま残り、`AppliedLoudness::normalized` では目標値（`target`）側に `NaN` や `+Inf` / `-Inf` が入ると、誤合格（例: `+Inf dBTP` 目標で過大ピークを合格扱い）や誤った未達案内（「真のピークを優先したため」）が発生する。

本シナリオでは、上記すべての境界・異常入力に対してパニック・非有限出力・`-0.0` 漏れ・誤合格・誤未達・順序ゆらぎを起こさないこと、かつ既存契約（#1009 / #1116 / #797 / #882 / `ExportQuality::KEYS`）および通常入力のベースラインハッシュが完全一致することを外部観測可能な条件として検証する。

> スコープ注記: Issue #1205 のクローズ条件に含まれる「異常な解像度（`width` / `height`）」の検証は本 PR の 4 ファイルスコープ（`audio_mix.rs` / `export_encoding.rs`）外である `VideoExportSpec` / `render_plan.rs` に属するため、本シナリオでは扱わない（既存検証をそのまま維持）。

## シナリオ手順と期待結果

### シナリオ 1: 音声ミックスの `-0.0` 正規化・逆転区間・ゼロ長／空窓重複・`u64::MAX` 境界防御

1. `sanitize_f32` / `sanitize_f64` 相当の経路を通る音声ミックス計算へ、`-0.0` サンプル・`NaN`・`+Inf`・`-Inf` を含む入力、ステートフル DSP を有効にしたクリップ（ウォームアップ区間および本処理区間に非有限サンプルを含む）、および `master_voice_cleanup` を有効にしたプランを渡す。
2. 開始時刻より終了時刻が小さいダッキング区間（`start_ms > end_ms`）の立ち上がり・保持・立ち下がり相当時刻で `ducking_window_linear_gain` を評価する。
3. 尺が 0（かつ空間残響テイル 0）のクリップを含む `AudioMixPlan` で `clips_overlapping_window` を呼び出し、さらに通常クリップを跨ぐ空クエリ窓（例: `clip = [0, 100)`, `start_frame = 50`, `frame_count = 0`）でも `clips_overlapping_window` を呼び出す。
4. `start_frame` を `u64::MAX - 4`、`frame_count` を `8` とし、`start_sample_override` を含む重複クリップおよびダッキング区間付きのトラックに対して `mix_audio_window` を実行する。
5. `SHAU` バイナリパケットにサンプルレート 0・負または非有限のヘッダピーク値・`-0.0` のヘッダピーク値／PCM サンプル・非有限の PCM サンプル・`u32::MAX` 相当のオーバーフロー長・`channels == 0`・切り詰めパケット・余剰末尾バイト付き正常パケットを与えて `decode_audio_chunk_binary` を実行する。
6. **期待結果（変更後）**:
   - `mix_audio_window` の出力サンプルおよびピーク値に非有限値と `-0.0`（`to_bits() == 0x8000_0000`）が一切残らない。
   - ステートフル DSP（ウォームアップ区間および本処理区間）に非有限サンプルが混入しても内部状態が毒化されず、後続の正常音声が有限値かつ非ゼロで出力される。
   - `master_voice_cleanup` 有効時も、最終出力サンプル（バッファ本体への書き戻しを含む）とピーク値がともに有限かつ `-0.0` ゼロである。
   - 逆転ダッキング区間（`end_ms < start_ms`）は全時刻で `1.0` を返し、不要な減衰を生まない。
   - ゼロ長クリップ（残響テイルなし）および空クエリ窓（`frame_count == 0`）は `clips_overlapping_window` の結果に含まれない（空ベクタ）。
   - `start_frame = u64::MAX - 4` 付近でもパニック・桁あふれせず、`start_sample_override` 付き重複クリップとダッキング時刻計算が飽和加算で安全に完了する。
   - 不正な `SHAU` パケット（`sample_rate == 0`、`channels == 0`、負／非有限ヘッダピーク、非有限 PCM サンプル、サイズ計算オーバーフロー、切り詰め）はすべて `None` で拒否される。有効な有限パケット内の `-0.0` ヘッダピーク値・`-0.0` PCM サンプルは `+0.0` へ正規化されて受理され、余剰末尾バイト付き正常パケットは既存互換どおり先頭 `payload_end` までを復号して受理される。

### シナリオ 2: 大量区間・重複 ID・通常入力ベースラインハッシュの一致

1. 多数の重複ダッキング区間（320 区間）や同一 `clip_id`・同一 `track_id` を含む `AudioMixPlan` を `mix_audio_window` に渡す。
2. 正常な有限値のステレオ正弦波（`#1009`・`#1116` 契約入力と同等、および本シナリオ独自のパン・フェード・ダッキング合成入力）を実行し、出力サンプル列の FNV-1a 64bit ハッシュと各ピーク値を検証する。
3. **期待結果**:
   - 大量区間でもパニック・非有限出力・無音崩壊を起こさない。
   - 同一 `clip_id` / 同一 `track_id` が重複していてもパニックせず、欠落・上書きなく決定的に合算される（単一時の 2 倍相当の振幅・ピークが観測される）。
   - 既存の `#1009` ベースラインハッシュ（`0x3838_5a2f_787b_4705`）および `#1116` ベースラインハッシュ（`0xef63_9670_2d33_6d57`）が完全一致し、新規固定する通常入力ベースラインハッシュ（`origin/main` 採取値）も完全一致する。

### シナリオ 3: エンコード規格・プリセットキーの厳格な文字列衛生と境界値防御

1. `ExportQuality::parse_preset_key` に対し、正常キー（`"draft"`, `"balanced"`, `"social_high"`, `"master"`, `"lightweight"`, `"standard"`, `"sns_standard"`, `"high"`, 大文字・前後 ASCII 半角スペース付き）と、不正文字入りキー（`\t`, `\n`, `\r`, `\x0b`, `\x0c`, `\0`, `\x7f`, `\u{0085}`, `\u{2028}`, `\u{2029}`, `\u{feff}`, `\u{00a0}`, `\u{3000}`, `\u{200b}` を前後または途中に含む文字列）を入力する。
2. `ExportQuality::parse_key`・`EncoderSpeed::parse_key`・`FrameRateMode::parse_key`・`LoudnessPreset::parse_key` に対しても同様の不正文字入り文字列を入力する。
3. `VideoEncodingSettings::validate` に対し、`crf`（0 / 51 / 52）、`video_bitrate_kbps`（99 / 100 / 200_000 / 200_001 / `u32::MAX`）、`loudness_target_lufs`（`-70.01` / `-70.0` / `-5.0` / `-4.99` / `NaN` / `±Inf` / `-0.0`）、`true_peak_dbtp`（`-9.01` / `-9.0` / `0.0` / `-0.0` / `0.01` / `NaN` / `±Inf`）、`range_start_ms` / `range_end_ms`（逆転・同値・`u32::MAX`）を検証する。
4. `validate()` を経ない `resolve()` / `resolve_rational()` 呼び出しに、以下を渡す。
   - 範囲外の `crf: Some(99)` および `video_bitrate_kbps: Some(0)` / `Some(u32::MAX)`。
   - `loudness: Off` かつ `loudness_target_lufs: Some(NaN)`、`loudness: Social` かつ `loudness_target_lufs: Some(±Inf)` / `Some(-999.0)` / `Some(999.0)`、および `true_peak_dbtp: Some(-0.0)` / `Some(NaN)` / `Some(10.0)` / `Some(-99.0)`。
   - `source_fps`: `NaN` / `±Inf` / `0.0` / `-0.0` / `-24.0` および正の有限範囲外（`0.5` / `240.1` / `1000.0`）。
   - `requested_fps = 0` および `RationalFps { num: 0, den: 0 }` / `RationalFps { num: 1000, den: 1 }` のような直接構築異常値。
5. **期待結果（変更後）**:
   - `parse_preset_key` は正常キーと前後 ASCII 半角スペースのみを許可し、制御文字・C1・`U+2028`・`U+2029`・`U+FEFF`・非 ASCII 空白を前後または途中に含む文字列をすべて `None` で拒否する。
   - 各 `parse_key` も同様に不正文字入り文字列をすべて `None` で拒否する。`ExportQuality::KEYS` の定義は既存 CLI スキーマ契約維持のため変更しない。
   - `validate()` は許容端（`true_peak_dbtp = Some(-0.0)` を含む — 上限 `0.0` と数値上等しいため受理し、`resolve()` で `+0.0` に正規化する）を受け入れ、境界外（`loudness_target_lufs = Some(-0.0)` を含む）・非有限値・逆転または同値の書き出し区間を `Err(TimelineError::InvalidSpec(_))` で拒否する。
   - `resolve()` / `resolve_rational()` の結果において、
     - `crf` は `0..=51`、`video_bitrate_kbps` は `100..=200_000` へクランプされる。
     - `loudness_target()` は、`loudness == Off` であっても数値上書き指定があれば `LoudnessPreset::Social` を土台に `Some(...)` を返し、非有限の上書き値は土台値（`base`）へフォールバック、有限の範囲外値は仕様範囲（`[-70.0, -5.0]` / `[-9.0, 0.0]`）へクランプ、`-0.0` は `+0.0` へ正規化される。
     - `frame_rate.source_fps` は、非有限・`<= 0.0`・`-0.0` のとき `None` となり、正の有限範囲外（`0.5` / `240.1` / `1000.0`）はフレームレート切替には採用せず（補足 `note` 付きで作品レート維持）、有限値のまま保持される。
     - `requested_fps = 0` および異常な直接構築 `RationalFps` は安全な範囲（`1..=240 fps`、`den >= 1`）へ正規化される。

### シナリオ 4: ラウドネス目標・計測値の非有限・`-0.0`・極端値における誤合格／誤未達ゼロ

1. `AppliedLoudness::normalized` に対し、以下の全組み合わせを入力する。
   - 正常な目標・正常な実測（目標達成ちょうど境界 `-15.0 LUFS / -1.0 dBTP`、未達 `-16.5 LUFS / -1.0 dBTP`、ピーク超過 `-14.0 LUFS / -0.5 dBTP`）。
   - 実測側（`output_measurement`）が `NaN` / `+Inf` / `-Inf` または `Err`（`#797` 契約）。
   - 目標側（`target`）の `integrated_lufs` / `true_peak_dbtp` / `loudness_range_lu` のいずれかが `NaN` / `+Inf` / `-Inf`（特に `+Inf dBTP` 目標と過大ピーク実測 `+50 dBTP` の組み合わせ）。
   - 実測側が非有限／`Err` **かつ** 目標側も非有限の組み合わせ。
   - `target`・`measured_before`・`measured_output` の各フィールドに `-0.0` を含む入力。
   - 有限値の極端差（例: `out.integrated_lufs = f64::MAX`, `target.integrated_lufs = -f64::MAX` で差分が `+Inf` になる入力）。
2. `AppliedLoudness::skipped` にも `-0.0` を含む `target` / `measured_before`、および `#882` 互換の `-inf` を含む無音 `measured_before` を渡し、結果フィールドのビット表現を確認する。
3. **期待結果（変更後）**:
   - 実測側が非有限または `Err` のときは、目標側の非有限有無にかかわらず `#797` 契約どおり `measured_output == None`, `target_reached == None`, `note` は `"書き出したファイルの音の大きさを測れませんでした:"` で始まる。
   - 実測側が有限で目標側が非有限のときは、`measured_output == Some(正規化済み実測)` を保持しつつ誤合格・誤未達（`Some(true)` / `Some(false)`）にせず `target_reached == None` とし、`note` は `"ラウドネス目標に非有限値が含まれているため判定できませんでした"` とする（`target` 自体は `-0.0` のみ `+0.0` 正規化して保持）。
   - 有限値間の差分がオーバーフローして非有限になった場合は誤合格にせず `target_reached == Some(false)`、`note` は `"真のピークを優先したため"` で始まる。
   - 返却された `AppliedLoudness` の全有限数値フィールドに `-0.0` ビットが残らない。
   - `AppliedLoudness::skipped` は `-0.0` を `+0.0` へ正規化する一方で、`#882` 互換の `-inf` は拒否・`0.0` 置換せずそのまま保持する。
   - 通常の達成分（`Some(true)`, `note == None`）および未達分（`Some(false)`, `note` が `"真のピークを優先したため"` で始まる）は既存契約と完全一致する。

## 検証方針（CLI / 端末実出力）

- 本変更はドメイン処理の堅牢化であり画面 UI の変更はないため、GUI スクリーンショットの代わりに **本物の端末（`Terminal.app`）** で対象シナリオテストとベースライン一致確認コマンドを実行し、変更前の異常挙動（赤確認）および変更後の全項目通過を赤枠・吹き出し付き画像として添付する。
- 併せて既存の関連シナリオ（`#1009`・`#1116`・`#797`・`#882`・`timeline_audio_mix_scenarios`・`sns_export_finish_scenarios` 等）、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`python3 scripts/arch-check.py` の通過を確認する。
