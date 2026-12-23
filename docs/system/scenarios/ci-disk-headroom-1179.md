# Issue #1179 利用者シナリオ: クラウド自動検証環境でのディスク容量不足防止と検証安定化

## 背景・ボーイスカウト整理判断
- 継続的な QA シナリオ拡充により Rust 統合テストバイナリ数が増加し、標準の `ubuntu-latest` ランナー（既定の空き容量約 14 GB）かつ既定のフル DWARF デバッグ情報付きビルドでは、終盤の `src-tauri` 実動画／MCP 統合テスト（`mcp_real_studio_dogfood_qa_753_scenarios.rs`）実行時に `No space left on device (os error 28)` が発生している（PR #1164 の実行ログで確認済み）。
- ボーイスカウト整理判断：テストや製品コードの構造変更は不要であり、CI ワークフロー設定のみに局所対応する。テストの省略・無効化・検証緩和は一切行わず、全検証項目（`just check` および `just check-bindings`）をそのまま実行する。

## 利用者シナリオ

### シナリオ 1: 未使用 SDK の限定整理とジョブ単位の行番号デバッグ情報化によりディスク容量不足なく全自動検証が完了する
- **前提**: GitHub Actions の `CI / Check (Ubuntu)` ジョブ（`ubuntu-latest`）を実行する。
- **手順**:
  1. `Install Linux Tauri dependencies` より前に、明示列挙した本プロジェクト未使用プリインストール SDK（`/usr/share/dotnet`・`/opt/ghc`・`/usr/local/lib/android`・`/usr/local/share/boost`・`/opt/hostedtoolcache/CodeQL`）のみを削除し、`/opt/hostedtoolcache/node`・Python・Rust・apt 依存には一切触れない。削除直後に `df -h` でビルド前の空き容量をログ出力する。
  2. ジョブ単位（`jobs.check.env`）で `CARGO_PROFILE_DEV_DEBUG=line-tables-only` および `CARGO_PROFILE_TEST_DEBUG=line-tables-only` を設定し、`Swatinem/rust-cache@v2`・`just check`・`just check-bindings` の全工程で同一の軽量デバッグプロファイルとキャッシュキーを用いる（`just check-bindings` によるフル DWARF 再ビルドと容量倍増を防止する）。
  3. `just check`（Biome・TypeScript・Vitest・`arch-check.py`・`check-observability`・`build-frontend`・`cargo fmt`・`cargo clippy`・全 Rust テスト・`app_lgtmp_instrumentation_989_scenarios`・`src-tauri` 実動画／MCP テストを含む）および `just check-bindings` を省略なく全実行し、完了後にも `df -h` でピーク後の残余ディスク容量をログ出力する。
- **期待結果**:
  - どのテスト項目もスキップ・緩和せず、`app_lgtmp_instrumentation_989_scenarios`（なお既存テストは非空および正のナノ秒値を検証する契約であり、`line-tables-only` は `.debug_line` と ELF シンボルを保持してバックトレース・関数名を維持する）および `mcp_real_studio_dogfood_qa_753_scenarios` の動画・PNG 書き出しを含む全テストが `No space left on device` を一切起こさず通過すること。
  - `CI / Check (Ubuntu)` が終了ステータス 0（SUCCESS）で完了し、ジョブログ上でビルド前の空き容量が 30 GB 以上、かつ全テスト・バインディング検証完了後の残余空き容量が 10 GB 以上（理想 20 GB 以上）確保されていることを確認できること。
