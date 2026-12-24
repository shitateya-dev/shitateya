# 利用者シナリオ：音声修復（スペクトルノイズ除去・電源ハム除去・デプロッシブ・ディエッサー）の E2E 接続（Issue #1296）

## 目的と対象利用者

- **ナレーション・動画音声仕上げ担当者**: YouTube 解説動画・広告ナレーション・インタビュー収録後の WAV ファイルに対して、背景の定常ノイズ（ノイズ学習区間指定または自動推定）、50Hz／60Hz 電源ハムとその倍音、マイクの吹かれ音（ポップ）、強い歯擦音（サ行等）をコマンドラインから一括除去し、修復済み WAV ファイルと処理レポート（処理フレーム数・適用ハム周波数・最大抑圧量・入出力 RMS／ピーク等）を受け取りたい。
- **AI エージェント・自動バッチ処理担当者**: MCP ツール（`restore_voice_audio`）経由で同一の純 Rust 音声修復エンジンを呼び出し、入力 WAV と処理オプションを渡して修復済み WAV と定量レポートを安全に取得したい。破損ファイル・異常パラメータ・上書き未許可・危険な出力先に対して既存ファイルを破壊せず、一時残骸も残さず確実に拒否されることを機械検証したい。

## 対象範囲と非対象範囲

- **対象**:
  - `crates/shitateya-core` の純 Rust WAV 入出力＆安全性検証ブリッジ（`restore_voice_audio_file`）
  - 既存の純 Rust MIT 音声修復エンジン（`estimate_noise_profile` / `restore_voice_pcm`）への接続
  - Tauri IPC コマンド（`restore_voice_audio`）および `export_bindings` による `src/generated/bindings.ts` 再生成
  - ヘッドレス CLI サブコマンド（`shitateya [cli] restore-voice`）
  - MCP ツール（`restore_voice_audio`、`audio` カテゴリ配置・`compact` 非露出）およびカタログ総数同期（`145 -> 146` カタログ / `148 -> 149` フル）
- **非対象（並行 PR との非接触境界）**:
  - `src/features/` 配下の全フロントエンドパネル（更新するのは自動生成 `src/generated/bindings.ts` のみ）
  - `crates/shitateya-core/src/features/render/`、`crates/shitateya-core/src/features/scene3d/`
  - `Cargo.toml` / `Cargo.lock`（新規クレート追加なし・MIT 厳守）
  - 既存の `stem_export.rs` のモノラル→ステレオ強制展開・ステレオ 16/24-bit 限定仕様（本ブリッジで元チャンネル数と 16/24-bit PCM・32-bit float を保持）

## 共通契約（全入口で統一）

### WAV 入出力・チャンネル・ビット深度契約

- **対応入力 WAV**: RIFF/WAVE コンテナの非圧縮 PCM 16-bit / 24-bit、IEEE Float 32-bit、および対応サブフォーマット GUID を持つ `WAVE_FORMAT_EXTENSIBLE (0xFFFE)`。未知チャンク（`bext`, `JUNK`, `LIST` 等）は奇数バイトパディング込みでスキップする。
- **チャンネル数**: `1..=8` チャンネルを元チャンネル数のまま保持してインターリーブ `f32` PCM へ復号し、修復後も同じチャンネル数で出力する（`decode_wav_pcm` のようなモノラル→ステレオ強制展開を行わない）。
- **出力ビット深度（`output_bit_depth` / `--bit-depth`）**:
  - 省略時（`auto`）: 入力 WAV のビット深度／形式（`pcm16` / `pcm24` / `float32`）を保持する。
  - 明示指定: `pcm16`（`"16"` / `"pcm16"`）、`pcm24`（`"24"` / `"pcm24"`）、`float32`（`"32"` / `"float32"`）のみ受理。それ以外は明示エラーで拒否する。
- **読み込み前サイズ・メモリ上限ガード**:
  - ファイルサイズ上限: `MAX_RESTORE_WAV_FILE_BYTES`（`MAX_RESTORE_SAMPLES * 4 + 64 MiB`、最大 4 GiB 未満）および `MAX_RESTORE_SAMPLES`（48kHz ステレオ約 10 分相当）をヒープ確保前・デコード前に検証し、巨大／破損／チャンクサイズ溢れ・`block_align` 不整合・非有限 float 値・空 `data` チャンクを拒否する。
  - RIFF 出力上限: 4 GiB RIFF 上限（`RIFF_MAX_FILE_BYTES`）を超える出力は書き出し前に拒否する。

### パラメータ契約（全入口共通）

| 項目 | CLI オプション | MCP / IPC キー | 既定値 | 有効範囲・拒否条件 |
| :--- | :--- | :--- | :--- | :--- |
| 入力 WAV | `--input <path>` | `input_path` | 必須 | 空文字・不存在・非通常ファイル・非 WAV・破損・上限超過 |
| 出力 WAV | `--output <path>` | `output_path` | 必須 | 空文字・親ディレクトリ不存在・非ディレクトリ親・ディレクトリ／ディレクトリ symlink・同一パス（symlink 解決後含む）・`!overwrite` 時の既存ファイル／ダングリング symlink |
| 上書き許可 | `--overwrite` | `overwrite` | `false` | 真偽値以外を拒否。`true` でもディレクトリ／ディレクトリ symlink・入出力同一パスは拒否 |
| 出力ビット深度 | `--bit-depth <pcm16\|pcm24\|float32\|16\|24\|32>` | `output_bit_depth` | 入力維持 | 指定以外の値 |
| ノイズ学習開始秒 | `--noise-start <sec>` | `noise_profile_start_sec` | `None` | 有限・`>= 0`・`end` と対で指定・入力長以内・区間が STFT フレーム抽出に十分な長さ |
| ノイズ学習終了秒 | `--noise-end <sec>` | `noise_profile_end_sec` | `None` | 有限・`> start`・`start` と対で指定・入力長以内 |
| スペクトル除去有効 | `--no-denoise`（`false`） | `denoise_enabled` | `true` | 真偽値以外 |
| FFT サイズ | `--fft-size <n>` | `fft_size` | `1024` | 2 のべき乗かつ `256..=4096` |
| ノイズ低減量 | `--reduction-db <db>` | `reduction_db` | `18.0` | `0.0..=36.0`（非有限値拒否） |
| 感度 | `--sensitivity <v>` | `sensitivity` | `1.5` | `0.5..=4.0`（非有限値拒否） |
| 時間平滑化 | `--smoothing <v>` | `smoothing` | `0.80` | `0.0..=0.98`（非有限値拒否） |
| スペクトル床 | `--spectral-floor-db <db>` | `spectral_floor_db` | `-24.0` | `-60.0..=0.0`（非有限値拒否） |
| 自動ノイズ床推定 | `--no-auto-noise`（`false`） | `auto_noise_floor` | `true` | `reduction_db > 0` かつ `denoise_enabled` かつノイズ学習区間なし時に `false` なら拒否 |
| 自動推定パーセンタイル | `--auto-noise-percentile <v>` | `auto_noise_percentile` | `0.15` | `0.05..=0.5`（非有限値拒否） |
| ステレオ／多chリンク | `--no-link-channels`（`false`） | `link_stereo_gain` | `true` | 真偽値以外 |
| 電源ハム除去有効 | `--hum-removal` | `hum_enabled` | `false` | 真偽値以外 |
| 電源周波数 | `--hum-hz <50\|60>` | `hum_frequency_hz` | `50` | `50` または `60` のみ |
| ハム倍音数 | `--hum-harmonics <1-5>` | `hum_harmonics` | `5` | `1..=5` |
| ハムノッチ Q | `--hum-q <5-100>` | `hum_q` | `20.0` | `5.0..=100.0` |
| ハム段数 | `--hum-stages <1-4>` | `hum_stages` | `2` | `1..=4` |
| デプロッシブ有効 | `--de-plosive` | `de_plosive_enabled` | `false` | 真偽値以外 |
| デプロッシブ遮断周波数 | `--de-plosive-cutoff-hz <hz>` | `de_plosive_cutoff_hz` | `110.0` | `60.0..=200.0`（有効時はナイキストの 45% 未満） |
| デプロッシブしきい値 | `--de-plosive-threshold-db <db>` | `de_plosive_threshold_db` | `-24.0` | `-60.0..=0.0` |
| デプロッシブ最大低減量 | `--de-plosive-max-reduction-db <db>` | `de_plosive_max_reduction_db` | `18.0` | `0.0..=36.0` |
| デプロッシブ attack / release | `--de-plosive-attack-ms` / `--de-plosive-release-ms` | `de_plosive_attack_ms` / `de_plosive_release_ms` | `2.0` / `60.0` | `0.2..=30.0` / `5.0..=300.0` |
| ディエッサー有効 | `--de-esser` | `de_esser_enabled` | `false` | 真偽値以外 |
| ディエッサー帯域 | `--de-esser-low-hz` / `--de-esser-high-hz` | `de_esser_low_hz` / `de_esser_high_hz` | `4000.0` / `10000.0` | `2000..=10000` / `3000..=16000`、`low < high`、有効時はナイキスト×0.95 未満 |
| ディエッサーしきい値 / 比率 / 最大低減 | `--de-esser-threshold-db` / `--de-esser-ratio` / `--de-esser-max-reduction-db` | `de_esser_threshold_db` / `de_esser_ratio` / `de_esser_max_reduction_db` | `-20.0` / `4.0` / `12.0` | `-60..=0` / `1.0..=12.0` / `0.0..=36.0` |
| ディエッサー attack / release | `--de-esser-attack-ms` / `--de-esser-release-ms` | `de_esser_attack_ms` / `de_esser_release_ms` | `1.0` / `35.0` | `0.1..=20.0` / `5.0..=250.0` |

※ ノイズ学習区間（`noise_profile_start_sec` / `noise_profile_end_sec`）の片方のみ指定、または `start >= end`、`end` が入力音声長を超える場合は、自動推定へフォールバックせず必ず明示エラーで拒否する。

### 安全性・原子的書き込み契約

- 排他的予約一時ファイル（同一親ディレクトリ内）へ全バイトを書き出して `sync_all()` した後に `rename` で置換する。
- 書き込み・検証・処理のいずれが失敗しても、`TempOutputFileGuard` により一時ファイルを確実に削除し、既存出力ファイルの内容（SHA-256）を一切変更しない。
- `fs::symlink_metadata(output_path)` を用いることで、リンク切れ（ダングリング）シンボリックリンクも `!overwrite` で拒否する。
- `fs::metadata(output_path)` および `symlink_metadata` により、出力先がディレクトリまたはディレクトリを指すシンボリックリンクの場合は `overwrite: true` でも拒否する。
- 入力と出力が同一ファイル（相対パス正規化・symlink 解決後・Unix の dev/ino 一致含む）の場合は `overwrite: true` でも拒否する。
- 親ディレクトリが存在しない場合、自動作成せず明示エラーで拒否する。
- 出力レポート（JSON / IPC DTO）のカウント系フィールドはすべて非 nullable な `u32`（`sample_rate_hz`, `channels`, `frames`, `processed_stft_frames`, `noise_profile_frames`）、または JS 安全整数 `f64` で表現する。`output_bit_depth` は実際に出力した形式（`"pcm16"` / `"pcm24"` / `"float32"`）を返す。

## シナリオ一覧（受入条件）

### S1. CLI 経由の音声修復 E2E（定量品質検証）

1. **`shitateya cli restore-voice`（および互換入口 `shitateya restore-voice`）** で定常白色ノイズ混入 WAV を処理する。
   - **明示ノイズ区間学習**（`--noise-start 0.0 --noise-end 0.5`）および **自動ノイズ床推定**（区間省略）の両経路で、出力 WAV が元音声より **SNR +10.0 dB 以上改善** し、`used_auto_noise_profile` フラグがそれぞれ `false` / `true`、`noise_profile_frames > 0`、`processed_stft_frames > 0` となること。
2. **50Hz / 60Hz 電源ハム＋倍音除去**（`--hum-removal --hum-hz 50` および `60`、`--no-denoise`）。
   - ハム基本波＋倍音エネルギーが **25.0 dB 以上減衰** し、同時に含まれる 440Hz および 1kHz の正弦波成分の振幅減衰が **1.5 dB 未満** で保持されること。
   - レポートの `applied_hum_harmonics_hz` に実際に適用した倍音周波数配列が入ること。
3. **歯擦音抑圧（ディエッサー）＋吹かれ音抑圧（デプロッシブ）**（`--de-esser --de-plosive --no-denoise`）。
   - 7kHz 帯の強い歯擦音バーストが有意に減衰（`max_de_esser_reduction_db >= 4.0` かつ出力高域 RMS が入力比 -3.0 dB 以下低減）され、60Hz 低域ポップバーストが抑圧（`max_de_plosive_reduction_db >= 4.0` かつポップ区間低域ピークが -3.0 dB 以下低減）されること。
4. **抑圧ゼロ設定での無劣化往復**:
   - 16-bit PCM WAV（`--reduction-db 0`、ハム／デプロッシブ／ディエッサー無効）で入出力の **SNR >= 90.0 dB**。
   - 32-bit IEEE float WAV（同設定）で入出力の **SNR >= 100.0 dB**。
   - モノラル（1ch）入力はモノラル（1ch）のまま、ステレオ（2ch）入力はステレオ（2ch）のまま、4ch 入力は 4ch のまま出力されること。
5. `--json` 指定時、成功時は構造化 JSON レポートを標準出力へ返し終了コード 0 となること。`shitateya cli info` の `commands` と `usage_text()` に `restore-voice` が登録されていること。

### S2. MCP ツール経由の音声修復 E2E とカタログ 146 件同期

1. 新規 MCP ツール `restore_voice_audio` を `audio` カテゴリへ追加する。
   - 既定 `compact` モードの `tools/list` には露出させず（10 ツール常駐・12,000 B 以下維持）、段階的発見（`search_tools` / `describe_tool` / `call_tool`）、直接 `tools/call`、`shitateya cli list-ops` / `describe-op` で利用できること。
   - MCP ツール総数が **カタログ `145 -> 146` 件**、**フル公開 `148 -> 149` 件** へ、`agent_bridge/domain/mod.rs`・`catalog_discovery.rs`（`limit.maximum: 146`・説明文・カテゴリ件数）・`docs/agent-guide.md`・`README.md`・`crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs` および `src-tauri/tests/` 配下の全 MCP 総数検証テスト（`mcp_progressive_discovery_scenarios.rs` の `--toolset`・`limit` 含む）で 100% 同期されていること。
2. MCP `restore_voice_audio` 経由で以下が CLI と同一の定量基準を満たすこと。
   - 明示ノイズ学習区間および自動ノイズ床推定での **SNR +10.0 dB 以上改善**
   - 50Hz / 60Hz ハム＋倍音 **25.0 dB 以上減衰** かつ 440Hz / 1kHz 保持
   - 7kHz 歯擦音減衰 & 60Hz ポップ抑圧
   - 16-bit PCM 無劣化往復（`SNR >= 90 dB`）および 32-bit float 無劣化往復（`SNR >= 100 dB`）

### S3. 異常系・セキュリティ・非破壊拒否

CLI および MCP の双方で以下がすべて非ゼロ／エラーで拒否され、既存出力ファイルの SHA-256 が不変であり、親ディレクトリに `.shitateya-tmp-*` 一時ファイルが残らないこと。

1. 存在しない入力 WAV、非 `.wav` 拡張子、破損ヘッダー（非 RIFF、切り詰め、チャンクサイズ溢れ、`block_align` 不整合、非有限 float サンプル、空 data チャンク）。
2. 異常パラメータ（未知 MCP キー、型違い、`NaN`/範囲外値、2 のべき乗でない `fft_size`、`hum_frequency_hz` が `50`/`60` 以外、ノイズ学習区間の片方のみ指定・`start >= end`・入力長超過、`auto_noise_floor: false` かつノイズ学習区間なし、`de_esser.low_hz >= high_hz`、ナイキスト超過）。
3. 危険・不正な出力先:
   - 既存通常ファイルへの `!overwrite` 拒否（既存ファイル SHA-256 不変）
   - 既存ダングリング symlink への `!overwrite` 拒否（symlink 本体が保持されること）
   - 既存ディレクトリおよびディレクトリ symlink への拒否（`overwrite: true` でも拒否）
   - 入力 WAV と同一パス（相対パス・symlink 解決後含む）への拒否（`overwrite: true` でも拒否）
   - 存在しない親ディレクトリへの拒否（ディレクトリ自動作成なし）
4. `overwrite: true` で既存通常ファイルを置き換える場合、成功時に更新され、処理失敗時（例：異常パラメータや破損入力）には既存通常ファイルが SHA-256 不変で保護されること。

### S4. Tauri IPC 契約と自動生成型同期

1. `src-tauri/src/contracts/spectral_denoise.rs` に IPC 入出力型を定義し、`src-tauri/src/commands/audio_dsp.rs` の `#[tauri::command] #[specta::specta] pub async fn restore_voice_audio(...)` を `run_blocking` 経由で `shitateya_core::app::execute_restore_voice_audio_file` に接続し、`src-tauri/src/lib.rs` の `build_specta_builder()` と `generate_handler!` に登録する。
2. `export_bindings` により `src/generated/bindings.ts` を自動再生成し、カウント系フィールドが非 nullable な `number`（Rust `u32`）で出力され、`npx tsc --noEmit` が 0 エラーで通ること。
3. 並行 PR の非接触領域（`src/features/`, `crates/shitateya-core/src/features/render/`, `crates/shitateya-core/src/features/scene3d/`）および `Cargo.toml` / `Cargo.lock` に一切変更が入っていないこと。
