# 利用者シナリオ：音程独立タイムストレッチ＆ピッチシフトの実音声 WAV E2E 接続（Issue #1357）

## 目的と対象利用者

- **動画編集者・音声仕上げ担当者**: ナレーションや BGM の尺を映像尺へ合わせるタイムストレッチ（音程保持）や、楽曲のキーだけを変えるピッチシフト（速度保持）を、別ツールへ持ち出すことなくコマンドラインから実音声 WAV ファイルへ直接実行し、処理済み WAV と定量品質レポート（入力／出力フレーム数・尺・実測倍率・選択アルゴリズム・ピッチ係数・トランジェントリセット数・リミッター作動・RMS／ピーク）を安全に受け取りたい。
- **AI エージェント・自動バッチ処理担当者**: MCP ツール（`audio_pitch_time_stretch`）およびデスクトップ IPC（`audio_pitch_time_stretch`）から同一の純 Rust エンジンを呼び出し、入力音声を破壊せず新しい出力 WAV と定量レポートを取得したい。破損ファイル・範囲外パラメータ・上書き未許可・同一パス・シンボリックリンク攻撃に対して既存出力を一切壊さず一時ファイルも残さないことを機械検証したい。

## 対象範囲と非対象範囲

- **対象**:
  - `crates/shitateya-core/src/app/pitch_time_stretch_bridge.rs` および `crates/shitateya-core/src/app/mod.rs` での実音声 WAV 入出力＆安全性検証ブリッジ（`execute_pitch_time_stretch_file`）
  - `main` マージ済みの純 Rust エンジン `crates/shitateya-core/src/features/audio_dsp/domain/pitch_time_stretch.rs`（PR #1311 / Issue #1309：`process_pitch_time_stretch` / `validate_pitch_time_budget`）のそのままの利用
  - MCP ツール `audio_pitch_time_stretch`（`audio` カテゴリ配置・`compact` 非露出・検索語「ストレッチ」「タイムストレッチ」「ピッチシフト」「time stretch」「pitch shift」「wsola」「phase vocoder」追加）およびカタログ総数同期（**カタログ `148 -> 149` 件**、**フル公開 `151 -> 152` 件**、`--toolset audio` **`13 -> 14` 件［メタ 3 + audio 11］**）
  - ヘッドレス CLI サブコマンド（`shitateya [cli] pitch-time-stretch` および互換トップレベル `shitateya pitch-time-stretch`）
  - Tauri IPC コマンド（`audio_pitch_time_stretch`、`src-tauri/src/contracts/pitch_time_stretch.rs` / `contracts/mod.rs` 再公開、`export_bindings` による `src/generated/bindings.ts` 再生成、`run_blocking` による UI スレッド非ブロック実行）
  - `README.md`・`docs/agent-guide.md`・`src-tauri/src/headless/mod.rs`・`crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs`・`src-tauri/tests/` 配下既存 16 件数検証テスト・新規 `src-tauri/tests/pitch_time_stretch_e2e_1357_scenarios.rs`・`src/scenarios/mcp-docs-sync.test.ts` の完全同期
- **非対象（非接触境界・未対応項目の明示）**:
  - `crates/shitateya-core/src/features/audio_dsp/domain/`（既存エンジン PR #1311 / Issue #1309 が `main` にマージ済みであり、かつ PR #1342 もマージ済みのため変更不要。差分を新規ブリッジと入口接続へ局所化するために一切編集しない）
  - **フォルマント保護（formant preservation）**: 既存ドメインエンジン（PR #1311 / Issue #1309）にはフォルマント保護パラメータ／フィルタが未実装であるため、本 PR では疑似パラメータを新設せず、実在する処理モード（`auto` / `speech_wsola` / `music_phase_vocoder`）・時間伸縮・半音シフト・FFT サイズ・トランジェント保護・ドライ／ウェット混合・ピークリミッターを忠実に公開する（フォルマント保護は別課題として記録する）。
  - `crates/shitateya-core/src/features/render/domain/`、`crates/shitateya-core/src/features/timeline/domain/`、`src/features/`（更新するのは自動生成 `src/generated/bindings.ts` のみ）
  - `Cargo.toml` / `Cargo.lock`（新規外部クレート追加なし）

## ボーイスカウト調査の結論

- **結論**: 先行別 Issue 切り出し不要（局所実装で完結）。
- **根拠**: 既存 `spectral_denoise_bridge.rs` は `1..=8ch` 音声修復向けで、`pitch_time_stretch.rs`（PR #1311 / Issue #1309）は `1..=2ch`・入出力サンプル上限が独立している。既存ブリッジとの WAV I/O 共通化は本丸と独立した構造整理であり、既存機能への不要な波及を避けて差分を最小境界に保つため、将来的な共通化候補として記録するにとどめ、本件は新規ブリッジ追加と各入口の薄い接続に限定する。

## 共通契約（CLI / MCP / IPC で統一）

### WAV 入出力・チャンネル・ビット深度契約

- **対応入力 WAV**: RIFF/WAVE 非圧縮 PCM 16-bit / 24-bit、IEEE Float 32-bit、および対応サブフォーマット GUID（PCM / IEEE Float）を持つ `WAVE_FORMAT_EXTENSIBLE (0xFFFE)`（`fmt ` チャンク 40 バイト以上、`valid_bits_per_sample` は `0` または `bits_per_sample` と一致）。未知チャンク（`bext`, `JUNK`, `LIST` 等）は奇数長時の 1 バイトパディングを含めてスキップする。拡張子は大文字・小文字を問わず `.wav`（`.WAV` 等）のみ受理する。
- **チャンネル数**: `1..=2`（モノラル／ステレオ、`MAX_PITCH_TIME_CHANNELS = 2`）のみ受理し、入力チャンネル数のまま保持して出力する（`0` または `3` 以上は明示エラーで拒否し、暗黙のダウンミックスやモノラル→ステレオ展開を行わない）。
- **サンプルレート**: `8_000..=192_000` Hz のみ受理し、範囲外は明示エラーで拒否する。
- **出力ビット深度（`output_bit_depth` / `--bit-depth`）**:
  - 省略時（`None`）: 入力 WAV のビット深度・形式（`pcm16` / `pcm24` / `float32`）を保持する。
  - 明示指定: `pcm16`（`"16"` / `"pcm16"`）、`pcm24`（`"24"` / `"pcm24"`）、`float32`（`"32"` / `"float32"`）のみ受理。空文字・空白のみ・未知文字列は明示エラーで拒否する。
  - 整数 PCM 書き出し時は有限 `f32` を `[-1.0, 1.0]` にクランプし、非有限値（`NaN` / `inf`）は明示エラーで拒否する。`data` チャンクが奇数バイト長の場合は末尾に 1 バイトのゼロパディングを付与する。
- **読み込み前サイズ・OOM 上限ガード**:
  - ファイルサイズ上限: `MAX_PITCH_TIME_WAV_FILE_BYTES = min(MAX_PITCH_TIME_INPUT_SAMPLES * 4 + 64 MiB, RIFF_MAX_FILE_BYTES)` を `fs::read` 前に検証する。
  - 復号後、DSP 実行前に `validate_pitch_time_budget(input_frames, channels, time_ratio)` を検証し、出力エンコード前に RIFF 4 GiB 上限（`RIFF_MAX_FILE_BYTES` / `RIFF_MAX_DATA_BYTES`）を検証する。
  - 切り詰め RIFF／チャンク・RIFF サイズ `< 4`・チャンクサイズ桁あふれ・重複／欠落 `fmt ` または `data`・空 `data`・`block_align` 不整合・`data.len() % block_align != 0`・非有限 float32 サンプルを拒否する。

### パラメータ契約（全入口共通）

| 項目 | CLI オプション | MCP / IPC キー | 既定値 | 有効範囲・拒否条件 |
| :--- | :--- | :--- | :--- | :--- |
| 入力 WAV | `--input <path>` | `input_path` | 必須 | 空文字・空白のみ・不存在・非通常ファイル・非 `.wav`・破損・上限超過。有効な `.wav` を指す symlink は解決して読込可 |
| 出力 WAV | `--output <path>` | `output_path` | 必須 | 空文字・空白のみ・非 `.wav`・親ディレクトリ不存在／非ディレクトリ・ディレクトリ／ディレクトリ symlink・同一ファイル（symlink 解決後・Unix dev/ino 一致含む）・`!overwrite` 時の既存ファイル／ファイル symlink／ダングリング symlink |
| 上書き許可 | `--overwrite` | `overwrite` | `false` | 真偽値以外を拒否。`true` でもディレクトリ／ディレクトリ symlink・同一ファイルは拒否。`true` 時のファイル symlink / ダングリング symlink はリンク先を破壊せず symlink エントリ自体を `rename` で置換 |
| 処理モード | `--mode <m>` | `mode` | `"auto"` | `"auto"`・`"speech_wsola"`（別名 `"wsola"`）・`"music_phase_vocoder"`（別名 `"phase_vocoder_locked"`）のみ受理（前後空白 trim、ASCII 小文字化）。空文字・空白のみ・未知文字列を拒否 |
| 時間伸縮倍率 | `--time-ratio <r>` | `time_ratio` | `1.0` | 有限・`0.25..=4.0`（尺倍率: `> 1.0` で延長・減速、`< 1.0` で短縮・高速化） |
| 半音変更量 | `--pitch-semitones <s>` | `pitch_semitones` | `0.0` | 有限・`-24.0..=24.0`（`+12.0` = 1 オクターブ上、`-12.0` = 1 オクターブ下） |
| FFT サイズ | `--fft-size <n>` | `fft_size` | `2048` | `1024` / `2048` / `4096` のみ |
| トランジェント保護 | `--no-preserve-transients`（`false`） | `preserve_transients` | `true` | 真偽値以外を拒否 |
| トランジェント感度 | `--transient-sensitivity <v>` | `transient_sensitivity` | `1.5` | 有限・`0.5..=5.0` |
| ドライ／ウェット混合 | `--dry-wet-mix <v>` | `dry_wet_mix` | `1.0` | 有限・`0.0..=1.0`。`time_ratio != 1.0` 時に `< 1.0` の場合は拒否 |
| リミッター上限 | `--limiter-ceiling-linear <v>` | `limiter_ceiling_linear` | `None` | 指定時は有限かつ `(0.0, 1.0]` |
| 出力ビット深度 | `--bit-depth <d>` | `output_bit_depth` | 入力維持 | `pcm16`/`16`/`pcm24`/`24`/`float32`/`32` のみ（空文字・空白のみ拒否） |

### `auto` モードおよび別名正規化の決定論的規則

- 同一入力 WAV から常に同一結果を得るため、乱数や外部状態を使わず以下の規則で決定する。
  - `mode == "speech_wsola"` または別名 `"wsola"`: `requested_mode = "speech_wsola"`, `resolved_algorithm = "wsola"`, `mode_selection_reason = "explicit_wsola"`
  - `mode == "music_phase_vocoder"` または別名 `"phase_vocoder_locked"`: `requested_mode = "music_phase_vocoder"`, `resolved_algorithm = "phase_vocoder_locked"`, `mode_selection_reason = "explicit_phase_vocoder_locked"`
  - `mode == "auto"` かつ `channels == 1`: `requested_mode = "auto"`, `resolved_algorithm = "wsola"`, `mode_selection_reason = "auto_mono_wsola"`
  - `mode == "auto"` かつ `channels == 2`: `requested_mode = "auto"`, `resolved_algorithm = "phase_vocoder_locked"`, `mode_selection_reason = "auto_stereo_phase_vocoder_locked"`
- ※ `auto` は決定論的で再現性が高いチャンネル数判定（モノラル音声＝WSOLA、ステレオ音楽＝PhaseVocoderLocked）を採用する。モノラル音楽やステレオ音声を扱う場合は、利用者が `--mode music_phase_vocoder` または `--mode speech_wsola` を明示指定する。

### 定量レポート契約（Core / CLI `--json` / MCP / IPC 共通）

- `output_path`（文字列）、`sample_rate_hz`（`u32`）、`channels`（`u32`）、`input_frames`（`u32`）、`output_frames`（`u32`）
- `input_duration_sec`（`f64`）、`output_duration_sec`（`f64`）、`actual_time_ratio`（`f64`）
- `output_bit_depth`（`"pcm16"` | `"pcm24"` | `"float32"`）
- `requested_mode`（`"auto"` | `"speech_wsola"` | `"music_phase_vocoder"`）、`resolved_algorithm`（`"wsola"` | `"phase_vocoder_locked"`）、`mode_selection_reason`（文字列）
- `time_ratio`（`f64`）、`pitch_semitones`（`f64`）、`pitch_factor`（`f64`）
- `processed_frames`（`u32`）、`transient_resets`（`u32`）、`limiter_engaged`（`bool`）
- `input_rms_db`（`f64`）、`output_rms_db`（`f64`）、`peak_linear`（`f64`）、`peak_db`（`f64`、無音時は `-120.0`）
- **計測対象定義**: `input_rms_db` / `output_rms_db` / `peak_linear` / `peak_db` は `process_pitch_time_stretch` が返す **量子化前 `f32` PCM 出力**（`report` の実測値）とする。整数 PCM（`pcm16` / `pcm24`）出力時の最終 WAV との差は量子化丸め誤差（16-bit で ±1 LSB ≈ 3.1e-5、24-bit で ±1 LSB ≈ 1.2e-7）以内であること。
- すべての浮動小数点値は `-0.0` を `+0.0` へ正規化し、非有限値を返さない。

### 安全性・原子的書出し契約

- 同一親ディレクトリに排他予約一時ファイル（`.{file_name}.shitateya-tmp-{pid}-{seq}{suffix}`）を作成し、全バイト書込み＋`sync_all()` 完了後に `rename` で原子置換する。
- 処理・検証・書込みのいずれで失敗してもガードにより一時ファイルを削除し、既存出力ファイル（バイト列完全一致）と入力ファイル（バイト列完全一致）を一切変更しない。
- 書出し直前にも出力パス安全性検査を再実行し、処理中の競合変更（TOCTOU）を防ぐ。

## シナリオ一覧（受入条件）

### S1. 音程を保った時間伸縮（タイムストレッチ）E2E

1. モノラル正弦／倍音信号（例: 220Hz + 440Hz 基音）へ `mode: "speech_wsola"`、ステレオ和音信号（例: 440Hz + 880Hz）へ `mode: "music_phase_vocoder"` を指定し、`time_ratio = 1.5` および `time_ratio = 0.75`（`pitch_semitones = 0.0`）を実行する。
2. 出力 WAV の実ヘッダ（サンプルレート・チャンネル・ビット深度・フレーム数）とレポートが完全一致し、`output_frames` が `validate_pitch_time_budget` の厳密整数値（`(input_frames as f64 * time_ratio).round() as usize`）と **誤差 0 フレームで完全一致** すること。
3. 出力 WAV の定常区間から実測した主要基本周波数誤差が PR #1311 基準に揃えて **±5.0 cents 以内** に維持され、RMS 変動が **±3.0 dB 以内**、クリッピングなし（`peak_linear <= 1.0`）であること。
4. `requested_mode`・`resolved_algorithm`・`mode_selection_reason` が契約どおり返却されること。

### S2. 速度（尺）を保った音程変更（ピッチシフト）E2E

1. `speech_wsola` および `music_phase_vocoder` の両方で `time_ratio = 1.0`、`pitch_semitones` を `+12.0` / `+7.0` / `-5.0` / `-12.0` で実行する。
2. すべてのケースで `output_frames == input_frames` が厳密一致し、`pitch_factor` が `2^(semitones/12)` と `1e-9` 以内で一致すること。
3. 出力 WAV から実測した目標基本周波数（`f0 * 2^(semitones/12)`）誤差が **±5.0 cents 以内** であること。
4. **原音残留排除**: 目標周波数と原音周波数が十分離れているシフト（例: `+7.0`, `-5.0`, `+12.0`, `-12.0` 半音）において、出力定常区間の **原音周波数成分が目標周波数成分比 -20.0 dB 以下** であること（原音漏れ・ドライ混合バグを検出）。
5. 出力が有限かつクリッピングせず、RMS が妥当範囲（入力比 **±4.0 dB 以内**）に収まること。

### S3. 複合変換・全パラメータ実効性・`auto` 決定論性・リミッター・無劣化／無音・形式＆ステレオ保持

1. `time_ratio = 1.25` かつ `pitch_semitones = 4.0` の同時適用で、`output_frames` 厳密一致（誤差 0 フレーム）と目標周波数誤差 **±5.0 cents 以内**、かつ原音残留 **-20.0 dB 以下** を同時に満たすこと。
2. `mode = "auto"` でモノラル入力が `wsola`（`auto_mono_wsola`）、ステレオ入力が `phase_vocoder_locked`（`auto_stereo_phase_vocoder_locked`）へ決定論的に選択されること。別名 `"wsola"` / `"phase_vocoder_locked"` はそれぞれ `requested_mode = "speech_wsola"` / `"music_phase_vocoder"` に正規化されること。
3. 同一入力・同一設定で 2 回実行した出力 WAV とレポートが **バイト単位で完全一致** すること。
4. **リミッター実効性**: 非制限時ピークが `> 0.3` となる実信号に対して `limiter_ceiling_linear = 0.3`（float32 出力）を指定した場合、全出力サンプル絶対値が `<= 0.3` かつ `limiter_engaged == true` となり、ゼロ出力偽陽性を防ぐため `peak_linear >= 0.25` かつ出力 RMS が非無音（例: `-20.0 dBFS` 以上）を維持すること。また `pcm16` 出力時でも量子化後の絶対値が `0.3 + 1/32767` 以下に収まること。
5. **無劣化往復・`dry_wet_mix` 中間値・無音入力**:
   - `limiter_ceiling_linear = None` 前提で、等倍無変換（`time_ratio = 1.0, pitch_semitones = 0.0`）および `dry_wet_mix = 0.0`（`time_ratio = 1.0`）で `processed_frames == 0` となり、float32 出力で入力サンプルがビット一致すること。
   - `time_ratio = 1.0, pitch_semitones = 12.0, dry_wet_mix = 0.5` では原音（f0）とシフト音（2*f0）の両成分が有意に観測され、`dry_wet_mix = 0.0` / `1.0` のどちらとも異なること。
   - 全ゼロ無音 WAV（`-0.0` 含む）を入力した際、`input_rms_db == -120.0` / `output_rms_db == -120.0` / `peak_db == -120.0` / `peak_linear == 0.0`（すべて `+0.0` 正規化）となり、出力 WAV サンプルも全ゼロであること。
6. **トランジェント保護・感度・FFT サイズ実反映**:
   - 鋭いアタック（パーカッシブなインパルス列を含むステレオ信号）に対する `music_phase_vocoder` 実行で、`preserve_transients = true` 時に `transient_resets > 0`、`preserve_transients = false` 時に `transient_resets == 0` となり出力 WAV が非同一であること。
   - `transient_sensitivity = 0.5`（高感度）と `5.0`（低感度）で `transient_resets` に有意差が出ること（または出力が変化すること）。
   - `fft_size = 1024` / `2048` / `4096` のいずれも正常完了し、少なくとも `1024` と `4096` で同一条件の出力が非同一（パラメータが実際に DSP へ伝播していること）であること。
7. **形式保持・奇数長チャンク・`.WAV` 大文字・ステレオ L/R 独立性**:
   - PCM 16-bit / PCM 24-bit / IEEE Float 32-bit / `WAVE_FORMAT_EXTENSIBLE`（PCM24・Float32）、大文字拡張子 `.WAV`、および奇数長未知 `JUNK` チャンク入り WAV を復号でき、ビット深度省略時は入力形式を保持し、明示指定（`pcm16`/`16`/`pcm24`/`24`/`float32`/`32`）時は指定形式へ正しく変換すること。
   - 奇数フレームのモノラル PCM24 出力時に `data` チャンク末尾の 1 バイトゼロパディングが付与され、`RIFF` サイズ整合（`data_bytes + 1` 含む偶数境界）を満たすこと。
   - L/R で異なる周波数（例: L=440Hz, R=660Hz）のステレオ入力を処理した際、L/R の独立性が保たれること（L 側の主成分が R 側へ入れ替わらず、逆相打消しが起きないこと）。

### S4. CLI / MCP（149 件同期）/ Tauri IPC 全入口貫通と段階的発見

1. `shitateya cli info` の `commands` と `shitateya --help`（`src-tauri/src/headless/mod.rs` 含む）に `pitch-time-stretch` が含まれ、ヘルプ文言が `149 operations` / `152 tools` を示すこと。
2. `shitateya cli pitch-time-stretch` と互換入口 `shitateya pitch-time-stretch` が同一動作し、`--json` が純粋 JSON を返すこと。`shitateya cli list-ops --json` が `total_catalog_count = 149` / `returned_count = 149` を返すこと。
3. MCP `compact` は常駐 10 ツール・12,000B 以下を維持し `audio_pitch_time_stretch` を非露出に保つこと。
4. MCP `full` は **152 ツール**（カタログ 149 + メタ 3）、`--toolset audio` は **14 ツール**（メタ 3 + audio 11）を公開し、`audio_pitch_time_stretch` を含むこと。
5. `search_tools`（`"pitch"` / `"ストレッチ"` / `category: "audio"`）、`describe_tool`、`call_tool`、直接 `tools/call` の全経路で CLI と一致する WAV・定量レポートが得られること（`catalog_discovery.rs` の `Audio` 検索語へストレッチ／ピッチ関連語を追加）。
6. Tauri IPC コマンド `audio_pitch_time_stretch` が `build_specta_builder()` / `generate_handler!` に登録され、`run_blocking` 経由で `execute_pitch_time_stretch_file` を呼び出し、`src/generated/bindings.ts` が再生成・型整合（`npx tsc --noEmit` 0 errors）していること。さらに実コマンド関数を通した正常系 E2E 貫通（出力 WAV・DTO 一致）および空文字／空白のみ・範囲外入力の厳密拒否をテストで検証すること。
7. `README.md`・`docs/agent-guide.md`・`src-tauri/src/headless/mod.rs`・`crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs`・既存 16 件数検証テスト・`src/scenarios/mcp-docs-sync.test.ts` がすべて `149` / `152` / `14`（audio 11）に同期されていること。

### S5. 異常系・セキュリティ境界・非破壊保証

1. 空文字／空白のみの `input_path` / `output_path` / `mode` / `output_bit_depth`、不存在ファイル、ディレクトリ入力、非 `.wav` 拡張子、破損ヘッダー、RIFF サイズ `< 4`、切り詰め RIFF／チャンク、チャンクサイズ桁あふれ、重複／欠落 `fmt ` / `data`、空 `data`、`block_align` 不整合、`data.len() % block_align != 0`、`WAVE_FORMAT_EXTENSIBLE` 不正（`fmt` < 40B、`valid_bits_per_sample` 不一致、未知サブフォーマット GUID）、サンプルレート範囲外（`7_999` / `192_001` Hz）、チャンネル数異常（`0ch` / `3ch`）、非有限 float32 サンプルをすべて拒否すること。
2. 事前予算超過（`validate_pitch_time_budget` による入力／出力サンプル予算超過：例 `time_ratio = 4.0` で出力が `MAX_PITCH_TIME_OUTPUT_SAMPLES` を超える条件等）をメモリ確保前に拒否すること（テストでは実ファイル巨大確保を避けドメイン境界／ヘルパー経由または最小検証で実証）。
3. 範囲外・型不正パラメータ（`time_ratio = 0.24 / 4.01 / NaN / inf`、`pitch_semitones = -24.1 / 24.1`、`fft_size = 512 / 3000`、`transient_sensitivity = 0.49 / 5.01`、`dry_wet_mix = -0.1 / 1.1`、`time_ratio = 1.5` かつ `dry_wet_mix = 0.5`、`limiter_ceiling_linear = 0.0 / -0.5 / 1.01`、未知 `mode`・未知 `output_bit_depth`、MCP JSON 型不正［`overwrite: "true"`, `time_ratio: "1.5"`, `fft_size: 2048.5` 等］、MCP 未知キー／必須欠落、CLI 未知フラグ／余剰位置引数／重複指定フラグの終了コード `2` 拒否）をすべて拒否すること。
4. 同一ファイル（直接・`./`・`../`・symlink・ハードリンク）は `overwrite: true` でも拒否。`overwrite: false` で既存ファイル・ファイル symlink・ダングリング symlink を拒否しリンク先無変更。ディレクトリ／ディレクトリ symlink は `overwrite: true` でも拒否。不存在の親ディレクトリは自動作成せず拒否。`overwrite: true` 時のファイル symlink はリンク先ファイルを変更せず symlink エントリ自体を置換すること。
5. すべての失敗ケースで既存番兵出力ファイルと入力ファイルがバイト単位で変化せず、`.shitateya-tmp-*` 一時ファイルが 0 件であること。

### S6. 品質ゲート・Ubuntu Clippy 先回り

1. `catalog_presets_qa_1177_scenarios`、`pitch_time_stretch_e2e_1357_scenarios`、既存 MCP 検証テスト一式（`mcp_progressive_discovery_scenarios`, `audio_dsp_mcp_70_scenarios`, `spectral_denoise_e2e_1296_scenarios` 等）、`src/scenarios/mcp-docs-sync.test.ts` がすべて通過すること。
2. `cargo clippy --workspace --all-targets -- -D warnings` が 0 warnings（`needless_range_loop` / `useless_vec` / `manual_is_multiple_of` 回避済み）、`cargo fmt --all -- --check`・`python3 scripts/arch-check.py`・`npx tsc --noEmit` がすべて通過すること。
