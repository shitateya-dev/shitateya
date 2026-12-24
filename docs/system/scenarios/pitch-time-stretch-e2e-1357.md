# 利用者シナリオ：音程独立タイムストレッチ＆ピッチシフトの実音声 WAV E2E 接続（Issue #1357）

## 目的と対象利用者

- **動画編集者・音声仕上げ担当者**: ナレーションや BGM の尺を映像尺へ合わせるタイムストレッチ（音程保持）や、楽曲のキーだけを変えるピッチシフト（速度保持）を、別ツールへ持ち出すことなくコマンドラインから実音声 WAV ファイルへ直接実行し、処理済み WAV と定量品質レポート（入力／出力フレーム数・尺・実測倍率・選択アルゴリズム・ピッチ係数・トランジェントリセット数・リミッター作動・RMS／ピーク）を安全に受け取りたい。
- **AI エージェント・自動バッチ処理担当者**: MCP ツール（`audio_pitch_time_stretch`）およびデスクトップ IPC（`audio_pitch_time_stretch`）から同一の純 Rust エンジンを呼び出し、入力音声を破壊せず新しい出力 WAV と定量レポートを取得したい。破損ファイル・範囲外パラメータ・上書き未許可・同一パス・シンボリックリンク攻撃に対して既存出力を一切壊さず一時ファイルも残さないことを機械検証したい。

## 対象範囲と非対象範囲

- **対象**:
  - `crates/shitateya-core/src/app/pitch_time_stretch_bridge.rs` および `crates/shitateya-core/src/app/mod.rs` での実音声 WAV 入出力＆安全性検証ブリッジ（`execute_pitch_time_stretch_file`）
  - `main` マージ済みの純 Rust エンジン `crates/shitateya-core/src/features/audio_dsp/domain/pitch_time_stretch.rs`（#1311：`process_pitch_time_stretch` / `validate_pitch_time_budget`）のそのままの利用
  - MCP ツール `audio_pitch_time_stretch`（`audio` カテゴリ配置・`compact` 非露出）およびカタログ総数同期（**カタログ `148 -> 149` 件**、**フル公開 `151 -> 152` 件**、`--toolset audio` **`13 -> 14` 件［メタ 3 + audio 11］**）
  - ヘッドレス CLI サブコマンド（`shitateya [cli] pitch-time-stretch` および互換トップレベル `shitateya pitch-time-stretch`）
  - Tauri IPC コマンド（`audio_pitch_time_stretch`、`src-tauri/src/contracts/pitch_time_stretch.rs` / `contracts/mod.rs` 再公開、`export_bindings` による `src/generated/bindings.ts` 再生成）
  - `README.md`・`docs/agent-guide.md`・`crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs`・`src-tauri/tests/` 配下既存 16 件数検証テストおよび新規 `src-tauri/tests/pitch_time_stretch_e2e_1357_scenarios.rs` の完全同期
- **非対象（並行 PR との非接触境界・未対応項目の明示）**:
  - `crates/shitateya-core/src/features/audio_dsp/domain/`（並行 PR `#1342` との衝突回避のため一切編集しない）
  - **フォルマント保護（formant preservation）**: 既存ドメインエンジン `#1311` にはフォルマント保護パラメータ／フィルタが未実装であるため、本 PR では疑似パラメータを新設せず、実在する処理モード（`auto` / `speech_wsola` / `music_phase_vocoder`）・時間伸縮・半音シフト・トランジェント保護・ドライ／ウェット混合・ピークリミッターを忠実に公開する（フォルマント保護は `#1342` マージ後の別課題として記録する）。
  - `crates/shitateya-core/src/features/render/domain/`、`crates/shitateya-core/src/features/timeline/domain/`、`src/features/`（更新するのは自動生成 `src/generated/bindings.ts` のみ）
  - `Cargo.toml` / `Cargo.lock`（新規外部クレート追加なし）

## ボーイスカウト調査の結論

- **結論**: 先行別 Issue 切り出し不要（局所実装で完結）。
- **根拠**: 既存 `spectral_denoise_bridge.rs` は `1..=8ch` 音声修復向けで、`pitch_time_stretch.rs` は `1..=2ch`・入出力サンプル上限が独立している。既存ブリッジの WAV I/O 共通化は本丸と独立した構造整理であり、本件で `spectral_denoise_bridge.rs` や `audio_dsp/domain/` を触ると既存機能への波及および並行 PR `#1342` との衝突リスクが高まるため、将来的な共通化候補として記録するにとどめ、本件は新規ブリッジ追加と各入口の薄い接続に限定する。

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
  - 切り詰め RIFF／チャンク・チャンクサイズ桁あふれ・重複／欠落 `fmt ` または `data`・空 `data`・`block_align` 不整合・`data.len() % block_align != 0`・非有限 float32 サンプルを拒否する。

### パラメータ契約（全入口共通）

| 項目 | CLI オプション | MCP / IPC キー | 既定値 | 有効範囲・拒否条件 |
| :--- | :--- | :--- | :--- | :--- |
| 入力 WAV | `--input <path>` | `input_path` | 必須 | 空文字・空白のみ・不存在・非通常ファイル・非 `.wav`・破損・上限超過。有効な `.wav` を指す symlink は解決して読込可 |
| 出力 WAV | `--output <path>` | `output_path` | 必須 | 空文字・空白のみ・非 `.wav`・親ディレクトリ不存在／非ディレクトリ・ディレクトリ／ディレクトリ symlink・同一ファイル（symlink 解決後・Unix dev/ino 一致含む）・`!overwrite` 時の既存ファイル／ファイル symlink／ダングリング symlink |
| 上書き許可 | `--overwrite` | `overwrite` | `false` | 真偽値以外を拒否。`true` でもディレクトリ／ディレクトリ symlink・同一ファイルは拒否。`true` 時のファイル symlink / ダングリング symlink はリンク先を破壊せず symlink エントリ自体を `rename` で置換 |
| 処理モード | `--mode <m>` | `mode` | `"auto"` | `"auto"`・`"speech_wsola"`（別名 `"wsola"`）・`"music_phase_vocoder"`（別名 `"phase_vocoder_locked"`）のみ受理。空文字・空白のみ・未知文字列を拒否 |
| 時間伸縮倍率 | `--time-ratio <r>` | `time_ratio` | `1.0` | 有限・`0.25..=4.0`（尺倍率: `> 1.0` で延長・減速、`< 1.0` で短縮・高速化） |
| 半音変更量 | `--pitch-semitones <s>` | `pitch_semitones` | `0.0` | 有限・`-24.0..=24.0`（`+12.0` = 1 オクターブ上、`-12.0` = 1 オクターブ下） |
| FFT サイズ | `--fft-size <n>` | `fft_size` | `2048` | `1024` / `2048` / `4096` のみ |
| トランジェント保護 | `--no-preserve-transients`（`false`） | `preserve_transients` | `true` | 真偽値以外を拒否 |
| トランジェント感度 | `--transient-sensitivity <v>` | `transient_sensitivity` | `1.5` | 有限・`0.5..=5.0` |
| ドライ／ウェット混合 | `--dry-wet-mix <v>` | `dry_wet_mix` | `1.0` | 有限・`0.0..=1.0`。`time_ratio != 1.0` 時に `< 1.0` の場合は拒否 |
| リミッター上限 | `--limiter-ceiling-linear <v>` | `limiter_ceiling_linear` | `None` | 指定時は有限かつ `(0.0, 1.0]` |
| 出力ビット深度 | `--bit-depth <d>` | `output_bit_depth` | 入力維持 | `pcm16`/`16`/`pcm24`/`24`/`float32`/`32` のみ（空文字・空白のみ拒否） |

### `auto` モードの決定論的選択規則

- 同一入力 WAV から常に同一結果を得るため、乱数や外部状態を使わず以下の規則で決定する。
  - `mode == "speech_wsola"`（または `"wsola"`）: `PitchTimeAlgorithm::Wsola`（`mode_selection_reason = "explicit_wsola"`）
  - `mode == "music_phase_vocoder"`（または `"phase_vocoder_locked"`）: `PitchTimeAlgorithm::PhaseVocoderLocked`（`mode_selection_reason = "explicit_phase_vocoder_locked"`）
  - `mode == "auto"` かつ `channels == 1`: `PitchTimeAlgorithm::Wsola`（`mode_selection_reason = "auto_mono_wsola"`）
  - `mode == "auto"` かつ `channels == 2`: `PitchTimeAlgorithm::PhaseVocoderLocked`（`mode_selection_reason = "auto_stereo_phase_vocoder_locked"`）

### 定量レポート契約（Core / CLI `--json` / MCP / IPC 共通）

- `output_path`（文字列）、`sample_rate_hz`（`u32`）、`channels`（`u32`）、`input_frames`（`u32`）、`output_frames`（`u32`）
- `input_duration_sec`（`f64`）、`output_duration_sec`（`f64`）、`actual_time_ratio`（`f64`）
- `output_bit_depth`（`"pcm16"` | `"pcm24"` | `"float32"`）
- `requested_mode`（`"auto"` | `"speech_wsola"` | `"music_phase_vocoder"`）、`resolved_algorithm`（`"wsola"` | `"phase_vocoder_locked"`）、`mode_selection_reason`（文字列）
- `time_ratio`（`f64`）、`pitch_semitones`（`f64`）、`pitch_factor`（`f64`）
- `processed_frames`（`u32`）、`transient_resets`（`u32`）、`limiter_engaged`（`bool`）
- `input_rms_db`（`f64`）、`output_rms_db`（`f64`）、`peak_linear`（`f64`）、`peak_db`（`f64`、無音時は `-120.0`）
- すべての浮動小数点値は `-0.0` を `+0.0` へ正規化し、非有限値を返さない。

### 安全性・原子的書出し契約

- 同一親ディレクトリに排他予約一時ファイル（`.{file_name}.shitateya-tmp-{pid}-{seq}{suffix}`）を作成し、全バイト書込み＋`sync_all()` 完了後に `rename` で原子置換する。
- 処理・検証・書込みのいずれで失敗してもガードにより一時ファイルを削除し、既存出力ファイル（バイト列完全一致）と入力ファイル（バイト列完全一致）を一切変更しない。
- 書出し直前にも出力パス安全性検査を再実行し、処理中の競合変更（TOCTOU）を防ぐ。

## シナリオ一覧（受入条件）

### S1. 音程を保った時間伸縮（タイムストレッチ）E2E

1. モノラル音声（例: 220Hz / 440Hz 基音）へ `mode: "speech_wsola"`、ステレオ音楽（例: 440Hz + 880Hz 和音）へ `mode: "music_phase_vocoder"` を指定し、`time_ratio = 1.5` および `time_ratio = 0.75`（`pitch_semitones = 0.0`）を実行する。
2. 出力 WAV の実ヘッダ（サンプルレート・チャンネル・ビット深度・フレーム数）とレポートが一致し、`output_frames` が `(input_frames * time_ratio).round()` から **±1 フレーム以内** であること。
3. 出力 WAV から実測した主要基本周波数が入力比 **±2.0%（約 ±0.35 半音）以内** に維持され、RMS 変動が **±3.0 dB 以内**、クリッピングなし（`peak_linear <= 1.0`）であること。
4. `requested_mode`・`resolved_algorithm`・`mode_selection_reason` が指定どおり返却されること。

### S2. 速度（尺）を保った音程変更（ピッチシフト）E2E

1. `speech_wsola` および `music_phase_vocoder` の両方で `time_ratio = 1.0`、`pitch_semitones` を `+12.0` / `+7.0` / `-5.0` / `-12.0` で実行する。
2. すべてのケースで `output_frames == input_frames` が厳密に一致し、`pitch_factor` が `2^(semitones/12)` と `1e-9` 以内で一致すること。
3. 出力 WAV から実測した主要基本周波数が期待値 `f0 * 2^(semitones/12)` から **±2.0% 以内** であること。
4. 出力が有限かつクリッピングせず、RMS が妥当範囲（入力比 **±4.0 dB 以内**）に収まること。

### S3. 複合変換・`auto` 決定論性・リミッター・無劣化往復・形式＆奇数長チャンク保持

1. `time_ratio = 1.25` かつ `pitch_semitones = 4.0` の同時適用で、出力尺と主要基本周波数の両方が同時に目標範囲内（±1 フレーム・±2.0%）へ収まること。
2. `mode = "auto"` でモノラル入力が `wsola`（`auto_mono_wsola`）、ステレオ入力が `phase_vocoder_locked`（`auto_stereo_phase_vocoder_locked`）へ決定論的に選択されること。
3. 同一入力・同一設定で 2 回実行した出力 WAV とレポートが **バイト単位で完全一致** すること。
4. `limiter_ceiling_linear = 0.3` 指定時（float32 出力）、全出力サンプル絶対値が `0.3` 以下かつ `limiter_engaged == true` となること。
5. 等倍無変換（`time_ratio = 1.0, pitch_semitones = 0.0`）および `dry_wet_mix = 0.0`（`time_ratio = 1.0`）で `processed_frames == 0` となり、float32 出力で入力サンプルがビット一致すること。
6. PCM 16-bit / PCM 24-bit / IEEE Float 32-bit / `WAVE_FORMAT_EXTENSIBLE`（PCM24・Float32）および奇数長未知 `JUNK` チャンク入り WAV を復号でき、ビット深度省略時は入力形式を保持し、明示指定時は指定形式へ正しく変換すること。

### S4. CLI / MCP（149 件同期）/ Tauri IPC 全入口貫通と段階的発見

1. `shitateya cli info` の `commands` と `--help` に `pitch-time-stretch` が含まれ、ヘルプ文言が `149 operations` / `152 tools` を示すこと。
2. `shitateya cli pitch-time-stretch` と互換入口 `shitateya pitch-time-stretch` が同一動作し、`--json` が純粋 JSON を返すこと。
3. MCP `compact` は常駐 10 ツール・12,000B 以下を維持し `audio_pitch_time_stretch` を非露出に保つこと。
4. MCP `full` は **152 ツール**（カタログ 149 + メタ 3）、`--toolset audio` は **14 ツール**（メタ 3 + audio 11）を公開し、`audio_pitch_time_stretch` を含むこと。
5. `search_tools`（`"pitch"` / `"ストレッチ"` / `category: "audio"`）、`describe_tool`、`call_tool`、直接 `tools/call` の全経路で CLI と一致する WAV・定量レポートが得られること。
6. Tauri IPC コマンド `audio_pitch_time_stretch` が `build_specta_builder()` / `generate_handler!` に登録され、`src/generated/bindings.ts` が再生成・型整合（`npx tsc --noEmit` 0 errors）しており、空文字・空白のみパラメータを厳密拒否すること。
7. `README.md`・`docs/agent-guide.md`・`catalog_presets_qa_1177_scenarios.rs`・既存 16 件数検証テストがすべて `149` / `152` / `14`（audio 11）に同期されていること。

### S5. 異常系・セキュリティ境界・非破壊保証

1. 空文字／空白のみの `input_path` / `output_path` / `mode` / `output_bit_depth`、不存在ファイル、ディレクトリ入力、非 `.wav` 拡張子、破損ヘッダー、切り詰め RIFF／チャンク、重複／欠落 `fmt ` / `data`、空 `data`、`block_align` 不整合、3ch 以上・0ch、非有限 float32 サンプルをすべて拒否すること。
2. 範囲外パラメータ（`time_ratio = 0.24 / 4.01 / NaN / inf`、`pitch_semitones = -24.1 / 24.1`、`fft_size = 512 / 3000`、`transient_sensitivity = 0.49 / 5.01`、`dry_wet_mix = -0.1 / 1.1`、`time_ratio = 1.5` かつ `dry_wet_mix = 0.5`、`limiter_ceiling_linear = 0.0 / -0.5 / 1.01`、未知 `mode`・未知 `output_bit_depth`、MCP 未知キー／必須欠落、CLI 未知フラグ／余剰位置引数）をすべて拒否すること。
3. 同一ファイル（直接・`./`・`../`・symlink・ハードリンク）は `overwrite: true` でも拒否。`overwrite: false` で既存ファイル・ファイル symlink・ダングリング symlink を拒否しリンク先無変更。ディレクトリ／ディレクトリ symlink は `overwrite: true` でも拒否。不存在の親ディレクトリは自動作成せず拒否。`overwrite: true` 時のファイル symlink はリンク先ファイルを変更せず symlink エントリ自体を置換すること。
4. すべての失敗ケースで既存番兵出力ファイルと入力ファイルがバイト単位で変化せず、`.shitateya-tmp-*` 一時ファイルが 0 件であること。

### S6. 品質ゲート・Ubuntu Clippy 先回り

1. `catalog_presets_qa_1177_scenarios`、`pitch_time_stretch_e2e_1357_scenarios`、既存 MCP 検証テスト一式（`mcp_progressive_discovery_scenarios`, `audio_dsp_mcp_70_scenarios`, `spectral_denoise_e2e_1296_scenarios` 等）がすべて通過すること。
2. `cargo clippy --workspace --all-targets -- -D warnings` が 0 warnings（`needless_range_loop` / `useless_vec` / `manual_is_multiple_of` 回避済み）、`cargo fmt --all -- --check`・`python3 scripts/arch-check.py`・`npx tsc --noEmit` がすべて通過すること。
