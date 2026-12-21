# 利用者シナリオ: 外部 FFmpeg 未導入環境での単体動作（Issue #47）

## 対象となる利用者・業務の場面

- **利用者**: macOS（Apple Silicon）または Linux（Ubuntu 24.04 / 26.04）へ Shitateya を初めて導入し、動画・音声の編集と書き出しを行いたいクリエイター／AI エージェント利用者。
- **困りごと**: 端末の標準 `PATH` 上に `ffmpeg` / `ffprobe` が手動導入されていないと、動画・音声の読み込み（メタデータ取得・波形表示・サムネイル生成）、タイムラインプレビュー、ビート検出、MP4 書き出しが動作せず、利用開始の障壁になっていた。

## 解決アプローチと約束（外部から観測できる成功条件）

1. **統一バイナリ解決の優先順**
   1. 明示的な環境変数オーバーライド（`SHITATEYA_FFMPEG_BIN` / `SHITATEYA_FFPROBE_BIN`）
   2. 実行ファイルと同梱されたバイナリ（実行ファイル隣、`Shitateya.app/Contents/MacOS/`、Tauri sidecar の target-triple 付き命名 `ffmpeg-<triple>`、`Contents/Resources/bin/`、`/usr/lib/shitateya/bin/`）
   3. システム `PATH` 上の `ffmpeg` / `ffprobe`（Ubuntu APT の `Depends: ffmpeg` による自動導入を含む）
2. **システム `PATH=""` 環境での全機能動作**
   - `PATH=""`（システムに `ffmpeg` / `ffprobe` が存在しない状態）かつ Shitateya の実行ファイル隣へ同梱されたバイナリ（または `SHITATEYA_FFMPEG_BIN` / `SHITATEYA_FFPROBE_BIN`）のみで、状態確認（`shitateya cli info` の `ffmpeg_available` / `ffprobe_available`）、動画・音声プローブ、波形ピーク抽出、動画サムネイル生成、タイムラインフレーム合成、MP4 書き出し、ビート検出がすべて完了すること（Issue #145）。
3. **既存導入環境との非競合**
   - システム `PATH` に既に `ffmpeg` / `ffprobe` が存在する環境でも競合せず、同梱バイナリがあればそれを優先し、無ければシステム `PATH` を安全に利用すること。
4. **未配置時の安全な日本語エラー**
   - 万一どの場所にもバイナリが見つからない場合や環境変数の指定先が無効な場合でもパニックせず、`shitateya cli info` は利用不可（`false`）を返し、各機能は利用者が取るべき対処が分かる日本語エラーメッセージを返すこと。

## 対応する自動検証シナリオ

- [bundled_ffmpeg_scenarios.rs](../../../crates/shitateya-core/tests/bundled_ffmpeg_scenarios.rs)
  - `scenario_bundled_ffmpeg_runs_full_media_pipeline_without_system_path`
  - `scenario_env_override_takes_precedence_with_empty_path`
  - `scenario_resolution_priority_tauri_sidecar_resources_and_linux_bundle_layouts`
  - `scenario_missing_binaries_return_clear_japanese_errors_without_panic`
- [cli_help_and_blur_arg_scenario.rs](../../../src-tauri/tests/cli_help_and_blur_arg_scenario.rs)
  - `cli_info_detects_env_override_and_bundled_ffmpeg_without_system_path`
