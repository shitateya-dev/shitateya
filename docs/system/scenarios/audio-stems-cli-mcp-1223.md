# 利用者シナリオ: 作品 `.sht` からの音声ステム一括書き出し（CLI / MCP / Tauri IPC 接続）

- 関連 Issue: #1223
- 対象機能: 音声ステム一括書き出しのエンドツーエンド接続（コンポジションルート `ShitateyaApp::export_audio_stems`・CLI `export-audio-stems`・MCP `export_audio_stems`・Tauri IPC `export_audio_stems`）
- 今回のスコープと境界（Part 3、`Closes #1223` で完結）:
  - **本 PR の責務**: すでに `origin/main` へマージ済みの Part 1（PR #1230: フロントエンドパネル）および Part 2（PR #1238: 純 Rust バックエンドエンジン）を、実際の `.sht` 作品のタイムラインデータと CLI / MCP / Tauri IPC の 3 入口へ接続し、**1 回の操作で役割別 WAV 一式と納品チェックシート（JSON / Markdown / CSV）を安全に生成・検証できる状態**で Issue #1223 を完結させる。
  - **非変更範囲（競合回避）**: レンダリング基盤、画像入出力、共有素材ライブラリー、3D、および画面実装ファイルは変更しない（Tauri 契約の自動生成型定義 `src/generated/bindings.ts` のみ同期更新）。新規外部クレートは追加しない。

## 背景と目的

広告動画・YouTube・アニメなどの音声仕上げ・納品担当者や AI エージェントが、`.sht` 作品ファイルを開くだけで「セリフ」「BGM」「効果音」「環境音」「全体ミックス」「国際版 M&E」の分離 WAV 一式と合否チェックシートを 1 回の CLI コマンド・MCP ツール呼び出し・デスクトップ IPC 呼び出しから書き出せるようにする。ミュート戻し忘れ・ソロ残留・音漏れ・音割れ・設定ミスによる既存ファイル破壊を防ぎ、そのまま納品判断ができる結果を得ることを目的とする。

## シナリオ 1: `.sht` 作品から CLI 1 コマンドでプリセット／個別指定の分離ステム一式を書き出す

1. 音声仕上げ担当者が、セリフ・BGM・効果音・環境音の各トラック（WAV 実素材、および必要に応じたゲイン・パン・トリム・フェード・ミュート・ダッキングルール付き）を含む `.sht` 作品を用意する。
2. 担当者が端末から `shitateya export-audio-stems --project <path> --output-dir <dir>`（または `shitateya cli export-audio-stems ...`）を実行する。`--help`・`usage_text()`・`shitateya cli info` のコマンド一覧にも両経路を反映する。
   - **オプション仕様**:
     - `--project <path>`（必須）: `.sht` 作品ファイルパス。
     - `--output-dir <dir>`（必須）: 出力先ディレクトリ。相対パスは呼び出し元の CWD 基準とし、存在しない場合は事前検証とレンダリング成功後の 2 相原子コミット段階でのみ作成する。
     - `--preset <name>`（任意）: `broadcast`（`broadcast_cm` 別名）/ `program` / `web`（`web_streaming` 別名）/ `me_international`。
     - `--stems <csv>`（任意）: `dialogue,bgm,sfx,ambience,full_mix,me_mix` のカンマ区切り（重複・空要素・未知値は拒否）。
     - `--bit-depth <16|24>`（任意）: 16-bit または 24-bit PCM。
     - `--sample-rate <hz>`（任意）: `8000..=192000`（既定 `48000`）。
     - `--solo-policy <ignore|respect>`（任意）: 既定 `ignore`（`ignore_solo` 別名）。`respect`（`respect_solo` 別名）指定時のみソロ以外を除外。
     - `--ducking-mode <post|pre>`（任意）: 既定 `post`（`post_ducking` 別名）。`pre`（`pre_ducking` 別名）指定時はダッキング前 BGM を出力。
     - `--target-lufs <db>`（任意・負数許容、例 `-14` や `--target-lufs=-14`）: 目標統合ラウドネス。プリセット未指定かつ `--no-normalize` 未指定で `--target-lufs` のみ指定された場合は正規化を自動有効化し、リミッターは Part 2 既定（`limiter_enabled = true`, `ceiling_dbtp = -1.0`, `lufs_tolerance_db = 1.0`）を適用する。
     - `--ceiling-dbtp <db>`（任意・負数許容、例 `-1.0` や `--ceiling-dbtp=-1.0`）: トゥルーピーク天井上限（リミッターを有効化）。
     - `--no-normalize`（任意）: 目標ラウドネス正規化を明示的に無効化する（プリセット指定時も上書き）。
     - `--no-limiter`（任意）: 天井リミッターを明示的に無効化する（プリセット指定時も上書き。線形和一致検証などで使用）。
     - `--role-override <track_id=role>`（任意・複数回指定可）: 個別役割（`dialogue`/`bgm`/`sfx`/`ambience`）の手動上書き。重複トラック ID や未知 ID は拒否。
     - `--filename-template <tpl>`（任意）: 出力 WAV ファイル名テンプレート。
     - `--checksheet-base-name <name>`（任意）: チェックシートのベースファイル名。
     - `--json`（任意）: 書き出しファイル一覧・各ステムの計測値・合否（`checksheet.overall_pass`）・警告・チェックシートパスを構造化 JSON（RFC 8259 厳密準拠・`NaN`/`Infinity` なし）で標準出力へ返す。
3. **上書き優先順位と終了コード方針**:
   - プリセット指定と個別オプションを併用した場合、プリセット既定値を展開したあとで明示された個別オプションのみ上書き適用する（`--no-normalize` と `--target-lufs`、`--no-limiter` と `--ceiling-dbtp` の同時矛盾指定は事前エラーで拒否）。
   - **終了コード方針**:
     - `0`: 全 WAV とチェックシートの生成・2 相原子コミットが完了した場合（`checksheet.overall_pass == false` の品質警告／不合格、たとえば意図的な `empty_after_solo` や `lufs_out_of_tolerance` を含む場合でもファイル出力完了として `0` を返し、利用者と CI は `checksheet.overall_pass` と各ステムの `failure_reasons` で合否判定する）。
     - `1`: 実行時・バリデーション・入出力・セキュリティ違反による失敗（出力先非破壊）。
     - `2`: CLI 構文エラー・未知フラグ・重複フラグ・必須引数欠落。
4. **期待結果（外部観測）**:
   - 指定した各役割の 16/24-bit ステレオ RIFF/WAVE ファイルとチェックシート 3 形式（`.json` / `.md` / `.csv`）がすべて出力先ディレクトリに揃う。
   - 各個別ステム WAV を再読み込みした波形に他役割の信号が混入しない（`leakage_max_abs == 0.0`）。
   - `me_mix` にはセリフの信号が一切含まれず（M&E 完全除外）、`--no-normalize --no-limiter` 時の `full_mix` / `me_mix` は構成個別ステムの線形和と許容誤差 `<= 1e-5` で一致する。
   - リミッター有効時の量子化後 4x トゥルーピークがすべて `<= ceiling_dbtp` を満たし、全サンプルが有限で `-0.0` を含まない。
   - チェックシート 3 形式のすべてのテキスト項目は Part 2 の `redact_checksheet_for_export`（`/users/`・`/home/`・`/tmp/`・`/var/`・`/private/`・`/volumes/`・`~/`・Windows ドライブパス・UNC・`file://` の除去／マスク）を通過している。

## シナリオ 2: タイムライン要素（複合クリップ・ミュート・ソロ・ゲイン・フェード・ダッキング・混在素材・分類）の忠実な変換

1. **トラック・クリップ・複合クリップ・未対応要素の扱い**:
   - 変換前に複合クリップを展開し（`expanded_for_evaluation()`）、内部クリップを実タイムライン時刻へ展開する。
   - クリップ単位のミュート（`clip.muted`）および分離音声のミュート（`edit.muted`）は変換段階で確実に除外する（ソロより優先）。
   - 映像トラック（`TrackKind::Video`）の埋め込み音声は、`!track.visible || track.muted` のとき除外する（静止画・3D モデル・連番画像クリップも除外）。J/L カット分離音声（`AudioSplitEdit`）を持つクリップは二重化せず分離音声側だけを取り込む。`detached == true` の分離音声は親映像トラックの `visible`/`muted` に追従せず、トラックの `solo` 状態のみを参照する（`collect_audio_tracks` と一致）。
   - ゲイン・フェード・尺:
     - 通常クリップ: トラック有効ゲイン（`volume_db + gain_db`）・パン・クリップ有効ゲイン（`volume_db + audio_gain_db`）・`source_in_ms`・`start_ms`・`duration_ms`・`fade_in_ms`・`fade_out_ms` を反映する。
     - `AudioSplitEdit`: 有効ゲインは `clip.effective_audio_gain_db() + edit.audio_gain_db` とし、`+48.0 dB` を超過する場合は無警告クランプせず事前エラーで拒否する。フェードは `edit.fade_in_ms > 0` なら `edit.fade_in_ms`、それ以外は `clip.fade_in_ms` を継承する（`fade_out_ms` も同様）。
     - 実素材長超過: `source_in_ms` または `start_ms + duration_ms` 要求尺がデコード後の実素材長を超える場合は、`global_warnings` に切り詰め警告を記録して利用可能範囲で安全に処理する。
   - 音声ストリームを持たない動画ファイルは失敗させず `global_warnings` に警告を残してスキップする。結果として有効な音声クリップが 1 本も残らない場合は事前エラー（終了コード `1`、出力先非破壊）で拒否する。
   - **未対応オーディオ機能のサイレント素通り禁止（フェイルクローズ）**: 有効な（ミュート・ソロ除外されていない）トラックまたはクリップに、Part 2 純 Rust エンジンが未対応の以下要素が存在する場合は、無適用のまま合格させず事前エラーで拒否する:
     - 有効な `ClipAudioDspSpec`（EQ・コンプレッサー・雑音低減・リバーブ・エコー・ピッチシフト・音量／パンキーフレーム・クロスフェード）
     - 有効な `VoiceCleanupSpec`（トラック単位または `master`）
     - `speed != 1.0` または有効な `speed_ramp`
2. **役割分類の安全側（フェイルクローズ）規約**:
   - `role_overrides` でトラック ID と個別役割（`dialogue` / `bgm` / `sfx` / `ambience`）を明示指定できる。未知のトラック ID、`full_mix` / `me_mix` の指定は事前エラーで拒否する。
   - `TrackKind::AudioBgm` は `bgm`、`TrackKind::AudioSfx` は `sfx`、`TrackKind::Video` は `dialogue` のヒントを渡す。
   - `TrackKind::AudioAmbient` は Shitateya においてナレーション／セリフ用途と環境音用途の両方に使われるため固定ヒントを付けず、トラック名から Part 2 のフェイルクローズ分類器で判定する。なお Shitateya の既定名 `"Ambient / Voice"` は `ambient` と `voice` が両方一致して `ambiguous_match` 警告付きの `dialogue` に分類される（`me_mix` へのセリフ誤混入防止）。環境音として `me_mix` へ入れたい場合は `role_overrides` で `ambience` を明示するかトラック名を `"環境音"` / `"Ambience"` 等へ変更する。
3. **ダッキングルール変換（`solo_policy` 整合・ターゲット役割保護）**:
   - `TimelineSequence::active_ducking_rules` は `solo` を常時尊重してしまい既定 `ignore_solo` と矛盾するため使用しない。代わりに有効な `DuckingRule` ごとに、トリガー／ターゲット両トラックの `muted`・`visible`（Video のみ）・`effective_gain_db() <= -60.0`・選択中 `solo_policy` を直接評価する。
   - ターゲットトラックが `StemRole::Bgm` 以外に分類された有効ルールは、Part 2 が BGM バス全体へ一律適用する契約と不整合となるため、事前エラーで拒否する（サイレント誤適用防止）。
   - 有効な BGM トラックが複数本あり、その一部だけを対象とするルールが存在する場合は、Part 2 の BGM バス全体適用となる旨を `global_warnings` に明記する。
   - 非 `dialogue` トラックがトリガーとなる有効ルールで、有効な `dialogue` トラックが存在しない場合は `global_warnings` に記録し、`keep_ducking_when_dialogue_excluded` が明示指定されない限り Part 2 規約どおり無効化（指定時は維持）する。
4. **事前検証順序・WAV 純 Rust 経路・非 WAV デコード経路**:
   - 引数・`role_overrides`・未対応要素・`filename_template`・`checksheet_base_name`・`output_dir` 安全性（symlink・非ディレクトリ・空）の事前検証を**すべて完了した後にのみ**、非 WAV 音声や動画内音声の FFmpeg デコードを実行する。
   - 拡張子 `.wav` のみの作品は FFmpeg を一切呼び出さず、Part 2 の純 Rust WAV リーダーだけで完了する（`SHITATEYA_FFMPEG_PATH` 未設定・不正環境でも成功することを確認する）。
   - 非 WAV 音声（`.mp3` / `.m4a` / `.flac` / `.ogg` 等）や動画内音声は既存 `decode_audio_file_pcm_adapter` でステレオ PCM 化して `inline_pcm_by_clip_id` へ供給する。その際も **`clip.source_path`（`AudioSplitEdit` では `audio_source_path` または元動画パス）を必ず保持**し、Part 2 の入出力同一ファイル上書き検査（`canonicalize` / symlink / hardlink）から漏らさない。
5. **作品名の安全なファイル名化**:
   - `filename_template` / `checksheet_base_name` が未指定で作品名から `{project}` を生成する場合のみ、ファイル名禁止文字（`/` `\` `:` `*` `?` `"` `<` `>` `|` 制御文字）と前後空白／末尾ドットを無害化する。無害化後が空・`.`・`..`・Windows 予約名（`CON`/`PRN`/`AUX`/`NUL`/`COM1..9`/`LPT1..9`）になった場合は `"project"` へフォールバックする（チェックシート表示用の `project_name` が安全でない場合はファイル名側のみ `"project"` を使用する）。
   - 一方、明示的に渡された `filename_template` や `checksheet_base_name` に禁止文字・`..`・Windows 予約名が含まれる場合は無害化せず事前エラーで拒否する。

## シナリオ 3: MCP ツール `export_audio_stems` と段階的発見（143 → 144 同期）

1. AI エージェントが既定 `compact` モードで MCP サーバーを起動し、`search_tools` で「ステム」または `"stems"` を検索すると `Audio` カテゴリに属する `export_audio_stems` が見つかる。
2. `describe_tool` で `export_audio_stems` の厳密な `inputSchema` と `accepted_keys` を確認できる。
   - **厳密 `accepted_keys`（snake_case・未知キー拒否）**:
     - 必須: `project_path`（string）, `output_dir`（string）
     - 任意: `preset`（enum: `broadcast`/`broadcast_cm`/`program`/`web`/`web_streaming`/`me_international`）, `stems`（string array）, `bit_depth`（integer: `16`/`24`）, `sample_rate_hz`（integer: `8000..=192000`）, `solo_policy`（enum: `ignore`/`ignore_solo`/`respect`/`respect_solo`）, `ducking_mode`（enum: `post`/`post_ducking`/`pre`/`pre_ducking`）, `keep_ducking_when_dialogue_excluded`（boolean）, `normalize_enabled`（boolean）, `target_lufs`（number）, `lufs_tolerance_db`（number）, `limiter_enabled`（boolean）, `ceiling_dbtp`（number）, `filename_template`（string）, `checksheet_base_name`（string）, `checksheet_formats`（string array: `json`/`markdown`/`csv`）, `role_overrides`（object: `{ "<track_id>": "dialogue"|"bgm"|"sfx"|"ambience" }`）
   - `batch_edit` では通常カタログ 144 ツールの一部として検証・利用可能（`.sht` を変更しない書き出し操作）。
3. `call_tool`（および `compact` モードでの直接 `tools/call`、`full` モードでの `tools/list`、`--toolset audio`）で `export_audio_stems` を呼び出し、CLI と同一の WAV 一式・チェックシート・構造化サマリー JSON が返ることを確認する。
4. **カタログ同期保証**:
   - 通常カタログ総数が **144 件**、`--tool-exposure full` 公開総数が **147 件**（メタ 3 件＋144 件）、`Audio` カテゴリが **9 件**（`--toolset audio` はメタ 3＋Audio 9＝12 件）。
   - 同期対象: `default_mcp_tools()`、`catalog_discovery.rs`（`limit.maximum: 144`・コメント・説明文・`Audio` 検索語）、`src-tauri/src/headless/audio.rs`、`src-tauri/src/headless/cli.rs`、`src-tauri/src/headless/mod.rs`、`docs/agent-guide.md`、`README.md`、`crates/shitateya-core/tests/catalog_presets_qa_1177_scenarios.rs`、および `src-tauri/tests/` 配下の既存 MCP カウントテスト 11 ファイルすべて。
   - `compact` モードの `tools/list` サイズは引き続き 12,000 バイト以下（10 ツール）を維持する。

## シナリオ 4: Tauri IPC 契約 `export_audio_stems`

1. デスクトップアプリ側の Tauri コマンド `export_audio_stems` を `src-tauri/src/commands/audio_dsp.rs` に追加して `src-tauri/src/lib.rs` の `collect_commands!`（`invoke_handler!` 含む）へ登録し、`src/generated/bindings.ts` に camelCase の入出力型定義と invoke 関数を同期生成する。
2. `CoreError::AudioDsp(#[from] AudioDspError)` を `crates/shitateya-core/src/app/mod.rs` に追加し、以下の変換経路を一貫配線する:
   - `src-tauri/src/contracts/error.rs` の `From<CoreError> for AppError`（`InvalidConfig` → `InvalidInput`、`PresetNotFound` → `NotFound`、`EngineUnavailable` → `IoError`、`ProcessingFailed` → `ExportError`）
   - `src-tauri/src/headless/mod.rs` の `map_core_error`（`InvalidConfig` / `PresetNotFound` → `AgentBridgeError::InvalidRequest`、その他 → `AgentBridgeError::SyncFailure`）
   - フロントエンド既存型検査（`npx tsc --noEmit`）が通る。
3. ブロッキング実行基盤（`run_blocking`）でバックグラウンドスレッド実行・パニック隔離される。

## シナリオ 5: 異常入力・境界違反・セキュリティ違反の非破壊拒否

以下のいずれの場合も、**出力先ディレクトリの作成・既存ファイルの変更・一時ファイル残留を一切起こさずに**、利用者が原因と対処法を理解できる明確なエラーで失敗する。

1. 未知の MCP パラメータキー、型違い（文字列を数値欄へ、浮動小数を整数欄へ等）、必須項目（`project_path` / `output_dir`）の欠落・空白のみ。
2. 不正な `--preset` / `--stems`（空・重複・未知役割）/ `--bit-depth`（例: 8 や 32）/ `--sample-rate`（範囲外）/ `--solo-policy` / `--ducking-mode` / 非有限の `--target-lufs`・`--ceiling-dbtp` / `--no-normalize` と `--target-lufs` 併用等の矛盾指定。
3. 存在しない `.sht` 作品パス、または音声クリップを 1 本も含まない（無音動画スキップ後ゼロ含む）／全トラックがミュートまたはソロで除外された作品。
4. 不明な `track_id` を含む `role_overrides`、`full_mix` / `me_mix` の上書き指定、`AudioSplitEdit` ゲイン合算 `> +48.0 dB`、BGM 以外をターゲットとする有効 `DuckingRule`、および未対応の有効 `ClipAudioDspSpec` / `VoiceCleanupSpec` / `speed != 1.0` / `speed_ramp`。
5. `filename_template` / `checksheet_base_name` のパストラバーサル（`..`・`/`・`\`・Windows 予約名）、`output_dir` 自体の symlink・既存通常ファイル指定、出力ファイルと入力ファイル（WAV・非 WAV・`AudioSplitEdit` 元ファイル含む）の同一ファイル上書き（symlink / hardlink 含む）。
6. CLI の未知フラグ・重複フラグ・欠落引数（終了コード `2`）。
7. **`.sht` 非変更保証**: 書き出し処理（成功・失敗問わず）はプロジェクトファイル（`.sht`）やタイムラインのリビジョン・Undo 履歴を変更しない。

## シナリオ 6: 再現性・品質・CI 互換

1. 超越関数（`sin`/`cos`/`exp`/`powf`/`log10`）の検証は生ビット一致ではなく許容誤差 `<= 1e-5` で行う。
2. 統合テスト・既存 MCP カウントテスト群・`cargo fmt --all -- --check`・`cargo clippy --workspace --all-targets -- -D warnings`・`python3 scripts/arch-check.py`・`npx tsc --noEmit` がすべて通過する。
