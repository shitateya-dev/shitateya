# 利用者シナリオ: 音声加工・色調補正ドメインの深層境界・数値安全・仕様整合 QA（Issue #1050）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**: `crates/shitateya-core/src/features/timeline/domain/audio_dsp.rs` および `crates/shitateya-core/src/features/timeline/domain/color_pipeline.rs`（関連読取のみ `advanced_color.rs`・`cube_lut.rs` および既存の音声・色調テスト群を確認し、変更は対象 2 モジュールと本シナリオ文書・専用シナリオテストの 4 ファイルに限定）。
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 対象 2 モジュールはいずれも `timeline/domain/` 配下の純粋なドメイン計算・仕様検証ロジックであり、外部 I/O・アダプタ・UI・他 feature への依存はない。
  - 洗い出した不具合・境界リスクはいずれも各関数内部のバリデーション境界（`f32` から `f64` への昇格丸めによる `MAX_ECHO_FEEDBACK` 拒否）、`is_active()` / 処理器生成時の非有限判定整合、`spatial_tail_extension_ms()` の非有限・範囲外サニタイズ整合、極大有限サンプルでのノイズゲート・コンプレッサー・リミッターのオーバーフロー／サブノーマル丸め防御、WSOLA 窓サイズ計算の飽和乗算、単調エルミート補間・ボックスブラー・HSL 色相ラップの防御に閉じており、ファイル分割・層移動・公開契約変更を伴わない。
  - 既存の公開 API・`.sht` シリアライズ互換・既存テスト（`audio_dsp*` / `color*` / `cube_lut*`）はすべて維持する。
  - **読み取り専用の別観察（本 PR スコープ外）**: `advanced_color.rs` において重複した `Primary` ノードが存在し片方が `bypassed = true` の場合、`ColorNodeGraphSpec::summarize()` と `evaluate_effective_grade_with_node_graph()` の判定基準が異なる（`any` 対 `find`）。本 PR では厳密スコープ順守のため `advanced_color.rs` は編集せず、重複ノード構成でもパニックせず有限 `[0, 255]` 画素を返すことを本シナリオで検証する。

## 登場人物と目的

- **利用者**: タイムライン上で音声加工（ボリュームオートメーション・3 バンド EQ / HPF・コンプレッサー / リミッター・ノイズゲート・リバーブ・エコー・パンオートメーション・ピッチシフト）と色調補正（プライマリ補正・ノードグラフ・パワーウィンドウ・HSL クオリファイア・トーンカーブ・`.cube` LUT・フィルムルック）を組み合わせて編集・試聴・書き出しを行う映像・音声仕上げ担当者。
- **目的**: 極端な境界値、非数値（`NaN`）、正負の無限大（`±Infinity`）、負のゼロ（`-0.0`）、ゼロサンプルレート、空・1 サンプル・奇数長バッファ、重複・未ソート・逆転区間、循環・重複ノード構成を与えても、パニック・ゼロ除算・発散・非数値感染・意図しない無音化や設定拒否を起こさず、規定の検証拒否または安全なクランプ・有限出力と `.sht` 往復一致が保たれること。

## 共通前提と検証原則

- **既存互換厳守**: 既存の `audio_dsp*`・`audio_spatial_pitch_88`・`color_science_engine_qa_784`・`color_export_parity_571`・`cube_lut_title_hash_709` 等の全シナリオが退行なく通過すること。
- **非空虚・定量検証**: 出力が有限値であるだけでなく、境界で「拒否されるべきものが拒否され、許可上限値が受理されること」「極大信号が無音に落ちず規定シーリングに収まること」「非有限残響・エコー設定が実処理と整合するテイル長を返すこと」「画素値が `[0, 255]` かつ端数バイト・透明画素が不変であること」を実計算で検証する。
- **変更前失敗 → 変更後成功**: 本 Issue で新たに特定した不具合を再現する分岐は、実装前に期待した理由で失敗（Red）し、修正後に通過（Green）することを確認する。

---

## シナリオ 1: 音声 DSP の上限値検証・`.sht` 往復・非有限判定の整合

1. **エコー帰還率上限値（`0.85_f32`）の受理と 1 ULP 超過値の拒否**:
   - `AudioEchoSpec { enabled: true, delay_ms: 250.0, feedback: MAX_ECHO_FEEDBACK as f32, wet_mix: 0.3, ping_pong: false }` および JSON 文字列 `{"enabled":true,"delay_ms":250.0,"feedback":0.85,"wet_mix":0.3,"ping_pong":false}` をデシリアライズ・検証する。
   - **期待結果（変更後）**: 規定上限 `0.85` は `validate()` を通過し、JSON 往復後も等価である。上限を 1 ULP 超える値（`f32::from_bits((MAX_ECHO_FEEDBACK as f32).to_bits() + 1)`）や `0.850001`・`1.0`・`NaN`・`±Inf`・負値は `Err(InvalidSpec)` で拒否される。
   - **変更前の観測予定**: `f64::from(0.85_f32) = 0.8500000238418579 > 0.85_f64` の丸め誤差により、規定上限 `0.85` が誤って拒否される。
2. **全 DSP 仕様の境界値・異常値検証と `.sht` JSON 往復**:
   - `AudioVolumeKeyframe` / `AudioEqSpec` / `AudioCompressorSpec` / `AudioNoiseReductionSpec` / `AudioReverbSpec` / `AudioEchoSpec`（`delay_ms`・`wet_mix` の上下限・超過・負値・`NaN`・`±Inf` を含む）/ `AudioPanKeyframe` / `ClipAudioDspSpec`（`pitch_semitones` の `±12.0` 受理と `±12.001`・`NaN`・`±Inf` 拒否、`-0.0` 受理を含む）に対し、規定の上下限値・`-0.0`・境界外値・`NaN`・`±Inf`・重複／未ソートタイムスタンプ・クロスフェード合計超過（`duration_ms == 0` を含む）・不正プリセット／イージングを検証し、正常仕様は JSON 往復一致することを確認する。
3. **非有限値を含む仕様での `is_active()` と実処理器の整合（過剰抑止防止を含む）**:
   - `AudioEqSpec`（`low_cut_hz: Some(NaN)` / `Some(Inf)`、各バンドゲイン `±Inf`）、`AudioNoiseReductionSpec`（`strength: Inf`）、`AudioReverbSpec`（`wet_mix: Inf`）、`AudioEchoSpec`（`wet_mix: Inf`）はいずれも実処理側で無効（identity / `0.0` フォールバック）として扱われるため、`is_active()` が `false` を返し、`has_stateful_dsp()` や `spatial_tail_extension_ms()` が無意味な処理器確保や余計なテイル延長を行わないこと。
   - 過剰抑止防止として、`AudioEqSpec { enabled: true, low_cut_hz: Some(NaN), low_gain_db: 3.0, .. }` のように非有限と有効なパラメータが混在する場合は `is_active()` が `true` のまま維持され、有効バンドだけが実際に処理されること。
   - **変更前の観測予定**: `Infinity > 1e-4` や `Some(NaN).is_some()` により、全項目が非有限でも `is_active()` が `true` を返す。
4. **`spatial_tail_extension_ms()` の非有限・負値・極端値整合**:
   - リバーブ有効かつ `decay_sec = NaN` / `+Inf` / `-Inf`（または `pre_delay_ms = NaN` / `+Inf` / `-Inf`）、およびエコー有効かつ `delay_ms = NaN` / `+Inf` / `-Inf`（または `feedback = -5.0` / `NEG_INFINITY` / `INFINITY`）で `spatial_tail_extension_ms()` を評価する。
   - **期待結果（変更後）**: 実行時状態生成（`StereoReverbState::new` / `StereoEchoState::new`）と同じサニタイズ・クランプ規則（リバーブ: `decay_sec -> 1.2`, `pre_delay_ms -> 12.0` -> `1_812 ms`、エコー: `delay_ms -> 250.0`, `feedback -> 0.0` -> `delay_ms * 1.0`）に基づく期待テイル長と一致すること。極大有限値（例: `decay_sec = 100.0`, `delay_ms = 100_000.0`）では規定上限へクランプしたうえで最大 `6_000 ms` 以下に収まること。
   - **変更前の観測予定**: `NaN as u32 == 0`、負の `feedback` 乗算による `0 ms` 化、および `+Inf` 時の `6_000 ms` 誤クランプにより実処理と不整合が生じる。

---

## シナリオ 2: 音声 DSP 実処理の極端サンプル・極端パラメータ・境界バッファ安全性

1. **ノイズゲートの極大有限サンプルでの誤クローズ防止**:
   - `NoiseGateState` を有効化した `ClipAudioDspProcessor` に対し、極大有限信号（`1e200` および `f64::MAX` / `-f64::MAX`）を 48 kHz で 50 ms 以上（5 ms アタックが整定する十分なフレーム数）連続入力する。
   - **期待結果（変更後）**: 内部パワー計算が `f64::INFINITY` オーバーフローから `0.0` に潰れてゲートが閉じることなく、全出力が有限値であり、定常出力が `0 dB` 付近に留まって `-36 dB` に閉鎖しないこと。
   - **変更前の観測予定**: `sl * sl` が `INFINITY` にオーバーフローして `0.0` に置換され、最大音量信号にもかかわらずゲートが閉じてしまう。
2. **コンプレッサー＋ブリックウォールリミッターの極大有限サンプル保護とシーリング厳守**:
   - スローアタック（`attack_ms = 500.0`）＋最大メイクアップ（`makeup_gain_db = 24.0`、`comp_gain ≈ 15.8489`）のコンプレッサーへ、オーバーフロー境界未満の有限通過ケース（`1e307`）とオーバーフロー境界超のケース（`1.2e307`, `f64::MAX`, 非対称 `(f64::MAX, 0.5 * f64::MAX)`, `-f64::MAX`）を入力する。
   - さらに `clamp_brickwall_stereo` に対し、実際にサブノーマル／丸め超過が再現する `x = f64::MAX * (1.0 - 3.0 * 1e-16)`（`(x, -x)`）および非対称ペア `(f64::MAX, 0.5 * f64::MAX)` を直接呼び出す。
   - **期待結果（変更後）**: 出力がオーバーフローから無音 `0.0` に落ちず、非対称ペアでステレオ比を保ったまま、`ol.abs() <= ceiling && or.abs() <= ceiling`（厳密 `-0.5 dBFS` 以内）かつ非ゼロ有限値で出力される。
   - **変更前の観測予定**: `sl * comp_gain` がオーバーフローし `sanitize_sample` で無音 `0.0` になり、`clamp_brickwall_stereo(x, -x)` では丸め誤差で `ceiling` を超過する。
3. **ピッチシフト・EQ・エコー・リバーブ・パンの境界バッファと `-0.0` 処理**:
   - 空バッファ `[]`、1 サンプル `[0.5]`、奇数長 `[0.2, -0.2, 0.9]`、1 フレーム `[0.3, -0.3]`、極端倍率（`-12.0` / `+12.0` / `-100.0` / `+100.0` / `NaN` / `±Inf` / `-0.0`）、ゼロ・極小・極大サンプルレート（`0`, `1`, `100`, `48_000`, `384_000`, `u32::MAX`）、カットオフ `>= Nyquist`、アタック／リリース `0.0 ms`、プリディレイ `0.0 ms`、エコー `delay_ms = 0.0` / `feedback = 1.5`、リバーブ `damping = 0.0 / 1.0 / NaN` でパニック・発散・非有限出力がゼロであること。
   - `evaluate_volume_keyframes_db` / `evaluate_pan_keyframes` に対し `-0.0`・重複タイムスタンプ・未ソート・`NaN` 混在を与えても有限かつ規定範囲に収まり、戻り値に `-0.0`（`is_sign_negative()`）が残らないこと。
   - `split_at` については、中間補間による分割境界点に `-0.0` や `NaN` が混入しないこと（`split_offset_ms` と一致する既存 `NaN` キーフレームをそのまま両側へ残す挙動は既存互換として維持し、その評価時は除外されること）を確認する。

---

## シナリオ 3: 色調パイプラインの極端値・カーブ・HSL・パワーウィンドウ・ノードグラフ・フィルムルック境界整合

1. **基本色調補正（`apply_base_color_adjustment_rgba`）の直接境界検証**:
   - `exposure` / `contrast` / `highlights` / `shadows` / `saturation` / `temperature` / `tint` に `NaN`・`±Inf`・`-0.0`・範囲外極端値を与え、空バッファ・端数バイト付きバッファ・透明画素混在で直接呼び出す。
   - **期待結果**: パニック・黒潰れなし、非有限値は中立（`0.0`）、`-0.0` は `0.0`、範囲外有限値は規定境界値と一致し、透明画素と端数バイトが不変であること。
2. **トーンカーブ制御点の境界組み合わせ**:
   - 空集合、1 点、同一 X 重複（2 点〜多数）、`0.0` / `1.0` 近傍の周期ラップ重複、未ソート、範囲外（`x = -10.0, 10.0`、`y = -100.0, 100.0`）、極端傾き（`dx = 0.004, dy = ±2.0`）、`-0.0`、`NaN` / `±Inf` 混在を 4 カーブすべてで実行する。
   - **期待結果**: パニック・黒潰れなく全画素が有限 `[0, 255]`、透明画素および末尾端数バイトが不変であること。全 `NaN` / `±Inf` 点のみのカーブは元画素と完全一致すること。
3. **HSL クオリファイアの色相ラップ・負色相・逆転区間・`softness = 0`**:
   - `hue_center_deg = 0.0, 360.0, -360.0, -10.0, 725.0, 5.0, -0.0, NaN, ±Inf` について、`0.0 == 360.0 == -360.0 == -0.0 == NaN == ±Inf`、`-10.0 == 350.0`、`725.0 == 5.0` の厳密全画素一致を検証する。
   - `sat_min > sat_max`、`lum_min > lum_max` かつ `hue_softness_deg = 0.0`・`sat_softness = 0.0`・`lum_softness = 0.0` でゼロ除算・パニック・境界漏れなく正順範囲と完全一致すること。
4. **パワーウィンドウの極端ジオメトリ**:
   - `Oval` / `Rectangle` / `Linear` の各形状で `center_x`/`center_y` の非有限・範囲外、`radius_x = 0.0 / NaN / Inf`、`radius_y = 0.0 / -0.5`、`feather = 0.0 / NaN / -1.0`、`rotation_deg = -720.0 / 0.0 / 360.0 / 1e308 / -0.0 / NaN / ±Inf`、`grade` の非有限・極端値を検証する。
   - **期待結果**: ゼロ除算・パニックなし、`rotation_deg = 0.0 / 360.0 / -720.0 / -0.0` が全画素完全一致、`center` 非有限値は `0.5` と一致、透明画素・端数バイト不変、プレビューオーバーレイは `include_preview_overlays = false` で完全抑止されること。
5. **ノードグラフの異常構成とバイパス／並列合成**:
   - 空 `nodes`、重複 `id`、存在しない `selected_node_id`、重複 `kind`（`Primary` が複数ある場合・`SerialCustom` 複数）、8 枚超過（`validate()` が `Err(InvalidSpec)` で拒否）、全ノードバイパス、`Parallel` トポロジー（`pw` のみ・`hsl` のみ・両方・片側バイパス）を検証する。
   - **期待結果**: 8 枚超過は `validate()` が明確に拒否し、実レンダリングはいかなる異常グラフでもパニックせず全画素 `[0, 255]`・透明画素不変・端数バイト不変であること。
6. **フィルムルック・全関数共通の異常寸法と最小画像サイズ（`1×1`）**:
   - `1×1`・`3×1`・`1×3`・端数バッファ・短尺バッファに対し、ハレーション・ブルーム・グレイン（`35mm` / `16mm` / `8mm`）・`shadow_fade`・`vignette`・`split_tone`・`warmth`・モノクロ（空白付き `" silver_bw "`）・`cinema_2383` の上限／下限／非有限値をすべて同時適用し、`film_grain_frame_seed` の極端時刻（`0`, `u32::MAX`, `fps = 0`, `fps = u32::MAX`）を含めてパニックなし・有限 `[0, 255]`・決定的再現性を検証する。
   - `0×N` / `N×0` / `0×0` / `u32::MAX × u32::MAX`（短尺バッファ）を `apply_power_window_rgba`・`apply_hsl_qualifier_rgba`・`apply_film_look_rgba`・`apply_clip_color_pipeline_rgba` へ渡し、ゼロ確保・即時復帰・入力不変を確認する。

---

## 検証コマンド一覧

- `python3 scripts/arch-check.py`
- `cargo fmt --all -- --check`
- `cargo clippy -p shitateya-core --all-targets -- -D warnings`
- `cargo test -p shitateya-core --test dsp_color_domain_qa_1050_scenarios`
- 既存の音声 DSP・色調・LUT・書き出しシナリオテスト一式（`audio_dsp*`, `audio_spatial_pitch_88_scenarios`, `audio_split_automation_695_scenarios`, `audio_xfade_sample_override_679_scenarios`, `audio_mix_nan_guard_1009_scenarios`, `preview_export_audio_match_scenarios`, `color*`, `cube_lut_title_hash_709_scenarios`, `timeline_audio_mix_scenarios`）
