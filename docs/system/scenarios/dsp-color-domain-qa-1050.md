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

1. **エコー帰還率上限値（`0.85_f32`）の受理と超過値の拒否**:
   - `AudioEchoSpec { enabled: true, delay_ms: 250.0, feedback: MAX_ECHO_FEEDBACK as f32, wet_mix: 0.3, ping_pong: false }` および JSON 文字列 `{"enabled":true,"delay_ms":250.0,"feedback":0.85,"wet_mix":0.3,"ping_pong":false}` をデシリアライズ・検証する。
   - **期待結果（変更後）**: 規定上限 `0.85` は `validate()` を通過し、JSON 往復後も等価である。上限を 1 ULP でも超える値（`0.850001` や `1.0`、`NaN`、`±Inf`、負値）は `Err(InvalidSpec)` で拒否される。
   - **変更前の観測予定**: `f64::from(0.85_f32) = 0.8500000238418579 > 0.85_f64` の丸め誤差により、規定上限 `0.85` が誤って拒否される。
2. **全 DSP 仕様の境界値・異常値検証と `.sht` JSON 往復**:
   - `AudioVolumeKeyframe` / `AudioEqSpec` / `AudioCompressorSpec` / `AudioNoiseReductionSpec` / `AudioReverbSpec` / `AudioPanKeyframe` / `ClipAudioDspSpec` に対し、規定の上下限値・`-0.0`・境界外値・`NaN`・`±Inf`・重複／未ソートタイムスタンプ・クロスフェード合計超過（`duration_ms == 0` を含む）・不正プリセット／イージングを検証し、正常仕様は JSON 往復一致することを確認する。
3. **非有限値を含む仕様での `is_active()` と実処理器の整合**:
   - `AudioEqSpec`（`low_cut_hz: Some(NaN)` / `Some(Inf)`、各バンドゲイン `±Inf`）、`AudioNoiseReductionSpec`（`strength: Inf`）、`AudioReverbSpec`（`wet_mix: Inf`）、`AudioEchoSpec`（`wet_mix: Inf`）は実処理側で無効（identity / 0.0 フォールバック）として扱われる。
   - **期待結果（変更後）**: いずれも `is_active()` が `false` を返し、`has_stateful_dsp()` や `spatial_tail_extension_ms()` が無意味な処理器確保や余計なテイル延長を行わない。
   - **変更前の観測予定**: `Infinity > 1e-4` や `Some(NaN).is_some()` により `is_active()` が `true` を返す。
4. **`spatial_tail_extension_ms()` の非有限・負値・極端値整合**:
   - リバーブ有効かつ `decay_sec = NaN`（または `pre_delay_ms = NaN`）、およびエコー有効かつ `delay_ms = NaN`（または `feedback = -5.0` / `NEG_INFINITY`）で `spatial_tail_extension_ms()` を評価する。
   - **期待結果（変更後）**: 実行時状態生成（`StereoReverbState::new` / `StereoEchoState::new`）と同じサニタイズ・クランプ規則に従い、`0` に潰れず規定フォールバック／クランプ値に基づくテイル長を返す。極大有限値や `+Inf` では最大 `6_000 ms` 以下に収まる。
   - **変更前の観測予定**: `NaN as u32 == 0` や負の `feedback` 乗算により `0 ms` が返され、残響・エコー尾が途中で切り捨てられる。

---

## シナリオ 2: 音声 DSP 実処理の極端サンプル・極端パラメータ・境界バッファ安全性

1. **ノイズゲートの極大有限サンプルでの誤クローズ防止**:
   - `NoiseGateState` を有効化した `ClipAudioDspProcessor` に対し、通常の無音〜小信号ではなく極大有限信号（例: `1e200`）を連続入力する。
   - **期待結果（変更後）**: 内部パワー計算が `f64::INFINITY` オーバーフローから `0.0` に潰れてゲートが閉じることなく、全出力が有限値であり、信号が減衰（`-36 dB` 閉鎖）されず通過する。
   - **変更前の観測予定**: `sl * sl` が `INFINITY` にオーバーフローして `0.0` に置換され、最大音量信号にもかかわらずゲートが閉じてしまう。
2. **コンプレッサー＋ブリックウォールリミッターの極大有限サンプル保護とシーリング厳守**:
   - スローアタック（`attack_ms = 500.0`）＋最大メイクアップ（`makeup_gain_db = 24.0`）のコンプレッサーへ極大有限サンプル（例: `1e307`, `0.5e307` および `f64::MAX`, `-f64::MAX`）を入力する。
   - さらに `clamp_brickwall_stereo(f64::MAX, -f64::MAX)` を直接呼び出す。
   - **期待結果（変更後）**: 出力がオーバーフローから無音 `0.0` に落ちず、ステレオ比を保ったままブリックウォールシーリング（`-0.5 dBFS`）以内かつ有限値で出力される。
   - **変更前の観測予定**: `sl * comp_gain` がオーバーフローし `sanitize_sample` で無音 `0.0` になる、またはサブノーマル丸め誤差でシーリング超過が起こり得る。
3. **ピッチシフト・EQ・エコー・リバーブ・パンの境界バッファと `-0.0` 処理**:
   - 空バッファ `[]`、1 サンプル `[0.5]`、奇数長 `[0.2, -0.2, 0.9]`、1 フレーム `[0.3, -0.3]`、極端倍率（`-12.0` / `+12.0` / `-100.0` / `+100.0` / `NaN` / `±Inf` / `-0.0`）、ゼロ・極小・極大サンプルレート（`0`, `1`, `100`, `48_000`, `384_000`, `u32::MAX`）、カットオフ `>= Nyquist`、アタック／リリース `0.0 ms`、プリディレイ `0.0 ms`、エコー `delay_ms = 0.0` / `feedback = 1.5`、リバーブ `damping = 0.0 / 1.0 / NaN` でパニック・発散・非有限出力がゼロであること。
   - `evaluate_volume_keyframes_db` / `evaluate_pan_keyframes` / `split_at` に対し `-0.0`・重複タイムスタンプ・未ソート・`NaN` 混在を与えても有限かつ規定範囲に収まり、分割境界に `-0.0` や `NaN` が混入しないこと。

---

## シナリオ 3: 色調パイプラインの極端値・カーブ・HSL・パワーウィンドウ・ノードグラフ・フィルムルック境界整合

1. **トーンカーブ制御点の境界組み合わせ**:
   - 空集合、1 点、同一 X 重複（2 点〜多数）、`0.0` / `1.0` 近傍の周期ラップ重複、未ソート、範囲外（`x = -10.0, 10.0`、`y = -100.0, 100.0`）、極端傾き（`dx = 0.004, dy = ±2.0`）、`-0.0`、`NaN` / `±Inf` 混在を 4 カーブすべてで実行する。
   - **期待結果**: パニック・黒潰れなく全画素が有限 `[0, 255]`、透明画素および末尾端数バイトが不変であること。全 `NaN` / `±Inf` 点のみのカーブは元画素と完全一致すること。
2. **HSL クオリファイアの色相ラップ・負色相・逆転区間・`softness = 0`**:
   - `hue_center_deg = 0.0, 360.0, -360.0, -10.0, 725.0, -0.0, NaN, ±Inf` について、`0.0` と `360.0`・`-360.0` の一致および `-10.0` と `350.0` の一致を検証する。
   - `sat_min > sat_max`、`lum_min > lum_max` かつ `hue_softness_deg = 0.0`・`sat_softness = 0.0`・`lum_softness = 0.0` でゼロ除算・パニック・境界漏れなく正順範囲と完全一致すること。
3. **パワーウィンドウの極端ジオメトリ**:
   - `Oval` / `Rectangle` / `Linear` の各形状で `radius_x = 0.0 / NaN / Inf`、`radius_y = 0.0 / -0.5`、`feather = 0.0 / NaN / -1.0`、`rotation_deg = -720.0 / 0.0 / 360.0 / 1e308 / -0.0 / NaN / ±Inf` を検証する。
   - **期待結果**: ゼロ除算・パニックなし、`rotation_deg = 0.0 / 360.0 / -720.0 / -0.0` が全画素完全一致、透明画素・端数バイト不変、プレビューオーバーレイは `include_preview_overlays = false` で完全抑止されること。
4. **ノードグラフの異常構成とバイパス／並列合成**:
   - 空 `nodes`、重複 `id`、存在しない `selected_node_id`、重複 `kind`（`Primary` が複数ある場合・`SerialCustom` 複数）、8 枚超過（`validate()` が `Err(InvalidSpec)` で拒否）、全ノードバイパス、`Parallel` トポロジー（`pw` のみ・`hsl` のみ・両方・片側バイパス）を検証する。
   - **期待結果**: 8 枚超過は `validate()` が明確に拒否し、実レンダリングはいかなる異常グラフでもパニックせず全画素 `[0, 255]`・透明画素不変・端数バイト不変であること。
5. **フィルムルックの極端値と最小画像サイズ（`1×1`）**:
   - `1×1`・`3×1`・`1×3`・端数バッファ・短尺バッファに対し、ハレーション・ブルーム・グレイン（`35mm` / `16mm` / `8mm`）・`shadow_fade`・`vignette`・`split_tone`・`warmth`・モノクロ（空白付き `" silver_bw "`）・`cinema_2383` の上限／下限／非有限値をすべて同時適用し、`film_grain_frame_seed` の極端時刻（`0`, `u32::MAX`, `fps = 0`, `fps = u32::MAX`）を含めてパニックなし・有限 `[0, 255]`・決定的再現性を検証する。

---

## 検証コマンド一覧

- `python3 scripts/arch-check.py`
- `cargo fmt --all -- --check`
- `cargo clippy -p shitateya-core --all-targets -- -D warnings`
- `cargo test -p shitateya-core --test dsp_color_domain_qa_1050_scenarios`
- 既存の音声 DSP・色調・LUT・書き出しシナリオテスト一式（`audio_dsp*`, `audio_spatial_pitch_88_scenarios`, `audio_mix_nan_guard_1009_scenarios`, `color*`, `cube_lut_title_hash_709_scenarios`, `timeline_audio_mix_scenarios`）
