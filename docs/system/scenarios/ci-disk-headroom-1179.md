# Issue #1179 利用者シナリオ: クラウド自動検証環境でのディスク容量不足防止と検証安定化

## 背景・ボーイスカウト整理判断
- 継続的な QA シナリオ拡充により Rust 統合テストバイナリ数が増加し、標準の `ubuntu-latest` ランナー（既定の空き容量約 14 GB）かつ既定のフル DWARF デバッグ情報付きビルドでは、終盤の `src-tauri` 実動画／MCP 統合テスト実行時に `No space left on device (os error 28)` が発生している（PR #1164・PR #1170 で観測）。
- ボーイスカウト整理判断：テストや製品コードの構造変更は不要であり、CI ワークフロー設定のみに局所対応する。テストの省略・無効化・キャッシュ破壊は一切行わず、全検証項目（`just check` および `just check-bindings`）をそのまま実行する。

## 利用者シナリオ

### シナリオ 1: 未使用 SDK 整理と行番号デバッグ情報化によりディスク容量不足なく全自動検証が完了する
- **前提**: GitHub Actions の `CI / Check (Ubuntu)` ジョブ（`ubuntu-latest`）を実行する。
- **手順**:
  1. ビルド開始前にランナー上の本プロジェクト未使用プリインストール SDK（`.NET` / `GHC` / `Android SDK` / `Boost` / `CodeQL` 等）を削除し、空きディスク容量をログ出力する。
  2. `CARGO_PROFILE_DEV_DEBUG=line-tables-only` および `CARGO_PROFILE_TEST_DEBUG=line-tables-only` を設定した状態で、`just check`（Biome・TypeScript・Vitest・`arch-check.py`・`cargo fmt`・`cargo clippy`・全 Rust テスト・継続 CPU プロファイリング `app_lgtmp_instrumentation_989_scenarios`・`src-tauri` 実動画／MCP テストを含む）および `just check-bindings` を通常どおりすべて実行する。
- **期待結果**:
  - どのテスト項目もスキップ・緩和せず、`app_lgtmp_instrumentation_989_scenarios` のスタックシンボル解決および `mcp_real_studio_dogfood_qa_753_scenarios` の動画・PNG 書き出しを含む全テストが `No space left on device` を一切起こさず通過すること。
  - `CI / Check (Ubuntu)` が終了ステータス 0（SUCCESS）で完了し、ジョブログ上で十分な空き容量（20 GB 以上）が確保されていることを確認できること。
