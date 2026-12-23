# 利用者シナリオ: 音声処理エンジンの非有限値防御・境界安定性・外部処理保護の品質保証（Issue #769）

## 初期調査とボーイスカウト整理の判断

- **対象範囲**:
  - `crates/shitateya-core/src/features/audio_dsp/`（`domain/mod.rs`、`domain/filter_chain.rs`、`domain/frequency_response.rs`、`domain/presets.rs`、`application/flows/mod.rs`、`adapters/mod.rs`）
  - `crates/shitateya-core/src/features/timeline/domain/audio_dsp.rs`
- **結論**: **先行構造整理は不要（局所対応）**。
- **根拠**:
  - 検出した不具合はいずれも既存の責務境界（VSA 3 層構造）の中に閉じており、ファイル分割・層移動・`#[derive(TS)]` 公開契約の変更を伴わない。
  - オープン中の他 PR（CLI・レタッチ・フロントエンド・ブリッジ領域）および `src/generated/bindings.ts` と重複しない。
  - 既存テスト（`audio_dsp_scenarios` / `audio_dsp_scene3d_qa_609_scenarios` / `audio_split_automation_695_scenarios` / `audio_spatial_pitch_88_scenarios` / `audio_xfade_sample_override_679_scenarios`）と重複しない Issue #769 専用の結合シナリオテスト（`crates/shitateya-core/tests/audio_dsp_engine_qa_769_scenarios.rs`）を新規追加し、既存テストはそのまま維持・回帰確認する。

## 登場人物と目的

- **利用者**: 動画・音声制作者（および同じコアエンジンを呼び出す GUI / CLI / MCP 経由の編集操作）。
- **目的**: 極端な設定値、破損した音声サンプル（`NaN` / `±Infinity`）、低標本化周波数・境界周波数、時刻順が揃っていないオートメーション指定、不正な分析期間指定に遭遇しても、処理のパニック・後続区間への破損連鎖・不正な FFmpeg 呼び出し・無音や異音の発生を防ぎ、正常な編集・計測・書き出しを安全に継続できること。

## 共通前提と対象境界

- 非破壊編集を維持し、有効な通常入力・既存 6 プリセット・既存のバリデーション拒否契約（未整列・重複タイムスタンプ・範囲外の拒否）を変えない。
- 外部通信なし。FFmpeg 実行検証はローカルの `ffmpeg` / `ffprobe` を `FfmpegAudioProcessor`（または `build_ffmpeg_audio_filter_chain` + `media_binaries` 経路）経由で実行する。
- 既存の `audio_dsp_scene3d_qa_609_scenarios`（多点数オートメーション、`analyze_pcm_signal` の非有限 PCM 処理）とは役割を分け、本シナリオでは **未検証だった経路の防御と実不具合解消** を検証する。
- 実装前は各再現テストが期待した理由で **FAIL（またはパニック / `NaN` 漏出 / FFmpeg 失敗）** し、修正後は同じ経路で **PASS** することを確認する。

---

## シナリオ 1: 非有限・極端な EQ / 境界パラメータでも周波数応答・検証が破綻しない（クローズ条件 1・2）

1. **通常の入口**:
   - 制作者または呼び出し元が、未検証のまま `ParametricEq6Band` の `frequency_hz` / `gain_db` / `q` に `NaN` / `+Infinity` / `-Infinity` / `0.0` / 負値 / 極端なゲイン（`±1000 dB`）や、評価周波数配列に `NaN` / `+Infinity` / `-10.0` / ナイキスト超え周波数（例: 16 kHz サンプルレートで 20 kHz）を含めて `compute_eq_frequency_response` を呼ぶ。
   - また、`EqBand::validate` に `nyquist_hz = NaN` / `0.0` / `-1.0` / `+Infinity` を渡し、`ParametricEq6Band::validate` に範囲外 `sample_rate_hz`（`0`、`7_999`、`192_001`）を渡す。
2. **観測すべき結果**:
   - `compute_eq_frequency_response` が返す全点の `magnitude_db` が **すべて有限**（`is_finite()`）であり、`NaN` や `±Infinity` が 1 点も漏れない。
   - `frequency_hz` がナイキスト超えの点（例: 16 kHz サンプルレートでの 20 kHz）は、一律 `0.0 dB` 潰しではなく **ナイキスト境界周波数（8 kHz）で評価した応答値と一致（誤差 `1e-9 dB` 未満）** する。
   - `EqBand::validate` は非有限・非正の `nyquist_hz` を必ず `Err(AudioDspError::InvalidConfig(_))` で拒否し、`ParametricEq6Band::validate` も範囲外 `sample_rate_hz` を明確な `Err(AudioDspError::InvalidConfig(_))` で拒否する。
   - 通常の有効な 6 バンド EQ の周波数応答（ピーク増減・ローカット減衰・バイパス 0 dB）は従来と同一精度を保つ。

---

## シナリオ 2: 未整列・重複・非有限値・過大有限値を含むオートメーション評価と単位変換が安全に動く（クローズ条件 1・2）

1. **通常の入口**:
   - 呼び出し元が `validate` を経由せず、時刻順が逆転・混在した点列（例: `[(2000, 0.0), (0, -6.0), (1000, -3.0)]`）、同一時刻に複数点を持つ重複点列、部分的に `NaN` / `±Infinity` を含む点列（例: `[(0, -6.0), (1000, NaN), (2000, 0.0)]`）、全点が非有限な点列、または過大な有限値（例: `gain_db = +10_000.0` / `-10_000.0`）で `AutomationCurve::evaluate_at_ms`（`audio_dsp` ドメイン）と `evaluate_volume_keyframes_db` / `evaluate_volume_keyframes_gain` / `evaluate_pan_keyframes`（`timeline` ドメイン）を評価する。
   - また、`local_time_sec = NaN / -Infinity / +Infinity`、および `constant_power_pan_gains(NaN)` / `equal_power_fade_in(NaN)` / `equal_power_fade_out(NaN)` を呼び出す。
2. **観測すべき結果**:
   - 未整列点列を評価しても、時刻順に並べた場合と同じ補間値（例: `500 ms` なら `-4.5 dB`、`1500 ms` なら `-1.5 dB`）が返る。
   - 重複時刻の点列でも範囲外フォールバックせず有限な値が返る。
   - 部分的に `NaN` を含む点列では、非有限点を補間対象から除外し、有効な前後点（例: `0 ms = -6.0 dB` と `2000 ms = 0.0 dB`）から `1000 ms` で `-3.0 dB` が得られる。`±Infinity` は対象範囲の上下限（例: 音量 `[-96.0, +24.0] dB`、パン `[-1.0, +1.0]`）へクランプされ、過大な有限 `gain_db = +10_000.0` も上限 `+24.0 dB`（リニアゲイン `<= 10^(24/20)`）へ収まり `+Infinity` が漏れない。
   - 全点が `NaN` の場合、`AutomationCurve::evaluate_at_ms` は `None`、`evaluate_volume_keyframes_db` / `evaluate_pan_keyframes` は `0.0`、`evaluate_volume_keyframes_gain` は `1.0` を返す。
   - `local_time_sec = -Infinity` は先頭有効点、`+Infinity` は末尾有効点へクランプされ、`NaN` は既定値（`0.0 dB` / ゲイン `1.0` / パン `0.0`）を返す。
   - `constant_power_pan_gains(NaN)`、`equal_power_fade_in(NaN)`、`equal_power_fade_out(NaN)` がすべて有限かつ `[0.0, 1.0]` 範囲内を返す。
   - **既存の検証契約維持**: `AutomationCurve::validate` と `ClipAudioDspSpec::validate` は引き続き未整列・重複・非有限値・空の有効カーブを `Err` で拒否する。

---

## シナリオ 3: 内部リアルタイム DSP に破損サンプルや極端な設定が混入しても後続区間が壊れない（クローズ条件 1・2）

1. **通常の入口**:
   - 制作者がノイズゲート・3 バンド EQ (+HPF)・コンプレッサー／`-0.5 dBFS` ブリックウォールリミッター・ステレオエコー（通常 / ピンポン）・ステレオリバーブ（`room` / `hall` / `plate` / `ambient`）を有効化した `ClipAudioDspProcessor` に対し、正常なサイン波の途中に `NaN` / `+Infinity` / `-Infinity` フレームを注入し、その後さらに正常なサイン波を数百〜数千フレーム連続入力する。
   - 同じく `pitch_shift_stereo_pcm` に対し、正常なサイン波の途中に `NaN` / `+Infinity` / `-Infinity` フレームを注入したステレオ PCM（**正方向シフト `semitones = +7.0` および負方向シフト `-5.0`**）を入力する。
   - また、単体の `clamp_brickwall_stereo` に `(Infinity, 0.0)` / `(-Infinity, 0.5)` / `(NaN, 0.5)` を渡す。
   - さらに、未検証のまま非有限パラメータ（`NaN` / `Infinity`）、極端に巨大な `delay_ms` / `pre_delay_ms`、および **低標本化周波数・ゼロ標本化周波数**（`sample_rate = 0`, `32`, `1000`）で `ClipAudioDspProcessor::new` と **`pitch_shift_stereo_pcm`（必ず正方向シフト `semitones = +5.0` / `+12.0` を含む）** を呼び出す。
2. **観測すべき結果**:
   - 注入フレームおよび後続の全クリーンフレームで、`ClipAudioDspProcessor` と `pitch_shift_stereo_pcm` の出力 `(l, r)` が **すべて有限**（`is_finite()`）であり、後続の正常区間に非ゼロの有効信号が残る（一度の `NaN` / `Infinity` で後続全体が `NaN` や無音に恒久汚染されない）。
   - コンプレッサー有効時の全出力フレームおよび `clamp_brickwall_stereo` の出力が、上限 `-0.5 dBFS`（`10^(-0.5/20)`）を超えず、かつ `NaN` / `Infinity` を返さない（非有限入力は安全に `0.0` に抑える）。
   - `sample_rate = 0`, `32`, `1000`（正方向 `semitones = +5.0` / `+12.0` を含む）や非有限／巨大パラメータでもパニックや過大メモリ確保が起きず、有限な出力を返す。
   - 正常な入力信号に対する定量的機能確認:
     - HPF (`low_cut_hz = 180 Hz`) により 50 Hz サイン波の定常 RMS が未適用比で **`12 dB` 以上**減衰する。
     - 過大入力に対するコンプレッサー／リミッター有効時の全フレームピークが **`-0.5 dBFS` (`~0.9441`) 以下**に収まる。
     - ピンポンエコー (`delay_ms = 100 ms`, 左 ch インパルス) の 1 回目反復窓（`95〜110 ms`）で右 ch 振幅が左 ch の **5 倍以上**、2 回目反復窓（`195〜210 ms`）で左 ch 振幅が右 ch の **5 倍以上**になる。
     - リバーブ (`hall`, `wet_mix = 0.5`) でバースト終了後 `150〜450 ms` の残響尾 RMS が無処理比で **`20 dB` 以上**高い。
     - `pitch_shift_stereo_pcm` (`+7.0 st`) で出力フレーム数が入力と完全一致し、優勢周波数が元周波数 (`440 Hz`) に対して **`2^(7/12)` 倍（誤差 `±25 Hz` 以内）** へ上昇する。

---

## シナリオ 4: `FfmpegAudioProcessor` 境界検証・パイプ安全と実 FFmpeg フィルタ実行互換性（クローズ条件 2・3）

1. **通常の入口**:
   - 呼び出し元が `AudioDspFlows` を介さずに `FfmpegAudioProcessor::analyze_audio` を直接呼び出し、以下の無効な `AudioAnalysisWindow` を渡す:
     - `start_sec = NaN`, `end_sec = Infinity`
     - `start_sec = -1.0`
     - `end_sec = 0.0`
     - `start_sec = 1.0, end_sec = 1.0`（ゼロ長）
     - `start_sec = 1.5, end_sec = 0.5`（逆転範囲）
   - また、`FfmpegAudioProcessor::process_audio` に `sample_rate_hz = 0`（および範囲外の `7_999` / `192_001`）を渡す。
   - さらに、`build_ffmpeg_audio_filter_chain` で以下すべてのケースをコンパイルし、生成文字列に `NaN` / `inf` / 空フィルタ / 末尾カンマが含まれないことを検査したうえで、**実 FFmpeg** で変換実行する:
     - 既存 6 プリセットすべて（`VoiceClarity`, `Podcast`, `CinemaWarmth`, `ClubBass`, `ConcertHall`, `LoFiRadio`）をステレオ・モノラル入力で実行
     - 境界値構成（8 kHz での上限近く EQ、192 kHz での `+12 st` ピッチ上昇＋`0.5x` ストレッチ、8 kHz での `-12 st` ピッチ下降＋`2.0x` ストレッチ、極端ダイナミクス・空間残響・ディレイ・単一点/多点ボリューム＆パンオートメーション）
     - 実効レートに基づく `atempo` 補償精度（`sample_rate_hz = 8_000`・非 2 冪比 `pitch_semitones = -1.0`・`time_stretch = 1.0` 等、`asetrate` 整数丸めが生じる入力で `atempo` 値と `time_stretch / (shifted_rate / sample_rate_hz)` が一致すること、および実 FFmpeg 出力の再生時間が `input_duration / time_stretch` に対し **`±0.08 s` 以内** であること）
   - `FfmpegAudioProcessor` の 3 経路（`probe_audio_stream` / `process_audio` / `analyze_audio`）の `stdin(Stdio::null())` 設定は、実装コードおよび事後独立監査（Neon High）で確認する（`media_binaries` 環境変数のグローバル競合を避けるため並列テスト内では書き換えない）。
2. **観測すべき結果**:
   - 無効な `AudioAnalysisWindow` と範囲外 `sample_rate_hz` は FFmpeg を起動する前に `Err(AudioDspError::InvalidConfig(_))` で拒否される（`atrim=start=NaN:end=inf` のような不正引数エラーにならない）。
   - 生成された全フィルタ文字列に `NaN` / `inf` / 空要素がなく、全プリセット・境界ケースが実 FFmpeg で終了コード 0 で完了し、出力を `analyze_audio` で計測した全指標（RMS・ピーク・帯域エネルギー・再生時間）が有限値に収まる。
   - 低標本化周波数＋非 2 冪比ピッチシフトの `atempo` が丸め後実効レートと整合し、実 FFmpeg 出力長が目標値に対し `±0.08 s` 以内に収まる。
   - プリセット JSON の往復直列化（欠落フィールド・余剰フィールドを含む後方互換デシリアライズ）がパニックなく成功する。
   - `VoiceClarity` 実処理で 50 Hz ハム成分（`Sub` 帯域）が未処理比で **`8 dB` 以上**減衰し、リミッター有効（`-1.0 dB`）時にピークが **`-0.5 dBFS` 以下**に収まり、単一点パン設定（`+0.8`）で右 ch RMS が左 ch RMS より **`12 dB` 以上**高くなることを実測する。
   - `FfmpegAudioProcessor` の全 3 箇所の `Command` 起動（`probe_audio_stream` / `process_audio` / `analyze_audio`）で `stdin(Stdio::null())` が設定されていることを事後独立監査で確認する。

---

## シナリオ 5: 既存回帰・境界・型契約・静的検査の一括健全性（クローズ条件 3）

1. **通常の入口**:
   - `python3 scripts/arch-check.py`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、既存音声シナリオテスト一式、`cargo test -p shitateya --lib export_bindings && git diff --exit-code src/generated/bindings.ts` を実行する。
2. **観測すべき結果**:
   - すべてエラー・警告ゼロで合格し、`src/generated/bindings.ts` の差分が空である。
