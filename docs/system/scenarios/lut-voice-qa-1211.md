# 3D LUT 色変換ファイル読み込み・適用と音声クリア化ドメイン 深掘り品質・数値安全性シナリオ (Issue #1211)

## 背景・目的

色調補正担当者や音声仕上げ担当者が、外部の 3D/1D 色変換ファイル（`.cube` LUT）を読み込んで映像へ適用したり、収録音声から風切り音・電源ハム・歯擦音を抑えて明瞭に整える音声クリア化処理を実行したりする場面において、以下の境界条件・破損入力・極端設定が混入しても色崩壊・音割れ・発散・パニック・非有限出力・負のゼロ（`-0.0`）を起こさず、明確なエラー案内または安全な既定値へ収めて決定的に作業を継続できることを検証する。

## 変更許可ファイル（厳密 4 ファイル）

- `docs/system/scenarios/lut-voice-qa-1211.md`
- `crates/shitateya-core/src/features/timeline/domain/cube_lut.rs`
- `crates/shitateya-core/src/features/timeline/domain/voice_cleanup.rs`
- `crates/shitateya-core/tests/lut_voice_qa_1211_scenarios.rs`

非接触: `Cargo.toml` / `Cargo.lock`（新規依存追加なし・MIT 維持）、`advanced_color.rs`、`idempotent_tx.rs`、`color_pipeline.rs`、`audio_mix.rs`、`render_plan.rs`、フロントエンド全般。

## ボーイスカウト整理判断

- **結論**: 局所対応（先行別 Issue の切り出しなし）
- **根拠**: 修正は 2 ドメインファイル内に閉じ、公開契約・層境界・他ファイルへ波及しない。`has_forbidden_control_chars` の `advanced_color.rs` / `idempotent_tx.rs` との共通化はスコープ外のため将来の別 Issue 整理候補として分離する。

## 既存契約との互換制約（維持必須）

1. `cube_lut_title_hash_709_scenarios`: 引用符内 `#`・日本語 UTF-8・エスケープ引用符・Windows パス `\`・引用符なしアポストロフィ（`Director's Look`）・空引用符のフォールバック・閉じ忘れ引用符（`"Unclosed #1`）・小文字 `title` の挙動をそのまま維持する。
2. `cube_lut_domain_guard_1034_scenarios`: 極端な `DOMAIN_MIN` / `DOMAIN_MAX` 範囲の読み込み拒否、直接構築した不正範囲・サイズ不足 LUT の無変更保護、通常 3D/1D 恒等 LUT の一致を維持する。
3. `voice_cleanup_436_scenarios`: 60Hz/50Hz 電源ハム除去・40Hz 風切り音カット・7kHz 歯擦音低減・広帯域ノイズ低減・400Hz 音声帯域保全・トラック分離・`bypassed = true` の完全一致・マスターバス処理を維持する。
4. `voice_cleanup_nan_guard_999_scenarios`: 非有限サンプル後の後半音声復旧、日本語 30/64 文字 `preset_id` 許容と 65 文字拒否、正常ステレオ音声出力ハッシュ（`0xc6da_528d_bc9c_84cc`）を維持する。
5. `voice_cleanup_nan_guard_1090_scenarios`: 非有限パラメータの無効化と有効項目のみ出力、極大 PCM 入力時の有限出力、正常基準値ハッシュ（`0x9a2e_05cd_6972_904e`）を維持する。

## クロスプラットフォーム数値照合方針

- `sin` / `cos` / `exp` / `powf` / `log10` を含む浮動小数点出力のベースライン照合には raw `to_bits()` ハッシュ固定を使わず、`1e-5` 許容誤差比較を用いる（macOS arm64 と Ubuntu x86_64 の `libm` 1 ULP 差対策）。
- 整数・`u8` 画素・フィルタ指示文字列・`-0.0` ゼロ判定（`to_bits() != (-0.0).to_bits()`）は厳密一致で検証する。

## 利用者シナリオ

### シナリオ 1: `.cube` ヘッダー整合・不正文字・非 ASCII 空白・重複/順序異常の拒否

- **操作**: 以下の破損・異常 `.cube` テキストを `parse_cube_lut` へ渡す。
  1. 空文字・空白のみ・BOM のみ・`LUT_3D_SIZE` / `LUT_1D_SIZE` 欠損。
  2. `LUT_3D_SIZE` と `LUT_1D_SIZE` の重複指定・両方指定・符号付き（`+2`）・範囲外（3D: `1`, `130` / 1D: `1`, `65537`）。
  3. `DOMAIN_MIN` 重複、`DOMAIN_MAX` 重複、`LUT_3D_INPUT_RANGE` / `LUT_1D_INPUT_RANGE` 重複。
  4. `DOMAIN_MIN` / `DOMAIN_MAX` と `LUT_3D_INPUT_RANGE` / `LUT_1D_INPUT_RANGE` の混在指定。
  5. `LUT_3D_SIZE` と `LUT_1D_INPUT_RANGE` の種別不一致（および `LUT_1D_SIZE` と `LUT_3D_INPUT_RANGE` の種別不一致）。
  6. データ行開始後に出現するヘッダー指定（`TITLE`、`LUT_3D_SIZE`、`DOMAIN_MIN`、`DOMAIN_MAX`、`LUT_*_INPUT_RANGE`）。
  7. 重複 `TITLE`（`TITLE ""` の直後に `TITLE "Real"` を置く空タイトル重複を含む）、`TITLE` 閉じ引用符後の非コメント余剰トークン。
  8. 制御文字（`\0`, `\x07`, `\x08`, `\x0b`, `\x0c`, `\x1b`, `\x7f`）、`\u{2028}`、`\u{2029}`、先頭以外の `\u{feff}`、単独 `\r`（CRLF 以外）を含む入力（タイトル内・コメント内・データ行内）。ただし水平タブ `\t` は正常な区切り文字として許可する。
  9. キーワード行・RGB データ行における非 ASCII 空白（`\u{00a0}` NBSP、`\u{3000}` 全角スペース）。ただし `#` コメント内および引用符付き `TITLE` 内の `\u{3000}` は許容する。
  10. `DOMAIN_MIN` / `DOMAIN_MAX` / `INPUT_RANGE` の逆転・同値・極端広範囲（`-2e38..2e38`）・極小範囲（`0..1e-42`）・非有限値（`NaN`, `inf`, `-inf`, `1e300`）。
  11. 不正行数（不足・過剰）および `LUT_3D_SIZE 2` に続けて大量の過剰行を与えた入力（早期打ち切りで過大確保しないこと）。
- **期待結果**:
  - 上記すべての異常入力が明確な日本語エラー（`Err`）で拒否され、パニックしないこと。
  - 先頭 `\u{feff}` BOM 付き・Windows CRLF（`\r\n`）・タブ区切り（`\t`）・日本語引用符タイトル（全角スペース含む）・コメント内全角スペース・`#` 入り引用符タイトル・閉じ忘れ引用符（`#709` 互換）の正常 `.cube` は従来通り `Ok` で読み込めること。

### シナリオ 2: `.cube` テーブル値 `-0.0` 正規化・直接構築 LUT の `NaN`/`±Inf`/極大値保護・強度境界・回帰一致

- **操作**:
  1. `DOMAIN_MIN -0.0 -0.0 -0.0`、テーブル値 `-0.0 -0.0 -0.0` を含む正常形式 `.cube` を `parse_cube_lut` で読み込む。
  2. 直接構築した `ParsedCubeLut` に対し、以下を与えて `apply_cube_lut_rgba`（3D・1D 両方）を実行する。
     - `size = 0`, `size = 1`, `size = usize::MAX`（`checked_mul` オーバーフロー確認）、`data` 長不足。
     - `data` 内に `NaN`, `+Inf`, `-Inf` が 1 要素でも混入（未使用隅・使用隅の両方）。
     - `data` 内に有限極大値（`f32::MAX`, `-f32::MAX`）を含むテーブル（`f32` 差分オーバーフロー発生条件）。
     - `domain_min` / `domain_max` に `NaN`, `±Inf`, 逆転, 同値, 極端広範囲, 極小範囲。
     - `intensity` に `NaN`, `+Inf`, `-Inf`, `-0.0`, `-2.0`, `0.0`, `1.0`, `2.5`。
     - 空 `rgba` および 4 の倍数でない端数長 `rgba`（例: 5 バイト・7 バイト）。
  3. 組み込みスタジオ LUT 全 6 種（`kodak-2383` 等）およびカスタム 3D/1D LUT をテスト RGBA バッファ（透明画素 `alpha = 0` を含む）へ適用し、結果を確認する。
- **期待結果**:
  - 読み込み済み `ParsedCubeLut` の `domain_min`・`domain_max`・`data` に `-0.0`（`to_bits() == 0x8000_0000`）が残らず `+0.0` に正規化されていること。
  - `size = usize::MAX` / `0` / `1`、`data` 長不足、`data` 内の `NaN`/`±Inf`、不正ドメイン、非有限/`<= 0.0` の `intensity` ではパニックせず全画素が元のまま無変更であること（片側破損・黒つぶれゼロ）。
  - 有限極大値 `±f32::MAX` のテーブルでは、`f32` 差分オーバーフローによる `NaN`/`Inf` 崩壊を起こさず `f64` 補間フォールバックへ切り替わり、端点（`t = 0.0` で `[-f32::MAX, +f32::MAX]` が `0`、`t = 1.0` が `255` となり `Inf * 0.0 = NaN` で黒つぶれしない）および中間点（`f64` 補間式 `((1.0 - t) * v0 + t * v1).clamp(0.0, 1.0)` の期待値、例えば `v0 = +f32::MAX, v1 = -f32::MAX` の `t = 0.5` 近傍）が厳密に期待 `u8` 値と一致すること。
  - 端数長 `rgba` でもパニックせず、透明画素（`alpha = 0`）の RGB が保持されること。
  - 組み込みスタジオ LUT のデータに非有限値・`-0.0` がゼロであり、通常 3D/1D LUT 適用画素（`u8`）が基準出力と完全一致すること。

### シナリオ 3: 音声クリア化設定検証・`-0.0` 排除・極端周波数クランプ整合

- **操作**:
  1. `VoiceCleanupSpec::validate` に、`preset_id` へ制御文字（`\0`, `\x1b`, `\n`, `\r`, `\x7f`）・`\u{2028}`・`\u{2029}`・`\u{feff}` を含めた値、空白のみ、65 文字を与え、あわせて日本語 64 文字・通常プリセット全 5 種を検証する。
  2. 全数値設定（`voice_isolation_pct`, `de_esser_reduction_db`, `clarity_boost_db`）へ `NaN`, `+Inf`, `-Inf`, 下限未満, 上限超過を与え、あわせて `-0.0` の `validate()` 受理と出力側正規化を確認する。
  3. 範囲外周波数（`rumble_cut_hz = 1`, `999_999`、`de_esser_freq_hz = 0`, `1_000`, `50_000`）を持つ `VoiceCleanupSpec` で `build_voice_cleanup_filter_stages` と `build_voice_cleanup_ffmpeg_filters` を呼び出す。
  4. `sample_rate_hz = 0, 1, 7_999, 8_000, 44_100, 48_000, 96_000, 192_000, 10_000_000, u32::MAX` で両関数と `VoiceCleanupProcessor::new` を呼び出す。
  5. `HumRemovalMode::parse_key` の正常 3 種・不正文字列を確認する。
- **期待結果**:
  - 制御文字・不可視区切り文字・空白のみ・65 文字の `preset_id`、非有限・範囲外数値はすべて `Err` で拒否され、日本語 64 文字・全 5 プリセット、および `-0.0`（`0.0` と同等の有限値）は `Ok` であること。
  - `-0.0` を含む入力から生成された `VoiceCleanupFilterStage` の `frequency_hz` / `q` / `gain_db` に `-0.0`（`to_bits() == 0x8000_0000_0000_0000`）・非有限値が一切含まれないこと。
  - 範囲外の非ゼロ `rumble_cut_hz` は `[20, 220]` Hz、`de_esser_freq_hz` は `[4000, 10000]` Hz へ基本クランプされたうえで、FFmpeg フィルタ指示ではその値をそのまま出力（`f=0` や `f=999999` 等の無効フィルタを生成しない）し、確認用フィルタ段ではさらに Nyquist 保護として `min(sr.max(8_000) * 0.48)` を適用すること（例: `sample_rate_hz = 8_000` のとき `max_safe_freq = 3_840.0` Hz への頭打ちを正当とする）。
  - いかなる `sample_rate_hz`（`0` / 極小 / 極大 `u32::MAX`）でもパニックせず、全ステージの周波数・Q・ゲインが有限値かつ `-0.0` ゼロであること。

### シナリオ 4: 音声クリア化 DSP 処理・スパイク回復・端数長バッファ・`-0.0` 排除・WAV ヘッダー整合・基準出力一致

- **操作**:
  1. `VoiceCleanupProcessor` に対し、全 5 プリセット＋全項目最大設定で以下を入力する。
     - 空バッファ `&mut []`
     - 奇数長バッファ（1 サンプル `[f32::NAN]`、`[0.2, -0.2, f32::INFINITY]`、`[0.2, -0.2, -0.0]`）
     - `f32::MAX`, `-f32::MAX`, `NaN`, `+Inf`, `-Inf`, `-0.0` のスパイク直後に通常の 440Hz サイン波（振幅 `0.3`）が続くステレオ PCM バッファ（同一条件の無スパイク基準波形と比較）
     - `process_stereo_frame` への `f64::MAX`, `-f64::MAX`, `NaN`, `±Inf`, `-0.0` 入力と、その直後の通常 `0.3` 入力
     - `sample_rate_hz = 0`, `8_000`, `48_000`, `192_000`, `u32::MAX`
  2. `encode_stereo_f32_pcm_to_wav_i16_bytes` に空バッファ、奇数長バッファ、`NaN`/`±Inf`/`±f32::MAX`/`-0.0` サンプル、`sample_rate = 0`, `48_000`, `u32::MAX` を渡してヘッダーと PCM 本体を検査する（4 GiB 超バッファの飽和オーバーフロー防止は実メモリ制約のためコード検査で確認）。
  3. 通常の有限音声（440Hz サイン波 + 7kHz 歯擦音 + 50Hz ハム）に対する基準出力を `origin/main` の実測出力と `1e-5` 許容誤差で照合する。
- **期待結果**:
  - いかなる入力・サンプルレート・バッファ長でもパニック・非有限出力・`-0.0`（`to_bits() == 0x8000_0000` / `0x8000_0000_0000_0000`）がゼロであること。
  - `f32::MAX` / `-f32::MAX` / `f64::MAX` / `-f64::MAX` / `NaN` / `±Inf` スパイクで出力または内部状態（`z1` / `z2`）が `f32::MAX` 超過・非有限となった際は両状態とも `0.0` へリセットされ、整定後の通常 440Hz サイン波区間が無スパイク基準波形に対して **RMS の下限・上限とも許容誤差内** かつ **`peak < 1.0`（発散・音割れ・WAV フルスケール張り付き `32767` ゼロ）** で回復すること。
  - 奇数長バッファの末尾サンプルに非有限値・`-0.0` が残らないこと（`is_active()` 時）。
  - WAV エンコードにおいて、`sample_rate = 0` や `u32::MAX` でも `sample_rate >= 1` かつ `byte_rate == sample_rate * block_align` の整合した有効な RIFF/WAVE ヘッダーが出力され、通常テスト範囲でデータバイト数が常に `4` の倍数であること（4 GiB 超は `saturating_mul` / `u32::try_from` 実装をコード検査で確認）。
  - 通常の有限音声に対する処理結果が `origin/main` 基準値と `1e-5` 以内で一致すること。

## 完了判定ゲート

- 実装前シナリオレビュー（`scen-rev-1211`）で `APPROVED` 取得
- 変更前・変更後の実端末出力キャプチャ（赤枠・吹き出し付き）を Issue #1211 および Draft PR 本文へ添付
- 本シナリオ統合テスト `lut_voice_qa_1211_scenarios` および既存の関連テスト（`cube_lut_domain_guard_1034_scenarios`、`cube_lut_title_hash_709_scenarios`、`voice_cleanup_436_scenarios`、`voice_cleanup_nan_guard_999_scenarios`、`voice_cleanup_nan_guard_1090_scenarios`）の全通過
- `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`python3 scripts/arch-check.py` の全通過
- 実装後独立監査（`neon-rev-1211` / `gemini-4-neon-high`）で `APPROVED` 取得後、Ready for review
