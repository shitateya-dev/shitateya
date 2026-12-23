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
2. 担当者が端末から `shitateya export-audio-stems --project <path> --output-dir <dir>`（または `shitateya cli export-audio-stems ...`）を実行する。
   - **オプション仕様**:
     - `--project <path>`（必須）: `.sht` 作品ファイルパス。
     - `--output-dir <dir>`（必須）: 出力先ディレクトリ（存在しない場合は検証成功後の原子コミット段階でのみ作成）。
     - `--preset <name>`（任意）: `broadcast`（`broadcast_cm` 別名）/ `program` / `web`（`web_streaming` 別名）/ `me_international`。
     - `--stems <csv>`（任意）: `dialogue,bgm,sfx,ambience,full_mix,me_mix` のカンマ区切り（重複・空要素・未知値は拒否）。
     - `--bit-depth <16|24>`（任意）: 16-bit または 24-bit PCM。
     - `--sample-rate <hz>`（任意）: `8000..=192000`（既定 `48000`）。
     - `--solo-policy <ignore|respect>`（任意）: 既定 `ignore`（`ignore_solo` 別名）。`respect`（`respect_solo` 別名）指定時のみソロ以外を除外。
     - `--target-lufs <db>`（任意）: 目標統合ラウドネス。プリセット未指定で `--target-lufs` のみ明示された場合は正規化を自動有効化する。
     - `--ceiling-dbtp <db>`（任意）: トゥルーピーク天井上限（リミッター有効化）。
     - `--ducking-mode <post|pre>`（任意）: 既定 `post`（`post_ducking` 別名）。`pre`（`pre_ducking` 別名）指定時はダッキング前 BGM を出力。
     - `--json`（任意）: 書き出しファイル一覧・各ステムの計測値・合否・警告・チェックシートパスを構造化 JSON（RFC 8259 厳密準拠・`NaN`/`Infinity` なし）で標準出力へ返す。
3. **上書き優先順位**: プリセット指定と個別オプションを併用した場合、プリセット既定値を展開したあとで明示された個別オプションのみ上書き適用する。
4. **期待結果（外部観測）**:
   - 終了コード `0`。
   - 指定した各役割の 16/24-bit ステレオ RIFF/WAVE ファイルとチェックシート 3 形式（`.json` / `.md` / `.csv`）がすべて出力先ディレクトリに揃う。
   - 各個別ステム WAV を再読み込みした波形に他役割の信号が混入しない（`leakage_max_abs == 0.0`）。
   - `me_mix` にはセリフの信号が一切含まれず（M&E 完全除外）、正規化・リミッター無効時の `full_mix` / `me_mix` は構成個別ステムの線形和と許容誤差 `<= 1e-5` で一致する。
   - リミッター有効時の量子化後 4x トゥルーピークがすべて `<= ceiling_dbtp` を満たし、全サンプルが有限で `-0.0` を含まない。
   - チェックシート 3 形式すべてにローカル絶対パス・ユーザー名・`file://` URL が含まれない。

## シナリオ 2: タイムライン要素（ミュート・ソロ・ゲイン・フェード・ダッキング・混在素材・分類）の忠実な変換

1. **トラック・クリップ状態の反映**:
   - トラック単位・クリップ単位のミュートは常にソロより優先し、ミュートされたトラック／クリップの音はどのステムにも出さない。
   - トラックの有効ゲイン（`volume_db + gain_db`）・パン・クリップの有効ゲイン（`volume_db + audio_gain_db`）・`source_in_ms`・`start_ms`・`duration_ms`・`fade_in_ms`・`fade_out_ms` を反映する。
   - 映像トラック上の静止画・3D モデル・連番画像クリップは音声対象から除外する。音声付き動画クリップは `dialogue` ヒントで取り込み、J/L カット分離音声（`audio_split_edit`）が付いているクリップは二重化せず分離音声のタイミング・音量で取り込む。音声ストリームを持たない動画ファイルは失敗せず警告付きでスキップする。
2. **役割分類の安全側（フェイルクローズ）規約**:
   - `role_overrides` でトラック ID と個別役割（`dialogue` / `bgm` / `sfx` / `ambience`）を明示指定できる。未知のトラック ID や `full_mix` / `me_mix` 指定は事前拒否する。
   - `TrackKind::AudioBgm` は `bgm`、`TrackKind::AudioSfx` は `sfx`、`TrackKind::Video` は `dialogue` のヒントを渡す。
   - `TrackKind::AudioAmbient` は Shitateya においてナレーション／セリフ用途と環境音用途の両方に使われるため、固定ヒントを付けずトラック名から Part 2 のフェイルクローズ分類器で判定する（`環境音`/`ambience` 等は `ambience`、`ナレーション`/`セリフ`/`voice` 等は `dialogue`、曖昧名や未分類名は `me_mix` へのセリフ誤混入防止のため `dialogue`＋警告）。
3. **ダッキングルール変換**:
   - タイムライン上の有効な `DuckingRule` からトリガートラックの可聴クリップ区間を `StemDuckingWindow` へ変換し、`post_ducking` モード時は `bgm` ステム（および派生ミックス）へ適用する。トリガートラックがミュート／ソロ除外されているルールは無効化する。
4. **WAV 純 Rust 経路と非 WAV デコード経路**:
   - 拡張子 `.wav` の素材は FFmpeg を呼ばず Part 2 の純 Rust WAV リーダーで読み込み、入出力同一ファイル（symlink / hardlink 含む）上書きを拒否する。
   - 非 WAV 音声（`.mp3` / `.m4a` / `.flac` / `.ogg` 等）や動画内音声は既存の音声デコード経路（FFmpeg）でステレオ PCM 化してインメモリ供給し、出力先ディレクトリとのパス衝突検査にも引き続き含める。
5. **プロジェクト名の安全なファイル名化**:
   - 作品名にファイル名禁止文字や前後空白が含まれていても、明示的な `filename_template` が未指定なら安全な既定名へ変換して書き出しを成立させる。一方、明示的に渡された `filename_template` や `checksheet_base_name` に `..`・`/`・`\`・制御文字・Windows 予約名が含まれる場合は無害化せず事前エラーで拒否する。

## シナリオ 3: MCP ツール `export_audio_stems` と段階的発見（143 → 144 同期）

1. AI エージェントが既定 `compact` モードで MCP サーバーを起動し、`search_tools` で「ステム」または `"stems"` を検索すると `Audio` カテゴリに属する `export_audio_stems` が見つかる。
2. `describe_tool` で `export_audio_stems` の厳密な `inputSchema` と `accepted_keys` を確認できる。
3. `call_tool`（および `compact` モードでの直接 `tools/call`、`full` モードでの `tools/list`、`--toolset audio`）で `export_audio_stems` を呼び出し、CLI と同一の WAV 一式・チェックシート・構造化サマリー JSON が返ることを確認する。
4. **カタログ同期保証**:
   - 通常カタログ総数が **144 件**、`--tool-exposure full` 公開総数が **147 件**（メタ 3 件＋144 件）、`Audio` カテゴリが **9 件** であり、全 14 カテゴリ分割・`docs/agent-guide.md`・`README.md`・CLI `list-ops` / `describe-op`・`scripts/arch-check.py`・既存 MCP テスト群のすべてで件数が一致する。
   - `compact` モードの `tools/list` サイズは引き続き 12,000 バイト以下（10 ツール）を維持する。

## シナリオ 4: Tauri IPC 契約 `export_audio_stems`

1. デスクトップアプリ側の Tauri コマンド `export_audio_stems` が登録され、`src/generated/bindings.ts` に camelCase の入出力型定義と invoke 関数が同期生成される。
2. 型変換・エラー変換（`CoreError::AudioDsp` → `AppError::InvalidInput` / `AppError::NotFound` / `AppError::ExportError` / `AppError::IoError`）が一貫して機能し、フロントエンドの既存型検査（`npx tsc --noEmit`）が通る。
3. ブロッキング実行基盤（`run_blocking`）でバックグラウンドスレッド実行・パニック隔離される。

## シナリオ 5: 異常入力・境界違反・セキュリティ違反の非破壊拒否

以下のいずれの場合も、**出力先ディレクトリの作成・既存ファイルの変更・一時ファイル残留を一切起こさずに**、利用者が原因と対処法を理解できる明確なエラーで失敗する。

1. 未知の MCP パラメータキー、型違い（文字列を数値欄へ、浮動小数を整数欄へ等）、必須項目（`project_path` / `output_dir`）の欠落・空白のみ。
2. 不正な `--preset` / `--stems`（空・重複・未知役割）/ `--bit-depth`（例: 8 や 32）/ `--sample-rate`（範囲外）/ `--solo-policy` / `--ducking-mode` / 非有限の `--target-lufs`・`--ceiling-dbtp`。
3. 存在しない `.sht` 作品パス、または音声クリップを 1 本も含まない／全トラックがミュートまたはソロで除外された作品。
4. 不明な `track_id` を含む `role_overrides`、または `full_mix` / `me_mix` の上書き指定。
5. `filename_template` / `checksheet_base_name` のパストラバーサル（`..`・`/`・`\`・Windows 予約名）、`output_dir` 自体の symlink・既存通常ファイル指定、出力ファイルと入力 WAV の同一ファイル上書き（symlink / hardlink 含む）。
6. CLI の未知フラグ・重複フラグ・欠落引数（終了コード `2`）。
7. **`.sht` 非変更保証**: 書き出し処理（成功・失敗問わず）はプロジェクトファイル（`.sht`）やタイムラインのリビジョン・Undo 履歴を変更しない。

## シナリオ 6: 再現性・品質・CI 互換

1. 超越関数（`sin`/`cos`/`exp`/`powf`/`log10`）の検証は生ビット一致ではなく許容誤差 `<= 1e-5` で行う。
2. 統合テスト・既存 MCP カウントテスト群・`cargo fmt --all -- --check`・`cargo clippy --workspace --all-targets -- -D warnings`・`python3 scripts/arch-check.py`・`npx tsc --noEmit` がすべて通過する。
